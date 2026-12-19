// Mercado Pago — cartão de crédito (Checkout Transparente com o Card Payment Brick).
// O cartão é digitado nos campos seguros do Mercado Pago (iframes) e vira um token de uso único; a loja só
// recebe esse token e cria uma order em POST /v1/orders (Checkout API via Orders) com o TOTAL DO PEDIDO gravado no banco.
// Confirmação: resposta da criação + webhook (tópico Order) + consulta na página do pedido, sempre relendo a order
// em GET /v1/orders/{id} e passando pelo mesmo applyVerifiedCharge do Pix/Stripe.
// Docs: https://www.mercadopago.com.br/developers/pt/docs/checkout-bricks/card-payment-brick/introduction
//       https://www.mercadopago.com.br/developers/pt/docs/checkout-api-orders/overview
//       https://www.mercadopago.com.br/developers/pt/docs/your-integrations/notifications/webhooks
// Pix: mesma API (payment_method pix/bank_transfer); a order nasce action_required/waiting_transfer com o código
// copia e cola em transactions.payments[0].payment_method.qr_code e vira processed/accredited quando o Pix cai.
//       https://www.mercadopago.com.br/developers/pt/docs/checkout-api-orders/payment-integration/websites/pix
import express from 'express';
import { createHmac, timingSafeEqual, randomUUID } from 'node:crypto';
import QRCode from 'qrcode';
import { site, statementDescriptor } from './store-config.mjs';
import { rotuloVariacao } from './series.mjs';

const API = 'https://api.mercadopago.com';
/** Prefixo do provider_charge_id enquanto o cliente ainda não pagou (o id real só existe depois do pagamento). */
export const MP_PLACEHOLDER = 'mp-pendente:';

/** Lê a configuração do ambiente. Sem chave pública e access token, o cartão via Mercado Pago fica desligado. */
export function mercadoPagoSettings(env) {
  const publicKey = env.MERCADOPAGO_PUBLIC_KEY?.trim();
  const accessToken = env.MERCADOPAGO_ACCESS_TOKEN?.trim();
  const webhookSecret = env.MERCADOPAGO_WEBHOOK_SECRET?.trim() || null;
  if (!publicKey && !accessToken) return { error: 'faltam MERCADOPAGO_PUBLIC_KEY e MERCADOPAGO_ACCESS_TOKEN' };
  if (!/^(APP_USR|TEST)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(publicKey ?? '')) return { error: 'MERCADOPAGO_PUBLIC_KEY inválida' };
  const token = /^(APP_USR|TEST)-\d{6,20}-\d{6}-[0-9a-f]{32}-(\d{4,20})$/i.exec(accessToken ?? '');
  if (!token) return { error: 'MERCADOPAGO_ACCESS_TOKEN inválido' };
  if (publicKey.split('-')[0] !== token[1]) return { error: 'chave pública e access token do Mercado Pago são de tipos diferentes (TEST/APP_USR)' };
  if (webhookSecret && webhookSecret.length < 16) return { error: 'MERCADOPAGO_WEBHOOK_SECRET inválida' };
  // O access token termina no ID da conta (collector); cada pagamento lido precisa ser desta conta.
  return { publicKey, accessToken, webhookSecret, collectorId: token[2], origin: new URL(env.APP_ORIGIN).origin };
}

const toCents = (s) => (typeof s === 'string' && /^\d{1,9}\.\d{2}$/.test(s) ? Number(s.replace('.', '')) : NaN);
const toAmount = (cents) => (cents / 100).toFixed(2);
/** Validade do Pix em duração ISO 8601 (PT30M, PT2H, P3D). */
const isoDuration = (min) => (min % 1440 === 0 ? `P${min / 1440}D` : min % 60 === 0 ? `PT${min / 60}H` : `PT${min}M`);
const ORDER_ID = /^ORD[A-Z0-9]{8,60}$/;
// Situação da order (Checkout API via Orders). processed = pago; failed = recusado.
const STATUS = { processed: 'paid', created: 'pending', processing: 'pending', action_required: 'pending',
  failed: 'refused', canceled: 'cancelled', cancelled: 'cancelled', expired: 'expired', refunded: 'refunded', charged_back: 'refunded' };

/** Converte a order (lida na API do Mercado Pago) no formato verificado usado pelo pedido. */
export function paymentSnapshot(o, observedAt = new Date()) {
  const pay = o.transactions?.payments?.[0] ?? {};
  let status = STATUS[o.status] ?? 'unknown';
  if (status === 'paid' && o.status_detail !== 'accredited') status = 'pending';
  const updated = Date.parse(o.last_updated_date ?? '');
  const paidAt = status === 'paid' || status === 'refunded'
    ? new Date(Math.min(observedAt.getTime(), Number.isFinite(updated) ? updated : observedAt.getTime())).toISOString() : null;
  const type = pay.payment_method?.type;
  const method = ['credit_card', 'debit_card', 'prepaid_card'].includes(type) ? 'card' : pay.payment_method?.id === 'pix' ? 'pix' : String(type ?? 'desconhecido');
  return {
    provider: 'mercadopago', merchantId: 'mercadopago', method, chargeId: String(o.id),
    orderId: o.external_reference || null, collectorId: o.user_id != null ? String(o.user_id) : null,
    currency: String(o.currency ?? '').toUpperCase(), amountCents: toCents(o.total_amount),
    status, paidAt, providerStatus: `${o.status}.${pay.status_detail ?? o.status_detail ?? ''}`.slice(0, 80),
    refundedAmountCents: status === 'refunded' ? toCents(o.total_amount) : 0, statusDetail: pay.status_detail ?? o.status_detail ?? '',
  };
}

/** Mensagem ao cliente para cada motivo de recusa (status_detail do Mercado Pago, com ou sem o prefixo cc_rejected_). */
export function rejectionMessage(detail) {
  const m = {
    bad_filled_card_number: 'Confira o número do cartão.',
    bad_filled_date: 'Confira a data de validade do cartão.',
    bad_filled_security_code: 'Confira o código de segurança (CVV) do cartão.',
    bad_filled_other: 'Confira os dados do cartão.',
    bad_filled_card_data: 'Confira os dados do cartão.',
    insufficient_amount: 'O cartão não tem limite suficiente. Tente outro cartão ou pague com Pix.',
    call_for_authorize: 'O banco pediu autorização para este pagamento. Ligue para a central do cartão e tente de novo, ou use outro cartão.',
    card_disabled: 'O cartão está inativo. Ative-o com o banco ou use outro cartão.',
    duplicated_payment: 'Já existe um pagamento igual com este cartão. Se não recebeu a confirmação, fale com o atendimento.',
    max_attempts: 'Limite de tentativas atingido. Use outro cartão ou pague com Pix.',
    max_attempts_exceeded: 'Limite de tentativas atingido. Use outro cartão ou pague com Pix.',
    card_error: 'O cartão não pôde ser processado. Tente outro cartão.',
    invalid_installments: 'O cartão não aceita esse número de parcelas. Escolha outro.',
  };
  return m[String(detail ?? '').replace(/^cc_rejected_/, '')] ?? 'O pagamento não foi aprovado pelo emissor do cartão. Tente outro cartão ou pague com Pix.';
}

/**
 * Cliente usado pelo checkout da loja. Usa a Checkout API via Orders (POST /v1/orders), o modelo das aplicações
 * "Checkout Transparente" novas; nelas o antigo POST /v1/payments responde 401 "Unauthorized use of live credentials".
 */
export function createMercadoPagoCardClient({ accessToken, publicKey, collectorId, fetchImpl = fetch, now = () => new Date() }) {
  async function call(path, { method = 'GET', body, idempotencyKey } = {}) {
    let res;
    try {
      res = await fetchImpl(API + path, {
        method, signal: AbortSignal.timeout(10_000),
        headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json',
          ...(body ? { 'Content-Type': 'application/json' } : {}), ...(idempotencyKey ? { 'X-Idempotency-Key': idempotencyKey } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    } catch (cause) {
      throw Object.assign(new Error('Mercado Pago fora do ar'), { code: 'MP_NETWORK', retryable: true, cause });
    }
    const json = await res.json().catch(() => null);
    // Order recusada: 402 com a order (status failed) em "data".
    if (res.status === 402 && json?.data?.id) return json.data;
    if (!res.ok) {
      const e = json?.errors?.[0] ?? json?.cause?.[0];
      throw Object.assign(new Error('Mercado Pago recusou a requisição'), {
                // Só código e nome do campo recusado (sem valores), para o log.
        code: 'MP_HTTP_' + res.status, retryable: res.status >= 500,
        detail: [e?.code ?? json?.error ?? '', ...(e?.details ?? [])].map((d) => String(d).split(':')[0]).join(' ').slice(0, 160) });
    }
    return json;
  }
  /** Só aceita orders recebidas por esta conta. */
  const own = (snap) => {
    if (snap.collectorId && snap.collectorId !== collectorId) throw Object.assign(new Error('order de outra conta'), { code: 'MP_COLLECTOR' });
    return snap;
  };
  const isPlaceholder = (id) => String(id ?? '').startsWith(MP_PLACEHOLDER);
  return {
    provider: 'mercadopago', label: 'Mercado Pago', publicKey,
    /**
     * Cria a order com o token do cartão. O valor é sempre o total do pedido (o do navegador é ignorado).
     * form: { token, payment_method_id, payment_type_id, issuer_id, installments, payer: { identification: { type, number } } }
     * Se a resposta se perder, reenvia com a MESMA chave de idempotência: o Mercado Pago devolve a mesma order.
     */
    async createPayment({ order, items = [], buyer = {}, form, idempotencyKey }) {
      const [first, ...rest] = String(buyer.name ?? '').trim().split(/\s+/);
      const phone = String(buyer.phone ?? '').replace(/\D/g, '');
      const amount = toAmount(order.total_cents);
      const body = {
        type: 'online', processing_mode: 'automatic',
        total_amount: amount, external_reference: order.id,
        description: `Pedido ${order.order_number} ${site.name}`,
        payer: {
          email: buyer.email,
          ...(first ? { first_name: first.slice(0, 60), ...(rest.length ? { last_name: rest.join(' ').slice(0, 60) } : {}) } : {}),
          ...(form.payer?.identification ? { identification: form.payer.identification } : {}),
          ...(phone.length >= 10 ? { phone: { area_code: phone.slice(0, 2), number: phone.slice(2) } } : {}),
          ...(buyer.address?.zipcode ? { address: { zip_code: buyer.address.zipcode, street_name: buyer.address.street, street_number: String(buyer.address.number ?? '') } } : {}),
        },
        // Itens ajudam o antifraude a aprovar; brindes (R$ 0) não entram.
        items: items.filter((i) => i.unit_price_cents > 0).map((i) => ({
          external_code: String(i.sku ?? '').slice(0, 30) || undefined, title: `${i.name}${rotuloVariacao(i.size) ? ' — ' + rotuloVariacao(i.size) : ''}`.slice(0, 120),
          category_id: 'sports', quantity: i.quantity, unit_price: toAmount(i.unit_price_cents) })),
        transactions: { payments: [{ amount, payment_method: {
          id: form.payment_method_id, type: form.payment_type_id || 'credit_card', token: form.token, installments: form.installments,
          statement_descriptor: statementDescriptor } }] },
      };
      // A soma dos itens pode diferir do total (frete, descontos): nesse caso não envia itens.
      const itemsCents = body.items.reduce((s, i) => s + toCents(i.unit_price) * i.quantity, 0);
      if (itemsCents !== order.total_cents) delete body.items;
      let json;
      try {
        json = await call('/v1/orders', { method: 'POST', body, idempotencyKey });
      } catch (error) {
        if (!error.retryable) throw error;
        json = await call('/v1/orders', { method: 'POST', body, idempotencyKey });
      }
      return own(paymentSnapshot(json, now()));
    },
    async findPayment(id) {
      if (!ORDER_ID.test(String(id))) return null;
      return own(paymentSnapshot(await call('/v1/orders/' + id), now()));
    },
    /** Orders deste pedido nos últimos 3 dias (a busca do Mercado Pago pode demorar a indexar). */
    async searchByOrder(orderId) {
      const end = now(), begin = new Date(end.getTime() - 3 * 86_400_000);
      const iso = (d) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');
      const json = await call(`/v1/orders?external_reference=${encodeURIComponent(orderId)}&begin_date=${iso(begin)}&end_date=${iso(end)}`);
      return (json?.data ?? []).map((o) => paymentSnapshot(o, now())).filter((c) => !c.collectorId || c.collectorId === collectorId);
    },
    /**
     * Pix (mesma interface dos outros gateways Pix do checkout). Valor sempre o total do pedido gravado no banco.
     * Resposta perdida: reenvia uma vez com a MESMA chave de idempotência (o Mercado Pago devolve a mesma order).
     */
    async createPix({ amountCents, reference, description, customer = {}, expiresInMinutes = 30 }) {
      if (!Number.isSafeInteger(expiresInMinutes) || expiresInMinutes < 30 || expiresInMinutes > 30 * 1440) throw Object.assign(new Error('validade inválida'), { code: 'MP_PIX_EXPIRY' });
      if (!Number.isSafeInteger(amountCents) || amountCents < 1) throw Object.assign(new Error('valor inválido'), { code: 'MP_PIX_AMOUNT' });
      const [first, ...rest] = String(customer.name ?? '').trim().split(/\s+/);
      const cpf = String(customer.document ?? '').replace(/\D/g, '');
      const amount = toAmount(amountCents);
      const body = {
        type: 'online', processing_mode: 'automatic', total_amount: amount, external_reference: reference,
        ...(description ? { description: String(description).slice(0, 150) } : {}),
        payer: { email: customer.email,
          ...(first ? { first_name: first.slice(0, 60), ...(rest.length ? { last_name: rest.join(' ').slice(0, 60) } : {}) } : {}),
          ...(cpf.length === 11 || cpf.length === 14 ? { identification: { type: cpf.length === 11 ? 'CPF' : 'CNPJ', number: cpf } } : {}) },
        transactions: { payments: [{ amount, payment_method: { id: 'pix', type: 'bank_transfer' }, expiration_time: isoDuration(expiresInMinutes) }] },
      };
      const idempotencyKey = randomUUID();
      let json;
      try {
        json = await call('/v1/orders', { method: 'POST', body, idempotencyKey });
      } catch (error) {
        if (!error.retryable) throw error;
        json = await call('/v1/orders', { method: 'POST', body, idempotencyKey });
      }
      const snap = own(paymentSnapshot(json, now()));
      const pay = json?.transactions?.payments?.[0];
      const code = pay?.payment_method?.qr_code;
      if (snap.method !== 'pix' || snap.orderId !== reference || typeof code !== 'string' || !code.startsWith('000201') || code.length > 1000) {
        throw Object.assign(new Error('resposta inesperada do Mercado Pago'), { code: 'MP_PIX_RESPONSE' });
      }
      const expires = Date.parse(pay.date_of_expiration ?? '');
      return {
        chargeId: snap.chargeId, reference, amountCents: snap.amountCents, pixCode: code,
        // QR Code gerado aqui a partir do copia e cola (não exibimos imagem vinda de fora).
        qrCodeDataUri: await QRCode.toDataURL(code, { margin: 1, width: 240, errorCorrectionLevel: 'M' }),
        expiresAt: Number.isFinite(expires) ? new Date(expires).toISOString() : null,
      };
    },
    // Mesmo nome dos clientes Pix: a página do pedido passa o pagamento atual.
    // Sem pagamento (resposta da criação do Pix perdida): procura a order Pix deste pedido.
    async findByReference(orderId, pay) {
      if (!pay) return (await this.searchByOrder(orderId)).find((c) => c.method === 'pix' && ['paid', 'pending'].includes(c.status)) ?? null;
      if (!pay.provider_charge_id) return null;
      if (!isPlaceholder(pay.provider_charge_id)) return this.findPayment(pay.provider_charge_id);
      // Ainda sem id: uma order aprovada cuja resposta se perdeu aparece na busca pelo pedido.
      return (await this.searchByOrder(orderId)).find((c) => c.method === 'card' && ['paid', 'pending'].includes(c.status)) ?? null;
    },
  };
}

/**
 * Confere a assinatura x-signature do webhook (HMAC-SHA256 do manifesto id/request-id/ts com a chave secreta).
 * https://www.mercadopago.com.br/developers/pt/docs/your-integrations/notifications/webhooks
 */
export function validWebhookSignature({ secret, signature, requestId, dataId, nowMs = Date.now(), toleranceMs = 10 * 60_000 }) {
  const parts = Object.fromEntries(String(signature ?? '').split(',').map((kv) => kv.split('=').map((s) => s.trim())));
  if (!parts.ts || !/^[0-9a-f]{64}$/i.test(parts.v1 ?? '')) return false;
  const ts = Number(parts.ts);
  const tsMs = ts > 1e12 ? ts : ts * 1000;
  if (!Number.isFinite(tsMs) || Math.abs(nowMs - tsMs) > toleranceMs) return false;
  let manifest = '';
  if (dataId) manifest += `id:${String(dataId).toLowerCase()};`;
  if (requestId) manifest += `request-id:${requestId};`;
  manifest += `ts:${parts.ts};`;
  const expected = createHmac('sha256', secret).update(manifest).digest();
  return timingSafeEqual(expected, Buffer.from(parts.v1, 'hex'));
}


/** Webhook POST /webhooks/mercadopago (tópico "Order"): valida a assinatura (se configurada) e relê a order na API. */
export function createMercadoPagoWebhook({ client, secret, onVerifiedCharge, log = console.error }) {
  const router = express.Router();
  router.post('/webhooks/mercadopago', express.json({ limit: '64kb', type: '*/*' }), async (req, res) => {
    const type = req.query.type ?? req.query.topic ?? req.body?.type ?? req.body?.topic;
    const dataId = String(req.query['data.id'] ?? req.query.id ?? req.body?.data?.id ?? '');
    if (secret && !validWebhookSignature({ secret, signature: req.get('x-signature'), requestId: req.get('x-request-id'), dataId })) {
      return res.status(401).send('assinatura inválida');
    }
    if (type !== 'order' || !ORDER_ID.test(dataId.toUpperCase())) return res.sendStatus(200);
    try {
      const charge = await client.findPayment(dataId.toUpperCase());
      if (!charge?.orderId) return res.sendStatus(200);
      await onVerifiedCharge(charge, `mercadopago:${charge.chargeId}:${charge.providerStatus}`.slice(0, 200));
      res.sendStatus(200);
    } catch (error) {
      log('mercadopago.webhook.erro', error?.code ?? 'SEM_CODIGO');
      res.sendStatus(500); // o Mercado Pago reenvia
    }
  });
  return router;
}
