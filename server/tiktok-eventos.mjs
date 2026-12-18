/**
 * Events API do TikTok (Fase 3): os eventos do pixel também saem do servidor da loja, para não se perderem com
 * bloqueadores, iPhone (ITP) ou página fechada antes da hora. Mesmo molde da API de Conversões da Meta.
 *
 *   POST https://business-api.tiktok.com/open_api/v1.3/event/track/   (cabeçalho Access-Token)
 *   { event_source: 'web', event_source_id: <código do pixel>, data: [{ event, event_time, event_id, user, properties, page }] }
 *   Resposta { code, message }: code 0 = recebido.
 *   Documentação: TikTok for Business → Events API 2.0. Confira os eventos em Events Manager → Test Events
 *   (TIKTOK_EVENTS_TEST_CODE) antes de considerar a integração validada.
 *
 * - Token só na Vercel (TIKTOK_EVENTS_ACCESS_TOKEN, gerado no Events Manager do pixel); nunca vai para o navegador nem para o log.
 * - Pixel: o mesmo do navegador (TIKTOK_PIXEL_ID ou o salvo no painel).
 * - LGPD: só envia para quem aceitou medição/publicidade no aviso de cookies (mesma regra da Meta).
 * - Deduplicação: o navegador manda o mesmo event_id (ttq.track(..., { event_id })).
 * - Compra (CompletePayment): uma vez por pedido, na confirmação do gateway, com e-mail e celular em SHA-256, ttclid e
 *   cookie _ttp. Os sinais do navegador ficam em sports.order_tiktok_signals (migração 050) só até o envio.
 */
import { createHash } from 'node:crypto';
import { hasConsent } from './meta-conversoes.mjs';
import { clickFrom } from './atribuicao.mjs';

export const TIKTOK_EVENTS_URL = 'https://business-api.tiktok.com/open_api/v1.3/event/track/';
const NOMES = { ViewContent: 'ViewContent', AddToCart: 'AddToCart', InitiateCheckout: 'InitiateCheckout', Purchase: 'CompletePayment' };
const sha = (v) => createHash('sha256').update(v).digest('hex');
const clip = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

/** null (desligado), { error } ou { token, testCode }. */
export function tiktokEventsConfig(env = process.env) {
  const token = String(env.TIKTOK_EVENTS_ACCESS_TOKEN ?? '').trim();
  if (!token) return null;
  if (!/^[A-Za-z0-9_.-]{20,600}$/.test(token)) return { error: 'TIKTOK_EVENTS_ACCESS_TOKEN inválido (copie o token inteiro, sem espaços).' };
  const testCode = String(env.TIKTOK_EVENTS_TEST_CODE ?? '').trim();
  return { token, testCode: /^[A-Za-z0-9]{3,40}$/.test(testCode) ? testCode : '' };
}

function readCookie(req, name) {
  const part = req.headers?.cookie?.split(';').map((s) => s.trim()).find((s) => s.startsWith(name + '='));
  if (!part) return '';
  try { return decodeURIComponent(part.slice(name.length + 1)); } catch { return ''; }
}

/** Sinais do navegador que o TikTok usa para ligar o evento ao anúncio. */
export function tiktokSignals(req) {
  const q = typeof req.query?.ttclid === 'string' ? req.query.ttclid : '';
  const ttclid = /^[A-Za-z0-9._-]{1,255}$/.test(q) ? q : clickFrom(req)?.tt ?? '';
  const ttp = readCookie(req, '_ttp');
  return { ttclid, ttp: /^[A-Za-z0-9._-]{1,200}$/.test(ttp) ? ttp : '', ip: clip(req.ip ?? '', 64), ua: clip(req.get?.('user-agent') ?? '', 500) };
}

/** E-mail e celular no formato do TikTok (normalizados e em SHA-256; celular em E.164 com +55). */
export function hashedTikTokUser({ email, phone }) {
  const out = {};
  const e = String(email ?? '').trim().toLowerCase();
  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) { out.email = sha(e); out.external_id = sha(e); }
  let p = String(phone ?? '').replace(/\D/g, '');
  if (/^\d{10,11}$/.test(p)) p = '55' + p;
  if (/^55\d{10,11}$/.test(p)) out.phone = sha('+' + p);
  return out;
}

/** Dados do evento no formato da Meta (custom_data) → propriedades do TikTok. */
function propriedades(custom = {}) {
  const p = { currency: custom.currency || 'BRL', content_type: 'product' };
  if (Number.isFinite(custom.value)) p.value = custom.value;
  if (custom.order_id) p.order_id = String(custom.order_id);
  const itens = Array.isArray(custom.contents) && custom.contents.length ? custom.contents
    : (custom.content_ids ?? []).map((id) => ({ id }));
  if (itens.length) {
    p.contents = itens.map((i) => ({ content_id: String(i.id), ...(i.quantity ? { quantity: i.quantity } : {}),
      ...(Number.isFinite(i.item_price) ? { price: i.item_price } : {}), ...(custom.content_name && itens.length === 1 ? { content_name: clip(custom.content_name, 200) } : {}) }));
  }
  return p;
}

function background(promise) {
  const ctx = globalThis[Symbol.for('@vercel/request-context')]?.get?.();
  if (typeof ctx?.waitUntil === 'function') ctx.waitUntil(promise);
  return promise;
}

/**
 * @param o.pixelId () => código do pixel em uso (env ou painel); sem código, nada é enviado
 * Mesma interface da Meta: pageEvent, rememberOrder, purchase.
 */
export function createTikTokEvents({ db, token, testCode = '', pixelId, origin = '', fetchImpl = fetch, log = console.error, now = () => new Date() }) {
  const pixel = () => { const id = String(pixelId?.() ?? ''); return /^[A-Z0-9]{8,32}$/.test(id) ? id : ''; };
  const time = () => Math.floor(now().getTime() / 1000);
  const user = (s) => Object.fromEntries(Object.entries({ ttclid: s.ttclid, ttp: s.ttp, ip: s.ip, user_agent: s.ua }).filter(([, v]) => v));

  async function send(events) {
    const id = pixel();
    if (!id || !events.length) return { sent: false, reason: 'sem-pixel' };
    try {
      const r = await fetchImpl(TIKTOK_EVENTS_URL, {
        method: 'POST', headers: { 'Access-Token': token, 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ event_source: 'web', event_source_id: id, ...(testCode ? { test_event_code: testCode } : {}), data: events }),
        redirect: 'error', signal: AbortSignal.timeout(5000),
      });
      const body = await r.json().catch(() => null);
      if (r.ok && body?.code === 0) return { sent: true };
      // Só o código (nunca o token nem os dados do cliente).
      log('tiktok.eventos.erro', r.status, Number.isInteger(body?.code) ? body.code : '');
      return { sent: false, reason: 'codigo-' + (body?.code ?? r.status) };
    } catch (error) {
      log('tiktok.eventos.falha', error?.name === 'TimeoutError' ? 'timeout' : 'rede');
      return { sent: false, reason: 'rede' };
    }
  }

  function pageEvent(req, { name, eventId, url, custom = {} }) {
    if (!NOMES[name] || !hasConsent(req) || !pixel()) return Promise.resolve({ sent: false, reason: 'sem-consentimento' });
    return background(send([{
      event: NOMES[name], event_time: time(), event_id: eventId,
      user: user(tiktokSignals(req)), properties: propriedades(custom),
      page: { url: clip(url || origin + (req.originalUrl ?? '/'), 500), ...(req.get?.('referer') ? { referrer: clip(req.get('referer'), 500) } : {}) },
    }]));
  }

  let ready = null; let checkedAt = 0;
  async function tableReady() {
    if (ready || Date.now() - checkedAt < 60_000) return Boolean(ready);
    checkedAt = Date.now();
    const { rows: [r] } = await db.query("SELECT to_regclass('sports.order_tiktok_signals') IS NOT NULL AS ok").catch(() => ({ rows: [] }));
    ready = Boolean(r?.ok);
    return ready;
  }

  async function rememberOrder(orderId, req) {
    if (!hasConsent(req) || !(await tableReady().catch(() => false))) return false;
    const s = tiktokSignals(req);
    try {
      await db.query(`INSERT INTO sports.order_tiktok_signals (order_id, ttclid, ttp, client_ip, user_agent, source_url)
        VALUES ($1, nullif($2, ''), nullif($3, ''), nullif($4, ''), nullif($5, ''), $6) ON CONFLICT (order_id) DO NOTHING`,
      [orderId, s.ttclid, s.ttp, s.ip, s.ua, clip(origin + '/finalizar', 500)]);
      return true;
    } catch (error) {
      log('tiktok.eventos.sinais', /^[A-Z0-9_]{1,40}$/.test(error?.code ?? '') ? error.code : 'SEM_CODIGO');
      return false;
    }
  }

  async function purchase(orderId) {
    if (!pixel() || !(await tableReady().catch(() => false))) return { sent: false, reason: 'desligado' };
    const { rows: [s] } = await db.query(
      `UPDATE sports.order_tiktok_signals SET purchase_sent_at = now() WHERE order_id = $1 AND purchase_sent_at IS NULL
       RETURNING ttclid, ttp, client_ip, user_agent, source_url`, [orderId]);
    if (!s) return { sent: false, reason: 'sem-consentimento-ou-enviado' };
    const { rows: [o] } = await db.query(
      `SELECT o.order_number::text AS numero, o.total_cents, d.buyer_email, d.buyer_phone
         FROM sports.orders o JOIN sports.order_private_details d ON d.order_id = o.id WHERE o.id = $1`, [orderId]);
    const { rows: items } = await db.query(
      `SELECT coalesce(p.slug, i.sku_snapshot) AS id, i.product_snapshot AS nome, i.quantity, i.unit_price_cents FROM sports.order_items i
         LEFT JOIN sports.variants v ON v.id = i.variant_id LEFT JOIN sports.products p ON p.id = v.product_id WHERE i.order_id = $1`, [orderId]);
    if (!o) return { sent: false, reason: 'pedido' };
    const result = await send([{
      event: 'CompletePayment', event_time: time(), event_id: 'compra-' + o.numero,
      user: { ...hashedTikTokUser({ email: o.buyer_email, phone: o.buyer_phone }), ...user({ ttclid: s.ttclid, ttp: s.ttp, ip: s.client_ip, ua: s.user_agent }) },
      properties: { currency: 'BRL', value: o.total_cents / 100, order_id: o.numero, content_type: 'product',
        contents: items.map((i) => ({ content_id: i.id, content_name: clip(i.nome, 200), quantity: i.quantity, price: i.unit_price_cents / 100 })) },
      page: { url: s.source_url ?? origin },
    }]);
    await db.query(result.sent
      ? 'UPDATE sports.order_tiktok_signals SET ttclid = NULL, ttp = NULL, client_ip = NULL, user_agent = NULL WHERE order_id = $1'
      : 'UPDATE sports.order_tiktok_signals SET purchase_sent_at = NULL WHERE order_id = $1', [orderId]).catch(() => {});
    return result;
  }

  return { pageEvent, rememberOrder, purchase, send };
}

/** Junta Meta e TikTok numa interface só (a loja chama uma vez; cada plataforma decide se envia). */
export function combinarConversoes(lista) {
  const ativos = lista.filter(Boolean);
  if (ativos.length <= 1) return ativos[0] ?? null;
  return {
    pageEvent: (req, ev) => Promise.all(ativos.map((c) => Promise.resolve().then(() => c.pageEvent(req, ev)).catch(() => ({ sent: false })))),
    rememberOrder: async (id, req) => (await Promise.all(ativos.map((c) => c.rememberOrder(id, req).catch(() => false)))).some(Boolean),
    purchase: (id) => Promise.all(ativos.map((c) => c.purchase(id).catch(() => ({ sent: false })))),
  };
}
