/**
 * Gateway Paradise (Pix) — integração de servidor.
 *
 * Fonte: https://multi.paradisepags.com/documentation (lida em 05/12/2026).
 * Confirmado na documentação:
 *   - Autenticação: cabeçalho X-API-Key (Secret Key do portal, aba "Configurações e API").
 *   - POST /api/v1/transaction  { amount (centavos), description, reference, postback_url?,
 *       productHash | source:"api_externa", customer{name,email,document,phone}, address?, tracking? }
 *     Resposta: { status:"success", transaction_id, id, qr_code, qr_code_base64, amount, expires_at }
 *   - GET /api/v1/query?action=get_transaction&id=…  e  ?action=list_transactions&external_id=…
 *   - Status: pending, approved, processing, under_review, failed, refunded, chargeback
 *   - POST /api/v1/refund { transaction_id } (reembolso integral, só de transação aprovada)
 * NÃO documentado: host de produção (os exemplos usam outro domínio), sandbox, assinatura
 * do webhook, idempotência e limites. Por isso:
 *   - o host vem obrigatoriamente de PARADISE_API_BASE_URL (sem valor padrão);
 *   - o webhook nunca é tratado como prova: ele só dispara uma reconsulta autenticada;
 *   - nenhuma criação de cobrança é repetida automaticamente após timeout.
 */
import { timingSafeEqual, createHash } from 'node:crypto';
import express from 'express';
import { site } from './store-config.mjs';

export const paradiseStatus = Object.freeze({
  approved: 'paid',
  pending: 'pending',
  processing: 'pending',
  under_review: 'pending',
  failed: 'refused', // "recusado, cancelado ou expirou"
  refunded: 'refunded',
  // chargeback não tem equivalente automático: fica como estado desconhecido → revisão manual.
});

const referencePattern = /^[A-Za-z0-9_-]{6,64}$/;
const keyPattern = /^[\x21-\x7e]{16,256}$/;

export class ParadiseError extends Error {
  constructor(code, { status = null, retryable = false, detail = '' } = {}) {
    super('Paradise: ' + code);
    this.code = code;
    this.status = status;
    this.retryable = retryable;
    this.detail = detail; // motivo informado pela Paradise, já sem dados pessoais
  }
}

/** Motivo do erro devolvido pela Paradise, seguro para log: sem e-mails, sem sequências de números, curto. */
export function providerDetail(json) {
  const raw = json?.message ?? json?.error ?? json?.errors ?? json?.msg ?? json?.detail ?? '';
  const text = typeof raw === 'string' ? raw : JSON.stringify(raw);
  return String(text ?? '').replace(/[^\s@"()]+@[^\s@"()]+/g, '[email]').replace(/\d[\d.\-/ ]{4,}\d/g, '[n]')
    .replace(/[^\p{L}\p{N} .,:;_()[\]'"{}-]/gu, '').slice(0, 200);
}

/** "AAAA-MM-DD HH:MM:SS" sem fuso → horário de Brasília (UTC−3, sem horário de verão desde 2019). */
export function parseBrasiliaTime(value) {
  if (typeof value !== 'string') return null;
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})$/.exec(value.trim());
  if (!m) return null;
  const date = new Date(`${m[1]}T${m[2]}.000-03:00`);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

const digits = (value) => String(value ?? '').replace(/\D/g, '');

/** Valida e normaliza dados do comprador antes de qualquer requisição. */
export function buildTransactionBody({ amountCents, reference, description, customer, address, postbackUrl, productHash, tracking }) {
  if (!Number.isSafeInteger(amountCents) || amountCents < 100 || amountCents > 100_000_00) throw new ParadiseError('INVALID_AMOUNT');
  if (!referencePattern.test(reference ?? '')) throw new ParadiseError('INVALID_REFERENCE');
  const name = String(customer?.name ?? '').trim();
  const email = String(customer?.email ?? '').trim().toLowerCase();
  const document = digits(customer?.document);
  const phone = digits(customer?.phone);
  if (name.length < 3 || name.length > 120) throw new ParadiseError('INVALID_CUSTOMER_NAME');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 160) throw new ParadiseError('INVALID_CUSTOMER_EMAIL');
  if (document.length !== 11 && document.length !== 14) throw new ParadiseError('INVALID_CUSTOMER_DOCUMENT');
  if (phone.length < 10 || phone.length > 11) throw new ParadiseError('INVALID_CUSTOMER_PHONE');
  const body = {
    amount: amountCents,
    description: String(description ?? '').trim().slice(0, 120) || `Pedido ${site.name}`,
    reference,
    customer: { name, email, document, phone },
    ...(productHash ? { productHash } : { source: 'api_externa' }),
  };
  if (postbackUrl) {
    const url = new URL(postbackUrl);
    if (url.protocol !== 'https:') throw new ParadiseError('POSTBACK_MUST_BE_HTTPS');
    body.postback_url = url.href;
  }
  if (address) {
    body.address = {
      street: address.street, number: address.number, complement: address.complement || undefined,
      neighborhood: address.neighborhood, city: address.city,
      state: String(address.state ?? '').toUpperCase().slice(0, 2), zipcode: digits(address.zipcode),
    };
  }
  if (tracking && typeof tracking === 'object') {
    const allowed = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'src', 'sck'];
    const clean = Object.fromEntries(allowed.filter((k) => typeof tracking[k] === 'string').map((k) => [k, tracking[k].slice(0, 120)]));
    if (Object.keys(clean).length) body.tracking = clean;
  }
  return body;
}

export function createParadiseClient({ apiKey, baseUrl, storeId, productHash = '', fetchImpl = fetch, timeoutMs = 10000 } = {}) {
  if (!apiKey || !keyPattern.test(apiKey) || !baseUrl) return null;
  const origin = new URL(baseUrl);
  if (origin.protocol !== 'https:' || origin.username || origin.password || origin.pathname !== '/' || origin.search) {
    throw new ParadiseError('BASE_URL_MUST_BE_HTTPS_ORIGIN');
  }
  if (!/^[A-Za-z0-9]{1,32}$/.test(String(storeId ?? ''))) throw new ParadiseError('STORE_ID_REQUIRED');

  async function call(method, path, { query, body } = {}) {
    const url = new URL(path, origin.origin);
    if (query) for (const [k, v] of Object.entries(query)) url.searchParams.set(k, String(v));
    let res;
    try {
      res = await fetchImpl(url.href, {
        method,
        headers: { 'X-API-Key': apiKey, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new ParadiseError(error?.name === 'TimeoutError' ? 'TIMEOUT' : 'NETWORK_ERROR', { retryable: true });
    }
    let json = null;
    try { json = await res.json(); } catch { json = null; }
    if (!res.ok) throw new ParadiseError('HTTP_' + res.status, { status: res.status, retryable: res.status >= 500, detail: providerDetail(json) });
    return json;
  }

  /** Snapshot no formato de decideVerifiedPixEvent (server/pix-state.mjs). */
  function toCharge(row) {
    if (!row || typeof row !== 'object') return null;
    const amountCents = Number(row.amount);
    const status = paradiseStatus[String(row.status ?? '').toLowerCase()] ?? 'unknown:' + String(row.status ?? '').slice(0, 20);
    return {
      provider: 'paradise',
      chargeId: String(row.id ?? row.transaction_id ?? ''),
      merchantId: String(storeId),
      orderId: String(row.external_id ?? ''),
      method: 'pix',
      currency: 'BRL',
      amountCents: Number.isSafeInteger(amountCents) ? amountCents : NaN,
      status,
      // A consulta não traz "pago em"; updated_at é o melhor dado disponível para o momento da aprovação.
      paidAt: status === 'paid' ? parseBrasiliaTime(row.updated_at) : undefined,
      refundedAmountCents: status === 'refunded' ? amountCents : undefined,
      providerStatus: String(row.status ?? ''),
    };
  }

  return {
    /**
     * Cria a cobrança Pix. Em TIMEOUT/NETWORK_ERROR a cobrança pode ter sido criada:
     * use findByReference antes de tentar de novo — nunca reenviar às cegas.
     */
    async createPix(input) {
      const body = buildTransactionBody({ ...input, productHash: input.productHash ?? productHash });
      const json = await call('POST', '/api/v1/transaction', { body });
      const qr = json?.qr_code_base64;
      if (json?.status !== 'success' || json.transaction_id == null || typeof json.qr_code !== 'string' || !json.qr_code ||
          typeof qr !== 'string' || !qr.startsWith('data:image/png;base64,') || qr.length > 200_000) {
        throw new ParadiseError('UNEXPECTED_CREATE_RESPONSE');
      }
      if (Number(json.amount) !== body.amount) throw new ParadiseError('AMOUNT_MISMATCH');
      return {
        chargeId: String(json.transaction_id),
        reference: body.reference,
        amountCents: body.amount,
        pixCode: json.qr_code,
        qrCodeDataUri: qr,
        expiresAt: parseBrasiliaTime(json.expires_at),
      };
    },
    async getCharge(chargeId) {
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(String(chargeId))) throw new ParadiseError('INVALID_CHARGE_ID');
      return toCharge(await call('GET', '/api/v1/query', { query: { action: 'get_transaction', id: chargeId } }));
    },
    /** Consulta pela referência da loja; mais de um resultado exige revisão manual. */
    async findByReference(reference) {
      if (!referencePattern.test(reference ?? '')) throw new ParadiseError('INVALID_REFERENCE');
      const rows = await call('GET', '/api/v1/query', { query: { action: 'list_transactions', external_id: reference } });
      if (!Array.isArray(rows)) throw new ParadiseError('UNEXPECTED_QUERY_RESPONSE');
      const matches = rows.filter((row) => String(row?.external_id) === reference);
      if (matches.length > 1) throw new ParadiseError('MULTIPLE_CHARGES_FOR_REFERENCE');
      return matches.length ? toCharge(matches[0]) : null;
    },
    /** Reembolso integral. Só deve ser chamado por ação administrativa autenticada. */
    async refund(chargeId) {
      const id = Number(chargeId);
      if (!Number.isSafeInteger(id) || id <= 0) throw new ParadiseError('INVALID_CHARGE_ID');
      const json = await call('POST', '/api/v1/refund', { body: { transaction_id: id } });
      if (json?.success !== true) throw new ParadiseError('REFUND_NOT_CONFIRMED');
      return { requested: true };
    },
  };
}

const sameToken = (a, b) => {
  const x = createHash('sha256').update(String(a)).digest();
  const y = createHash('sha256').update(String(b)).digest();
  return timingSafeEqual(x, y);
};

/**
 * Rota do webhook: POST /webhooks/paradise/:token
 * - O token secreto (PARADISE_WEBHOOK_TOKEN) faz parte da postback_url, pois a Paradise
 *   não documenta assinatura. Ainda assim, o corpo NÃO é confiável: usamos apenas a
 *   referência para reconsultar a cobrança na API e repassamos esse snapshot verificado.
 * - onVerifiedCharge(charge, eventId) deve aplicar decideVerifiedPixEvent numa transação.
 */
export function createParadiseWebhook({ client, token, onVerifiedCharge, log = () => {} }) {
  if (!client || !token || token.length < 32) return null;
  const router = express.Router();
  router.post('/webhooks/paradise/:token', express.json({ limit: '32kb' }), async (req, res) => {
    if (!sameToken(req.params.token, token)) return res.sendStatus(404);
    const reference = typeof req.body?.external_id === 'string' ? req.body.external_id
      : typeof req.body?.store_reference === 'string' ? req.body.store_reference : '';
    if (!referencePattern.test(reference)) return res.sendStatus(200); // nada a fazer; evita reenvios infinitos
    try {
      const charge = await client.findByReference(reference);
      if (!charge) return res.sendStatus(200);
      const eventId = `paradise:${charge.chargeId}:${charge.providerStatus}`.slice(0, 200);
      await onVerifiedCharge(charge, eventId);
      log('paradise.webhook', { charge: charge.chargeId, status: charge.status });
      return res.sendStatus(200);
    } catch (error) {
      log('paradise.webhook.error', { code: error?.code ?? 'UNKNOWN' });
      // Falha temporária na reconsulta: pedir novo envio.
      return res.sendStatus(error?.retryable ? 503 : 200);
    }
  });
  return router;
}
