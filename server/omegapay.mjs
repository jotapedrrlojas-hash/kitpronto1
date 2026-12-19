/**
 * Gateway OmegaPay (Pix) — integração de servidor.
 *
 * Fonte: https://app.omegapayments.com.br/docs/v1/llms-full.txt (lida em 06/12/2026).
 * Confirmado na documentação:
 *   - Base: https://app.omegapayments.com.br/api/v1 — cabeçalhos x-public-key e x-secret-key.
 *   - POST /gateway/pix/receive { identifier, amount (REAIS), shippingFee?, client{name,email,phone,document},
 *       products?[{id,name,quantity,price}], metadata?, callbackUrl? }
 *     200: { transactionId, status OK|PENDING|FAILED|REJECTED|CANCELED, pix{ code, expiresAt } }
 *     pix.base64 está obsoleto (sempre vazio): o QR Code é gerado aqui a partir de pix.code.
 *   - GET /gateway/transactions?id=… ou ?clientIdentifier=… →
 *     { id, clientIdentifier, currency, amount, chargeAmount, status PENDING|COMPLETED|FAILED|REFUNDED|CHARGED_BACK|EXPIRED, payedAt }
 *   - Webhook (callbackUrl): { event: TRANSACTION_PAID|…, token, transaction{ id, identifier, status } }
 *   - Consultas repetidas (polling) são bloqueadas com TOO_MANY_REQUESTS: consultar só como reserva.
 * Por isso:
 *   - o webhook nunca é tratado como prova: só dispara UMA consulta autenticada da transação;
 *   - nenhuma criação de cobrança é repetida automaticamente após timeout.
 */
import { timingSafeEqual, createHash } from 'node:crypto';
import express from 'express';
import QRCode from 'qrcode';
import { providerDetail } from './paradise.mjs';
import { site } from './store-config.mjs';

/** Valor máximo que a OmegaPay aceita por cobrança Pix nesta conta (R$ 200,00). */
export const OMEGAPAY_MAX_CENTS = 200_00;
const API = 'https://app.omegapayments.com.br';

export const omegaStatus = Object.freeze({
  COMPLETED: 'paid',
  PENDING: 'pending',
  FAILED: 'refused',
  EXPIRED: 'expired',
  REFUNDED: 'refunded',
  // CHARGED_BACK não tem equivalente automático: fica como estado desconhecido → revisão manual.
});

const referencePattern = /^[A-Za-z0-9_-]{6,64}$/;
const idPattern = /^[A-Za-z0-9_-]{1,64}$/;
const keyPattern = /^[\x21-\x7e]{8,256}$/;

export class OmegaPayError extends Error {
  constructor(code, { status = null, retryable = false, detail = '' } = {}) {
    super('OmegaPay: ' + code);
    this.code = code;
    this.status = status;
    this.retryable = retryable;
    this.detail = detail; // já sem dados pessoais
  }
}

const digits = (value) => String(value ?? '').replace(/\D/g, '');
const reais = (cents) => Math.round(cents) / 100;
const toCents = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 100) : NaN;
};
const isoOrNull = (value) => {
  if (typeof value !== 'string' || !value) return null;
  const d = new Date(value);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
};

/** Valida e normaliza os dados antes de qualquer requisição. Valores em centavos na entrada. */
export function buildReceiveBody({ amountCents, reference, customer, callbackUrl, items, shippingCents, maxCents = OMEGAPAY_MAX_CENTS }) {
  if (!Number.isSafeInteger(amountCents) || amountCents < 100) throw new OmegaPayError('INVALID_AMOUNT');
  if (amountCents > maxCents) throw new OmegaPayError('AMOUNT_ABOVE_LIMIT');
  if (!referencePattern.test(reference ?? '')) throw new OmegaPayError('INVALID_REFERENCE');
  const name = String(customer?.name ?? '').trim();
  const email = String(customer?.email ?? '').trim().toLowerCase();
  const document = digits(customer?.document);
  const phone = digits(customer?.phone);
  if (name.length < 3 || name.length > 120) throw new OmegaPayError('INVALID_CUSTOMER_NAME');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 160) throw new OmegaPayError('INVALID_CUSTOMER_EMAIL');
  if (document.length !== 11 && document.length !== 14) throw new OmegaPayError('INVALID_CUSTOMER_DOCUMENT');
  if (phone.length < 10 || phone.length > 11) throw new OmegaPayError('INVALID_CUSTOMER_PHONE');
  const body = {
    identifier: reference,
    amount: reais(amountCents),
    client: { name, email, phone, document },
    metadata: { provider: `${site.name}`, orderId: reference },
  };
  // Itens + frete só são enviados quando somam exatamente o total (regra do gateway).
  if (Array.isArray(items) && items.length && Number.isSafeInteger(shippingCents)) {
    const sum = items.reduce((s, i) => s + i.unitCents * i.quantity, 0) + shippingCents;
    if (sum === amountCents) {
      body.products = items.map((i) => ({ id: String(i.id).slice(0, 64), name: String(i.name).slice(0, 120), quantity: i.quantity, price: reais(i.unitCents), physical: true }));
      body.shippingFee = reais(shippingCents);
    }
  }
  if (callbackUrl) {
    const url = new URL(callbackUrl);
    if (url.protocol !== 'https:') throw new OmegaPayError('CALLBACK_MUST_BE_HTTPS');
    body.callbackUrl = url.href;
  }
  return body;
}

/**
 * Cliente Pix da plataforma (OmegaPay e VizzionPay usam a mesma API v1; ver server/vizzionpay.mjs).
 * provider: nome gravado em sports.payments.provider e usado na rota do webhook.
 */
export function createOmegaPayClient({ publicKey, secretKey, baseUrl = API, fetchImpl = fetch, timeoutMs = 10000, maxCents = OMEGAPAY_MAX_CENTS, provider = 'omegapay' } = {}) {
  if (!/^[a-z]{3,20}$/.test(provider)) throw new OmegaPayError('INVALID_PROVIDER');
  if (!publicKey || !secretKey || !keyPattern.test(publicKey) || !keyPattern.test(secretKey)) return null;
  const origin = new URL(baseUrl);
  if (origin.protocol !== 'https:' || origin.username || origin.password || origin.pathname !== '/' || origin.search) {
    throw new OmegaPayError('BASE_URL_MUST_BE_HTTPS_ORIGIN');
  }

  async function call(method, path, { query, body } = {}) {
    const url = new URL('/api/v1' + path, origin.origin);
    if (query) for (const [k, v] of Object.entries(query)) url.searchParams.set(k, String(v));
    let res;
    try {
      res = await fetchImpl(url.href, {
        method,
        headers: { 'x-public-key': publicKey, 'x-secret-key': secretKey, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new OmegaPayError(error?.name === 'TimeoutError' ? 'TIMEOUT' : 'NETWORK_ERROR', { retryable: true });
    }
    let json = null;
    try { json = await res.json(); } catch { json = null; }
    if (!res.ok) {
      const code = json?.errorCode ?? json?.error?.code;
      throw new OmegaPayError(typeof code === 'string' && /^[A-Z_]{2,60}$/.test(code) ? code : 'HTTP_' + res.status,
        { status: res.status, retryable: res.status >= 500 || res.status === 429, detail: providerDetail(json?.error ?? json) });
    }
    return json;
  }

  /** Snapshot no formato de decideVerifiedPixEvent (server/pix-state.mjs). */
  function toCharge(row) {
    if (!row || typeof row !== 'object') return null;
    const amountCents = toCents(row.chargeAmount ?? row.amount);
    const raw = String(row.status ?? '').toUpperCase();
    const status = omegaStatus[raw] ?? 'unknown:' + raw.slice(0, 20);
    return {
      provider,
      chargeId: String(row.id ?? ''),
      merchantId: provider,
      orderId: String(row.clientIdentifier ?? ''),
      method: String(row.paymentMethod ?? 'PIX').toUpperCase() === 'PIX' ? 'pix' : 'other',
      currency: String(row.currency ?? 'BRL').toUpperCase(),
      amountCents,
      status,
      paidAt: status === 'paid' ? isoOrNull(row.payedAt) : undefined,
      refundedAmountCents: status === 'refunded' ? amountCents : undefined,
      providerStatus: raw,
    };
  }

  const pickOne = (json, test) => {
    const rows = Array.isArray(json) ? json : Array.isArray(json?.data) ? json.data : json && typeof json === 'object' && json.id ? [json] : null;
    if (!rows) throw new OmegaPayError('UNEXPECTED_QUERY_RESPONSE');
    const matches = rows.filter(test);
    if (matches.length > 1) throw new OmegaPayError('MULTIPLE_CHARGES_FOR_REFERENCE');
    return matches.length ? toCharge(matches[0]) : null;
  };

  return {
    provider,
    maxCents,
    /**
     * Cria a cobrança Pix. Em TIMEOUT/NETWORK_ERROR a cobrança pode ter sido criada:
     * use findByReference antes de tentar de novo — nunca reenviar às cegas.
     */
    async createPix(input) {
      const body = buildReceiveBody({ ...input, callbackUrl: input.postbackUrl, maxCents });
      const json = await call('POST', '/gateway/pix/receive', { body });
      const status = String(json?.status ?? '').toUpperCase();
      if (status !== 'OK' && status !== 'PENDING') {
        throw new OmegaPayError('CHARGE_' + (/^[A-Z]{2,20}$/.test(status) ? status : 'NOT_CREATED'), { detail: providerDetail({ message: json?.errorDescription ?? '' }) });
      }
      const code = json?.pix?.code;
      if (json.transactionId == null || !idPattern.test(String(json.transactionId)) || typeof code !== 'string' || !code || code.length > 1000) {
        throw new OmegaPayError('UNEXPECTED_CREATE_RESPONSE');
      }
      const qrCodeDataUri = await QRCode.toDataURL(code, { margin: 1, width: 240, errorCorrectionLevel: 'M' });
      return {
        chargeId: String(json.transactionId),
        reference: body.identifier,
        amountCents: input.amountCents,
        pixCode: code,
        qrCodeDataUri,
        expiresAt: isoOrNull(json.pix.expiresAt),
      };
    },
    async getCharge(chargeId) {
      if (!idPattern.test(String(chargeId))) throw new OmegaPayError('INVALID_CHARGE_ID');
      return pickOne(await call('GET', '/gateway/transactions', { query: { id: chargeId } }), (r) => String(r?.id) === String(chargeId));
    },
    /** Consulta pelo identificador da loja (id do pedido); mais de um resultado exige revisão manual. */
    async findByReference(reference) {
      if (!referencePattern.test(reference ?? '')) throw new OmegaPayError('INVALID_REFERENCE');
      return pickOne(await call('GET', '/gateway/transactions', { query: { clientIdentifier: reference } }), (r) => String(r?.clientIdentifier) === reference);
    },
  };
}

const sameToken = (a, b) => {
  const x = createHash('sha256').update(String(a)).digest();
  const y = createHash('sha256').update(String(b)).digest();
  return timingSafeEqual(x, y);
};

/**
 * Rota do webhook: POST /webhooks/omegapay/:token
 * - O token secreto (OMEGAPAY_WEBHOOK_TOKEN) faz parte da callbackUrl enviada em cada cobrança.
 * - O corpo NÃO é confiável: usamos só o id da transação para consultá-la na API e
 *   repassamos esse snapshot verificado a onVerifiedCharge(charge, eventId).
 */
export function createOmegaPayWebhook({ client, token, onVerifiedCharge, log = () => {} }) {
  if (!client || !token || token.length < 32) return null;
  const provider = client.provider ?? 'omegapay';
  const router = express.Router();
  router.post(`/webhooks/${provider}/:token`, express.json({ limit: '64kb' }), async (req, res) => {
    if (!sameToken(req.params.token, token)) return res.sendStatus(404);
    const event = String(req.body?.event ?? '');
    const id = req.body?.transaction?.id;
    if (!event.startsWith('TRANSACTION_') || !idPattern.test(String(id ?? ''))) return res.sendStatus(200); // nada a fazer
    try {
      const charge = await client.getCharge(String(id));
      if (!charge) return res.sendStatus(200);
      const eventId = `${provider}:${charge.chargeId}:${charge.providerStatus}`.slice(0, 200);
      await onVerifiedCharge(charge, eventId);
      log(provider + '.webhook', { charge: charge.chargeId, status: charge.status });
      return res.sendStatus(200);
    } catch (error) {
      log(provider + '.webhook.error', { code: error?.code ?? 'UNKNOWN' });
      return res.sendStatus(error?.retryable ? 503 : 200);
    }
  });
  return router;
}
