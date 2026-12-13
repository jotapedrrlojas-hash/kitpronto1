import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { metaConversionsConfig, hasConsent, browserSignals, hashedBuyer, eventIdFrom, createMetaConversions } from '../server/meta-conversoes.mjs';

const req = (cookie = '', extra = {}) => ({ headers: { cookie }, query: {}, ip: '203.0.113.9', get: (h) => (h === 'user-agent' ? 'Mozilla/5.0 Teste' : ''), originalUrl: '/produto/x', ...extra });
const h = (v) => createHash('sha256').update(v).digest('hex');

test('configuração: só com token; versão e código de teste validados', () => {
  assert.equal(metaConversionsConfig({}), null);
  assert.match(metaConversionsConfig({ META_CONVERSIONS_TOKEN: 'curto' }).error, /META_CONVERSIONS_TOKEN/);
  assert.match(metaConversionsConfig({ META_CONVERSIONS_TOKEN: 'E'.repeat(40), META_GRAPH_VERSION: '27' }).error, /META_GRAPH_VERSION/);
  assert.deepEqual(metaConversionsConfig({ META_CONVERSIONS_TOKEN: ' ' + 'E'.repeat(40) + ' ', META_TEST_EVENT_CODE: 'TEST123' }), { token: 'E'.repeat(40), version: 'v27.0', testCode: 'TEST123' });
});

test('consentimento: mesma regra do Pixel no navegador (medição ou publicidade)', () => {
  assert.equal(hasConsent(req()), false);
  assert.equal(hasConsent(req('sc_consent=a0m0')), false);
  assert.equal(hasConsent(req('sc_consent=a1m0')), true);
  assert.equal(hasConsent(req('x=1; sc_consent=a0m1')), true);
  assert.equal(hasConsent(req('sc_consent=sim')), false);
});

test('sinais do navegador e dados do comprador (SHA-256, normalizados)', () => {
  const s = browserSignals(req('_fbp=fb.1.170.123; _fbc=lixo'), 1700000000000);
  assert.deepEqual(s, { fbp: 'fb.1.170.123', fbc: '', ip: '203.0.113.9', ua: 'Mozilla/5.0 Teste' });
  assert.equal(browserSignals(req('', { query: { fbclid: 'IwAR1234567890' } }), 5).fbc, 'fb.1.5.IwAR1234567890');
  const b = hashedBuyer({ email: ' Ana@Ex.com ', phone: '(21) 99999-8888', name: 'Ána Maria Souza', city: 'Niterói', state: 'rj', zip: '24020-000' });
  assert.deepEqual(b, { em: [h('ana@ex.com')], external_id: [h('ana@ex.com')], ph: [h('5521999998888')], fn: [h('ana')], ln: [h('souza')],
    ct: [h('niteroi')], st: [h('rj')], zp: [h('24020000')], country: [h('br')] });
  assert.equal(eventIdFrom('cart-abc12345', 'cart'), 'cart-abc12345');
  assert.match(eventIdFrom('<script>', 'cart'), /^cart-[0-9a-f-]{36}$/);
});

test('envio: sem consentimento ou sem pixel, nada; erro da Meta não lança e não registra o token', async () => {
  const calls = [], logs = [];
  let status = 200;
  const fetchImpl = async (url, o) => { calls.push({ url, body: JSON.parse(o.body) }); return { ok: status === 200, status, json: async () => ({ error: { code: 190, error_subcode: 463 } }) }; };
  let pixel = '';
  const capi = createMetaConversions({ db: null, token: 'S'.repeat(40), testCode: 'TEST1', origin: 'https://loja.test', pixelId: () => pixel, fetchImpl, log: (...a) => logs.push(a), now: () => new Date('2026-12-13T12:00:00Z') });
  assert.equal((await capi.pageEvent(req('sc_consent=a1m1'), { name: 'ViewContent', eventId: 'ver-1' })).sent, false, 'sem pixel');
  pixel = '1687124762795546';
  assert.equal((await capi.pageEvent(req(''), { name: 'ViewContent', eventId: 'ver-1' })).sent, false, 'sem consentimento');
  assert.equal(calls.length, 0);
  assert.equal((await capi.pageEvent(req('sc_consent=a1m1'), { name: 'ViewContent', eventId: 'ver-1', custom: { currency: 'BRL' } })).sent, true);
  assert.deepEqual(calls[0].body.data[0], { event_name: 'ViewContent', event_time: 1797163200, event_id: 'ver-1', action_source: 'website',
    event_source_url: 'https://loja.test/produto/x', user_data: { client_ip_address: '203.0.113.9', client_user_agent: 'Mozilla/5.0 Teste' }, custom_data: { currency: 'BRL' } });
  assert.equal(calls[0].body.test_event_code, 'TEST1');
  status = 400;
  assert.deepEqual(await capi.pageEvent(req('sc_consent=a1m1'), { name: 'ViewContent', eventId: 'ver-2' }), { sent: false, reason: 'http-400' });
  assert.deepEqual(logs, [['meta.conversoes.erro', 400, 190, '463']]);
  assert.equal(JSON.stringify(logs).includes('S'.repeat(40)), false);
});
