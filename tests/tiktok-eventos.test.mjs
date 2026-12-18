import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { tiktokEventsConfig, createTikTokEvents, hashedTikTokUser, tiktokSignals, combinarConversoes, TIKTOK_EVENTS_URL } from '../server/tiktok-eventos.mjs';

const sha = (v) => createHash('sha256').update(v).digest('hex');
const req = ({ cookie = '', query = {} } = {}) => ({ headers: { cookie }, query, ip: '177.1.2.3', originalUrl: '/produto/x', get: (h) => ({ 'user-agent': 'Mozilla/5.0 Teste', referer: '' })[h.toLowerCase()] });
const ACEITOU = 'sc_consent=a1m1; _ttp=2abcDEF123; sc_clid=' + encodeURIComponent('t=1700000000000&ad=17900&tt=E.C.P.xyz');

test('tiktok events: config, signals and hashed buyer (email lowercase, phone E.164)', () => {
  assert.equal(tiktokEventsConfig({}), null);
  assert.match(tiktokEventsConfig({ TIKTOK_EVENTS_ACCESS_TOKEN: 'curto' }).error, /inválido/);
  assert.deepEqual(tiktokEventsConfig({ TIKTOK_EVENTS_ACCESS_TOKEN: 'a'.repeat(40), TIKTOK_EVENTS_TEST_CODE: 'TEST123' }), { token: 'a'.repeat(40), testCode: 'TEST123' });
  assert.deepEqual(tiktokSignals(req({ cookie: ACEITOU })), { ttclid: 'E.C.P.xyz', ttp: '2abcDEF123', ip: '177.1.2.3', ua: 'Mozilla/5.0 Teste' });
  assert.equal(tiktokSignals(req({ cookie: ACEITOU, query: { ttclid: 'novo.clique' } })).ttclid, 'novo.clique', 'click on this page wins');
  assert.deepEqual(hashedTikTokUser({ email: ' Ana@Ex.com ', phone: '(11) 91234-5678' }),
    { email: sha('ana@ex.com'), external_id: sha('ana@ex.com'), phone: sha('+5511912345678') });
  assert.deepEqual(hashedTikTokUser({ email: 'x', phone: '123' }), {});
});

test('tiktok events: page events only with consent and pixel; official body shape; token never in the log', async () => {
  const calls = [], logs = [];
  let resposta = { code: 0, message: 'OK' };
  const fetchImpl = async (url, init) => { calls.push({ url, init, body: JSON.parse(init.body) }); return new Response(JSON.stringify(resposta)); };
  let pixel = 'C0ABCDEF1234567';
  const ev = createTikTokEvents({ db: null, token: 'tok-'.padEnd(30, 'x'), testCode: 'T1', pixelId: () => pixel, origin: 'https://loja.test', fetchImpl, log: (...a) => logs.push(a), now: () => new Date(1_700_000_000_000) });
  const custom = { currency: 'BRL', value: 199.9, content_type: 'product', content_ids: ['chuteira-x'], contents: [{ id: 'chuteira-x', quantity: 1, item_price: 199.9 }] };

  assert.equal((await ev.pageEvent(req(), { name: 'ViewContent', eventId: 'ver-1', custom })).sent, false, 'no consent');
  assert.equal((await ev.pageEvent(req({ cookie: ACEITOU }), { name: 'Search', eventId: 'x-1' })).sent, false, 'event not mapped');
  assert.equal((await ev.pageEvent(req({ cookie: ACEITOU }), { name: 'AddToCart', eventId: 'cart-abc12345', url: 'https://loja.test/produto/chuteira-x', custom })).sent, true);
  assert.equal(calls.length, 1);
  const c = calls[0];
  assert.equal(c.url, TIKTOK_EVENTS_URL);
  assert.equal(c.init.headers['Access-Token'], 'tok-'.padEnd(30, 'x'));
  assert.deepEqual(c.body, {
    event_source: 'web', event_source_id: 'C0ABCDEF1234567', test_event_code: 'T1',
    data: [{ event: 'AddToCart', event_time: 1_700_000_000, event_id: 'cart-abc12345',
      user: { ttclid: 'E.C.P.xyz', ttp: '2abcDEF123', ip: '177.1.2.3', user_agent: 'Mozilla/5.0 Teste' },
      properties: { currency: 'BRL', content_type: 'product', value: 199.9, contents: [{ content_id: 'chuteira-x', quantity: 1, price: 199.9 }] },
      page: { url: 'https://loja.test/produto/chuteira-x' } }],
  });

  resposta = { code: 40001, message: 'Invalid access token tok-xxxx' };
  assert.deepEqual(await ev.pageEvent(req({ cookie: ACEITOU }), { name: 'ViewContent', eventId: 'ver-2', custom }), { sent: false, reason: 'codigo-40001' });
  assert.ok(!JSON.stringify(logs).includes('tok-'), 'token not logged');
  pixel = '';
  assert.equal((await ev.pageEvent(req({ cookie: ACEITOU }), { name: 'ViewContent', eventId: 'ver-3', custom })).sent, false);
});

test('tiktok events: CompletePayment once per order with hashed buyer, signals erased after sending, retried after a failure', async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec("create role anon; create role authenticated; create schema auth; create function auth.uid() returns uuid language sql as $$select null::uuid$$;");
  for (const f of (await readdir(new URL('../db/migrations/', import.meta.url))).filter((n) => n.endsWith('.sql')).sort()) {
    await db.exec(await readFile(new URL('../db/migrations/' + f, import.meta.url), 'utf8'));
  }
  await db.exec(`INSERT INTO sports.categories (name, slug) VALUES ('Campo E', 'campo-eventos');
    INSERT INTO sports.products (category_id, name, slug, published_at) SELECT id, 'Chuteira E', 'chuteira-e', now() FROM sports.categories WHERE slug = 'campo-eventos';
    INSERT INTO sports.variants (product_id, sku, size_label, color_label, price_cents, active, unlimited_stock) SELECT id, 'CE-40', '40', 'Preta', 25000, true, true FROM sports.products WHERE slug = 'chuteira-e';`);
  const { rows: [o] } = await db.query("INSERT INTO sports.orders (status, subtotal_cents, shipping_cents) VALUES ('confirmed', 25000, 0) RETURNING id, order_number");
  await db.query(`INSERT INTO sports.order_items (order_id, variant_id, sku_snapshot, product_snapshot, size_snapshot, color_snapshot, quantity, unit_price_cents)
    SELECT $1, id, sku, 'Chuteira E', '40', 'Preta', 1, 25000 FROM sports.variants WHERE sku = 'CE-40'`, [o.id]);
  await db.query(`INSERT INTO sports.order_private_details (order_id, buyer_name, buyer_email, buyer_phone, postal_code, street, street_number, neighborhood, city, state)
    VALUES ($1, 'Ana Lima', 'ana@ex.com', '11912345678', '01001000', 'Rua A', '1', 'Centro', 'São Paulo', 'SP')`, [o.id]);

  const enviados = [];
  let falhar = true;
  const fetchImpl = async (_url, init) => { enviados.push(JSON.parse(init.body)); return new Response(JSON.stringify(falhar ? { code: 50000 } : { code: 0 })); };
  const ev = createTikTokEvents({ db, token: 'a'.repeat(30), pixelId: () => 'C0ABCDEF1234567', origin: 'https://loja.test', fetchImpl, log: () => {} });
  assert.equal(await ev.rememberOrder(o.id, req()), false, 'no consent, nothing stored');
  assert.equal(await ev.rememberOrder(o.id, req({ cookie: ACEITOU })), true);
  assert.equal((await ev.purchase(o.id)).sent, false);
  falhar = false;
  assert.equal((await ev.purchase(o.id)).sent, true, 'released after the failure');
  assert.equal((await ev.purchase(o.id)).reason, 'sem-consentimento-ou-enviado', 'never twice');
  const compra = enviados.at(-1).data[0];
  assert.equal(compra.event, 'CompletePayment');
  assert.equal(compra.event_id, 'compra-' + o.order_number);
  assert.deepEqual(compra.user, { email: sha('ana@ex.com'), external_id: sha('ana@ex.com'), phone: sha('+5511912345678'), ttclid: 'E.C.P.xyz', ttp: '2abcDEF123', ip: '177.1.2.3', user_agent: 'Mozilla/5.0 Teste' });
  assert.deepEqual(compra.properties, { currency: 'BRL', value: 250, order_id: String(o.order_number), content_type: 'product',
    contents: [{ content_id: 'chuteira-e', content_name: 'Chuteira E', quantity: 1, price: 250 }] });
  assert.ok(!JSON.stringify(enviados).includes('ana@ex.com'), 'email only hashed');
  const { rows: [s] } = await db.query('SELECT ttclid, ttp, client_ip, user_agent, purchase_sent_at FROM sports.order_tiktok_signals WHERE order_id = $1', [o.id]);
  assert.deepEqual([s.ttclid, s.ttp, s.client_ip, s.user_agent], [null, null, null, null]);
  assert.ok(s.purchase_sent_at);
});

test('meta and tiktok together: one call reaches both; one failing does not stop the other', async () => {
  const chamadas = [];
  const meta = { pageEvent: async () => { chamadas.push('meta'); throw Error('x'); }, rememberOrder: async () => false, purchase: async () => { throw Error('x'); } };
  const tiktok = { pageEvent: async () => { chamadas.push('tiktok'); return { sent: true }; }, rememberOrder: async () => true, purchase: async () => ({ sent: true }) };
  assert.equal(combinarConversoes([null, null]), null);
  assert.equal(combinarConversoes([meta, null]), meta);
  const ambos = combinarConversoes([meta, tiktok]);
  assert.deepEqual(await ambos.pageEvent({}, {}), [{ sent: false }, { sent: true }]);
  assert.deepEqual(chamadas, ['meta', 'tiktok']);
  assert.equal(await ambos.rememberOrder('id', {}), true);
  assert.deepEqual(await ambos.purchase('id'), [{ sent: false }, { sent: true }]);
});
