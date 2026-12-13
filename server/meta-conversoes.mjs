/**
 * API de Conversões da Meta: os eventos do Pixel também saem do servidor da loja, para não se perderem com
 * bloqueadores, iPhone (ITP) ou página fechada antes da hora.
 *
 *   POST https://graph.facebook.com/{versão}/{ID do pixel}/events   { data: [...], access_token }
 *   (documentação: developers.facebook.com/docs/marketing-api/conversions-api)
 *
 * - Token só na Vercel (META_CONVERSIONS_TOKEN); nunca vai para o navegador nem para o log.
 * - O ID do pixel é o mesmo do navegador (META_PIXEL_ID ou o salvo no painel).
 * - LGPD: só envia para quem aceitou medição/publicidade no aviso de cookies (cookie sc_consent, gravado por
 *   store.js com a mesma regra que carrega o Pixel no navegador). Sem consentimento, nada sai do servidor.
 * - Deduplicação: cada evento leva o mesmo event_id no navegador (fbq eventID) e no servidor.
 * - Compra: enviada uma única vez, quando o pagamento é confirmado pelo gateway, com e-mail, celular, nome,
 *   cidade, estado e CEP em SHA-256 (como a Meta exige). Os sinais do navegador (fbp, fbc, IP, navegador)
 *   ficam guardados só até esse envio (sports.order_meta_signals, migração 040) e depois são apagados.
 * - Falha na Meta nunca atrapalha a navegação nem a compra.
 */
import { createHash, randomUUID } from 'node:crypto';

const VERSAO_PADRAO = 'v27.0';
export const CONSENT_COOKIE = 'sc_consent';

const sha = (v) => createHash('sha256').update(v).digest('hex');
const clip = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const plain = (v) => String(v ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Configuração lida do ambiente: null (desligado), { error } ou { token, version, testCode }. */
export function metaConversionsConfig(env = process.env) {
  const token = String(env.META_CONVERSIONS_TOKEN ?? '').trim();
  if (!token) return null;
  if (!/^[A-Za-z0-9_|.-]{20,600}$/.test(token)) return { error: 'META_CONVERSIONS_TOKEN inválido (copie o token inteiro, sem espaços).' };
  const version = String(env.META_GRAPH_VERSION ?? '').trim() || VERSAO_PADRAO;
  if (!/^v\d{1,3}\.\d$/.test(version)) return { error: 'META_GRAPH_VERSION inválida (ex.: v27.0).' };
  const testCode = String(env.META_TEST_EVENT_CODE ?? '').trim();
  return { token, version, testCode: /^[A-Za-z0-9]{3,40}$/.test(testCode) ? testCode : '' };
}

function readCookie(req, name) {
  const part = req.headers?.cookie?.split(';').map((s) => s.trim()).find((s) => s.startsWith(name + '='));
  if (!part) return '';
  try { return decodeURIComponent(part.slice(name.length + 1)); } catch { return ''; }
}

/** Mesma regra do navegador: medição ou publicidade aceitas no aviso de cookies ("a1m0", "a0m1", "a1m1"). */
export function hasConsent(req) {
  const v = readCookie(req, CONSENT_COOKIE);
  return /^a[01]m[01]$/.test(v) && v !== 'a0m0';
}

/** Identificador de evento vindo do navegador (formulário) ou gerado aqui. */
export const eventIdFrom = (value, prefix) => (typeof value === 'string' && /^[a-z]{2,10}-[A-Za-z0-9-]{8,64}$/.test(value) ? value : `${prefix}-${randomUUID()}`);

/** Sinais do navegador que a Meta usa para ligar o evento ao anúncio (sem dados pessoais em claro). */
export function browserSignals(req, now = Date.now()) {
  const fbp = readCookie(req, '_fbp');
  let fbc = readCookie(req, '_fbc');
  const fbclid = typeof req.query?.fbclid === 'string' ? req.query.fbclid : '';
  if (!/^fb\.\d\.\d+\.[A-Za-z0-9_-]{1,255}$/.test(fbc)) fbc = /^[A-Za-z0-9_-]{10,255}$/.test(fbclid) ? `fb.1.${now}.${fbclid}` : '';
  return {
    fbp: /^fb\.\d\.\d+\.\d+$/.test(fbp) ? fbp : '',
    fbc,
    ip: clip(req.ip ?? '', 64),
    ua: clip(req.get?.('user-agent') ?? '', 500),
  };
}

/** Dados do comprador no formato da Meta (normalizados e em SHA-256). */
export function hashedBuyer(b) {
  const out = {};
  const email = String(b.email ?? '').trim().toLowerCase();
  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { out.em = [sha(email)]; out.external_id = [sha(email)]; }
  let phone = String(b.phone ?? '').replace(/\D/g, '');
  if (/^\d{10,11}$/.test(phone)) phone = '55' + phone;
  if (/^55\d{10,11}$/.test(phone)) out.ph = [sha(phone)];
  const names = plain(b.name).replace(/[^a-z\s]/g, '').trim().split(/\s+/).filter(Boolean);
  if (names.length) out.fn = [sha(names[0])];
  if (names.length > 1) out.ln = [sha(names[names.length - 1])];
  const city = plain(b.city).replace(/[^a-z]/g, '');
  if (city) out.ct = [sha(city)];
  const state = plain(b.state).replace(/[^a-z]/g, '');
  if (/^[a-z]{2}$/.test(state)) out.st = [sha(state)];
  const zip = String(b.zip ?? '').replace(/\D/g, '');
  if (/^\d{8}$/.test(zip)) out.zp = [sha(zip)];
  out.country = [sha('br')];
  return out;
}

const userData = (s) => Object.fromEntries(Object.entries({
  client_ip_address: s.ip, client_user_agent: s.ua, fbp: s.fbp, fbc: s.fbc,
}).filter(([, v]) => v));

/** Mantém a função viva até o envio terminar (Vercel); fora dela, só não espera. */
function background(promise) {
  const ctx = globalThis[Symbol.for('@vercel/request-context')]?.get?.();
  if (typeof ctx?.waitUntil === 'function') ctx.waitUntil(promise);
  return promise;
}

/**
 * @param o.pixelId  () => ID do pixel em uso (env ou painel); sem ID, nada é enviado
 * @param o.origin   origem pública da loja (event_source_url)
 */
export function createMetaConversions({ db, token, version = VERSAO_PADRAO, testCode = '', pixelId, origin = '', fetchImpl = fetch, log = console.error, now = () => new Date() }) {
  const pixel = () => { const id = String(pixelId?.() ?? ''); return /^\d{6,20}$/.test(id) ? id : ''; };
  const time = () => Math.floor(now().getTime() / 1000);

  async function send(events) {
    const id = pixel();
    if (!id || !events.length) return { sent: false, reason: 'sem-pixel' };
    try {
      const body = { data: events, access_token: token, ...(testCode ? { test_event_code: testCode } : {}) };
      const r = await fetchImpl(`https://graph.facebook.com/${version}/${id}/events`, {
        method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(5000),
      });
      if (r.ok) return { sent: true };
      const err = await r.json().catch(() => null);
      // Só o código do erro (nunca o token nem os dados do cliente).
      log('meta.conversoes.erro', r.status, Number.isInteger(err?.error?.code) ? err.error.code : '', String(err?.error?.error_subcode ?? '').slice(0, 12));
      return { sent: false, reason: 'http-' + r.status };
    } catch (error) {
      log('meta.conversoes.falha', error?.name === 'TimeoutError' ? 'timeout' : 'rede');
      return { sent: false, reason: 'rede' };
    }
  }

  /** Evento de navegação (ViewContent, AddToCart, InitiateCheckout). Em segundo plano; sem consentimento, nada. */
  function pageEvent(req, { name, eventId, url, custom = {} }) {
    if (!hasConsent(req) || !pixel()) return Promise.resolve({ sent: false, reason: 'sem-consentimento' });
    const event = {
      event_name: name, event_time: time(), event_id: eventId, action_source: 'website',
      event_source_url: clip(url || origin + (req.originalUrl ?? '/'), 500),
      user_data: userData(browserSignals(req, now().getTime())),
      custom_data: custom,
    };
    return background(send([event]));
  }

  // Tabela da migração 040: sem ela, a compra não é enviada (a navegação continua).
  let ready = null; let checkedAt = 0;
  async function tableReady() {
    if (ready || Date.now() - checkedAt < 60_000) return Boolean(ready);
    checkedAt = Date.now();
    const { rows: [r] } = await db.query("SELECT to_regclass('sports.order_meta_signals') IS NOT NULL AS ok").catch(() => ({ rows: [] }));
    ready = Boolean(r?.ok);
    return ready;
  }

  /** Ao criar o pedido: guarda os sinais do navegador para a compra (só com consentimento). */
  async function rememberOrder(orderId, req) {
    if (!hasConsent(req) || !(await tableReady().catch(() => false))) return false;
    const s = browserSignals(req, now().getTime());
    try {
      await db.query(`INSERT INTO sports.order_meta_signals (order_id, fbp, fbc, client_ip, user_agent, source_url)
        VALUES ($1, nullif($2, ''), nullif($3, ''), nullif($4, ''), nullif($5, ''), $6) ON CONFLICT (order_id) DO NOTHING`,
      [orderId, s.fbp, s.fbc, s.ip, s.ua, clip(origin + '/finalizar', 500)]);
      return true;
    } catch (error) {
      log('meta.conversoes.sinais', /^[A-Z0-9_]{1,40}$/.test(error?.code ?? '') ? error.code : 'SEM_CODIGO');
      return false;
    }
  }

  /** Pagamento confirmado: envia "Purchase" uma única vez por pedido. */
  async function purchase(orderId) {
    if (!pixel() || !(await tableReady().catch(() => false))) return { sent: false, reason: 'desligado' };
    // Reserva o envio (só um processo envia, mesmo com webhooks repetidos).
    const { rows: [s] } = await db.query(
      `UPDATE sports.order_meta_signals SET purchase_sent_at = now() WHERE order_id = $1 AND purchase_sent_at IS NULL
       RETURNING fbp, fbc, client_ip, user_agent, source_url`, [orderId]);
    if (!s) return { sent: false, reason: 'sem-consentimento-ou-enviado' };
    const { rows: [o] } = await db.query(
      `SELECT o.order_number::text AS numero, o.total_cents, d.buyer_name, d.buyer_email, d.buyer_phone, d.city, d.state, d.postal_code
         FROM sports.orders o JOIN sports.order_private_details d ON d.order_id = o.id WHERE o.id = $1`, [orderId]);
    const { rows: items } = await db.query(
      `SELECT coalesce(p.slug, i.sku_snapshot) AS id, i.quantity, i.unit_price_cents FROM sports.order_items i
         LEFT JOIN sports.variants v ON v.id = i.variant_id LEFT JOIN sports.products p ON p.id = v.product_id WHERE i.order_id = $1`, [orderId]);
    if (!o) return { sent: false, reason: 'pedido' };
    const result = await send([{
      event_name: 'Purchase', event_time: time(), event_id: 'compra-' + o.numero, action_source: 'website',
      event_source_url: s.source_url ?? origin,
      user_data: { ...hashedBuyer({ email: o.buyer_email, phone: o.buyer_phone, name: o.buyer_name, city: o.city, state: o.state, zip: o.postal_code }),
        ...userData({ ip: s.client_ip, ua: s.user_agent, fbp: s.fbp, fbc: s.fbc }) },
      custom_data: {
        currency: 'BRL', value: o.total_cents / 100, order_id: o.numero, content_type: 'product',
        content_ids: [...new Set(items.map((i) => i.id))],
        contents: items.map((i) => ({ id: i.id, quantity: i.quantity, item_price: i.unit_price_cents / 100 })),
        num_items: items.reduce((n, i) => n + i.quantity, 0),
      },
    }]);
    // Enviado: apaga os sinais do navegador (minimização). Falhou: libera para a próxima confirmação tentar de novo.
    await db.query(result.sent
      ? 'UPDATE sports.order_meta_signals SET fbp = NULL, fbc = NULL, client_ip = NULL, user_agent = NULL WHERE order_id = $1'
      : 'UPDATE sports.order_meta_signals SET purchase_sent_at = NULL WHERE order_id = $1', [orderId]).catch(() => {});
    return result;
  }

  return { pageEvent, rememberOrder, purchase, send };
}
