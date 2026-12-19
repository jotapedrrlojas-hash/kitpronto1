import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';
import { createRastrocodeClient, mapRastrocodeOrder, validDocument, brasiliaIso, RastrocodeValidationError, trackingFromResponse } from '../server/rastrocode.mjs';
import { createRastrocodePainel } from '../server/rastrocode-painel.mjs';
import { cpfKey, encryptCpf } from '../server/cpf-cripto.mjs';

const db = new PGlite();
const key = 'rc-test-' + 'k'.repeat(24);
const admin = randomUUID(), marketing = randomUUID();
const CPF = '529.982.247-25'; // CPF de teste com dígitos válidos
const chave = cpfKey({ CPF_ENCRYPTION_KEY: 'k'.repeat(40) });
let server, base, calls = [], replies = [];

const fakeFetch = async (url, options) => {
  calls.push({ url, options });
  const r = replies.shift() ?? { status: 201, body: { id: 'rc-1' } };
  if (r instanceof Error) throw r;
  return { ok: r.status < 300, status: r.status, json: async () => r.body ?? {} };
};

before(async () => {
  await db.exec("create role anon; create role authenticated;");
  for (const f of ['001_base.sql', '012_shipping_dispatch.sql']) await db.exec(await readFile(new URL('../db/migrations/' + f, import.meta.url), 'utf8'));
  // Coluna de brinde da migração 020 (lida pelo envio à RastroCode).
  await db.exec('ALTER TABLE sports.order_items ADD COLUMN IF NOT EXISTS is_gift boolean NOT NULL DEFAULT false');
  await db.exec("alter type sports.admin_role add value if not exists 'marketing'");
  await db.query("INSERT INTO sports.admins (subject_id, role) VALUES ($1, 'superadmin'), ($2, 'marketing')", [admin, marketing]);
  const cat = (await db.query("INSERT INTO sports.categories (slug, name) VALUES ('campo', 'Campo') RETURNING id")).rows[0].id;
  const brand = (await db.query("INSERT INTO sports.brands (slug, name) VALUES ('marca', 'Marca') RETURNING id")).rows[0].id;
  const prod = (await db.query("INSERT INTO sports.products (category_id, brand_id, slug, name) VALUES ($1, $2, 'f50', 'Chuteira F50') RETURNING id", [cat, brand])).rows[0].id;
  const v = (await db.query("INSERT INTO sports.variants (product_id, sku, size_label, color_label, price_cents) VALUES ($1, 'F50-40', '40', 'Azul', 14990) RETURNING id", [prod])).rows[0].id;
  for (const [status, paid] of [['confirmed', true], ['awaiting_payment', false]]) {
    const o = (await db.query('INSERT INTO sports.orders (status, subtotal_cents, shipping_cents) VALUES ($1, 29980, 3000) RETURNING id', [status])).rows[0].id;
    await db.query(`INSERT INTO sports.order_private_details (order_id, buyer_name, buyer_email, buyer_phone, postal_code, street, street_number, neighborhood, city, state)
      VALUES ($1, 'Cliente Teste', 'cliente@example.test', '5511900000000', '01001000', 'Rua Exemplo', '123', 'Centro', 'São Paulo', 'SP')`, [o]);
    await db.query("INSERT INTO sports.order_items (order_id, variant_id, sku_snapshot, product_snapshot, size_snapshot, color_snapshot, quantity, unit_price_cents) VALUES ($1, $2, 'F50-40', 'Chuteira F50', '40', 'Azul', 2, 14990)", [o, v]);
    if (paid) await db.query(`INSERT INTO sports.payments (order_id, provider, provider_charge_id, idempotency_key, amount_cents, status, expires_at, paid_at)
      VALUES ($1, 'teste', 'c1', gen_random_uuid(), 32980, 'paid', now() + interval '1 day', '2026-11-16T13:30:00Z')`, [o]);
  }
  const app = express();
  app.use(createRastrocodePainel({ db, allowedOrigins: ['https://painel.example.test'], cpfKey: chave,
    client: createRastrocodeClient({ apiKey: key, fetchImpl: fakeFetch }),
    verifyToken: async (t) => ({ 'tok-admin': admin, 'tok-mkt': marketing })[t] ?? null }));
  await new Promise((ok) => { server = app.listen(0, '127.0.0.1', ok); });
  base = `http://127.0.0.1:${server.address().port}/api/painel/rastrocode`;
});
after(async () => { server?.close(); await db.close(); });

const call = (path, { token = 'tok-admin', body, origin } = {}) => fetch(base + path, {
  method: body ? 'POST' : 'GET',
  headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...(origin ? { Origin: origin } : {}) },
  body: body ? JSON.stringify(body) : undefined,
});
const numeroPago = async () => (await db.query("SELECT o.order_number::text n FROM sports.orders o JOIN sports.payments p ON p.order_id = o.id AND p.status = 'paid'")).rows[0].n;
const numeroNaoPago = async () => (await db.query("SELECT order_number::text n FROM sports.orders WHERE status = 'awaiting_payment'")).rows[0].n;

test('mapper follows the documented contract: digits only, UF, total = Σ price × quantity, -03:00', () => {
  const body = mapRastrocodeOrder({ order_number: '1001', paid_at: '2026-11-16T13:30:00Z', buyer_name: ' Ana  Souza ', buyer_email: 'ANA@EXAMPLE.TEST', buyer_phone: '+55 (11) 99999-9999',
    postal_code: '01001-000', street: 'Rua A', street_number: '10', complement: null, neighborhood: 'Centro', city: 'São Paulo', state: 'sp',
    items: [{ name: 'Chuteira', size: '40', color: 'Azul', quantity: 3, unit_price_cents: 3333 }] }, { document: CPF });
  assert.deepEqual(body, {
    transaction_id: 'SC-1001', paid_at: '2026-11-16T10:30:00-03:00',
    customer: { name: 'Ana Souza', email: 'ana@example.test', phone: '11999999999', document: '52998224725' },
    address: { street: 'Rua A', number: '10', complement: '', neighborhood: 'Centro', city: 'São Paulo', state: 'SP', zipcode: '01001000' },
    products: [{ name: 'Chuteira — Tam. 40 · Azul', quantity: 3, price: 33.33 }], total: 99.99,
  });
  assert.equal(brasiliaIso('x'), null);
  assert.ok(validDocument('11.222.333/0001-81'), 'CNPJ válido');
  assert.ok(!validDocument('111.111.111-11'));
  // Brinde (R$ 0) fica fora da lista e não bloqueia o envio; pedido só com brinde continua sem produtos.
  const comBrinde = mapRastrocodeOrder({ order_number: '1002', paid_at: '2026-11-16T13:30:00Z', buyer_name: 'Ana', buyer_email: 'a@b.co', buyer_phone: '11999999999',
    postal_code: '01001000', street: 'Rua A', street_number: '10', neighborhood: 'Centro', city: 'São Paulo', state: 'SP',
    items: [{ name: 'Chuteira', quantity: 1, unit_price_cents: 17999 }, { name: 'Meião', quantity: 1, unit_price_cents: 0, is_gift: true }] }, { document: CPF });
  assert.deepEqual(comBrinde.products, [{ name: 'Chuteira', quantity: 1, price: 179.99 }]);
  assert.equal(comBrinde.total, 179.99);
  assert.throws(() => mapRastrocodeOrder({ ...comBrinde, items: [{ name: 'Meião', quantity: 1, unit_price_cents: 0, is_gift: true }] }, { document: CPF }),
    (e) => e.problemas.includes('Pedido sem produtos.'));
  assert.throws(() => mapRastrocodeOrder({ items: [] }, { document: '123' }), (e) => e instanceof RastrocodeValidationError && e.problemas.length >= 5);
});

test('requires a valid session with an allowed role and an allowed origin', async () => {
  assert.equal((await call('/estado', { token: '' })).status, 401);
  assert.equal((await call('/estado', { token: 'tok-mkt' })).status, 403);
  assert.equal((await call('/estado', { origin: 'https://evil.example' })).status, 403);
  const ok = await call('/estado', { origin: 'https://painel.example.test' });
  assert.equal(ok.headers.get('access-control-allow-origin'), 'https://painel.example.test');
  const estado = await ok.json();
  assert.equal(estado.configurado, true);
  assert.equal(estado.migracao, true);
  assert.ok(!JSON.stringify(estado).includes(key), 'a chave nunca sai do servidor');
  const pre = await fetch(base + '/estado', { method: 'OPTIONS', headers: { Origin: 'https://painel.example.test' } });
  assert.equal(pre.status, 204);
});

test('lists only paid orders and sends the documented JSON with X-API-Key; never twice', async () => {
  const lista = await (await call('/pedidos')).json();
  assert.equal(lista.length, 1);
  assert.equal(lista[0].envio, 'nao_enviado');
  const n = await numeroPago();
  assert.equal((await call(`/pedidos/${await numeroNaoPago()}/enviar`, { body: { documento: CPF } })).status, 409, 'pedido não pago não vai');

  const invalido = await call(`/pedidos/${n}/enviar`, { body: { documento: '123' } });
  assert.equal(invalido.status, 422);
  assert.match((await invalido.json()).problemas[0], /CPF/);
  assert.equal(calls.length, 0, 'dados inválidos não chegam à RastroCode');

  calls = []; replies = [{ status: 201, body: { id: 'rc-1', tracking_code: 'AB123' } }];
  const r = await (await call(`/pedidos/${n}/enviar`, { body: { documento: CPF } })).json();
  assert.equal(r.envio, 'accepted');
  assert.equal(r.rastreio, 'AB123', 'código gravado no pedido na hora');
  const { rows: [env] } = await db.query(`SELECT s.tracking_code, s.carrier, o.status::text FROM sports.shipments s JOIN sports.orders o ON o.id = s.order_id WHERE o.order_number::text = $1`, [n]);
  // Sem a migração 053 (este teste só carrega 001 e 012) vale o comportamento antigo; com ela, ver tests/filas-pedidos.test.mjs.
  assert.deepEqual(env, { tracking_code: 'AB123', carrier: 'RastroCode', status: 'shipped' });
  assert.equal((await db.query("SELECT count(*)::int c FROM sports.order_history WHERE status = 'shipped'")).rows[0].c, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://app.rastrocode.site/api/v1/orders');
  assert.equal(calls[0].options.headers['X-API-Key'], key);
  assert.equal(calls[0].options.headers.Authorization, undefined);
  const sent = JSON.parse(calls[0].options.body);
  assert.equal(sent.transaction_id, 'SC-' + n);
  assert.equal(sent.total, 299.8, 'soma dos produtos, sem frete');
  assert.equal(sent.customer.document, '52998224725');
  assert.equal(sent.customer.phone, '11900000000');
  assert.equal(sent.paid_at, '2026-11-16T10:30:00-03:00');

  const de_novo = await call(`/pedidos/${n}/enviar`, { body: { documento: CPF } });
  assert.equal(de_novo.status, 409);
  assert.equal(calls.length, 1, 'pedido aceito não é reenviado');
  const [linha] = await (await call('/pedidos?envio=accepted')).json();
  assert.equal(linha.resposta.tracking_code, 'AB123');
  const audit = await db.query("SELECT action FROM sports.admin_audit WHERE entity_id = $1", [n]);
  assert.deepEqual(audit.rows.map((a) => a.action), ['rastrocode_accepted', 'rastrocode_codigo']);
  assert.ok(!JSON.stringify((await db.query('SELECT * FROM sports.shipping_dispatches')).rows).includes('52998224725'), 'CPF não é gravado');
});

test('rejected and uncertain sends need an explicit release before resending', async () => {
  const n = await numeroPago();
  await db.query("UPDATE sports.shipping_dispatches SET state = 'needs_review'");
  assert.equal((await call(`/pedidos/${n}/enviar`, { body: { documento: CPF } })).status, 409);
  assert.equal((await call(`/pedidos/${n}/liberar`, { body: {} })).status, 400, 'exige conferência');
  assert.equal((await call(`/pedidos/${n}/liberar`, { body: { conferido: true } })).status, 200);
  calls = []; replies = [{ status: 422, body: { message: 'transaction_id já existe' } }];
  assert.equal((await (await call(`/pedidos/${n}/enviar`, { body: { documento: CPF } })).json()).envio, 'rejected');
  assert.equal((await call(`/pedidos/${n}/liberar`, { body: {} })).status, 200, 'recusado libera sem checkbox');
  assert.equal((await call(`/pedidos/${n}/liberar`, { body: {} })).status, 409, 'só libera recusado/incerto');
});

test('uses the encrypted CPF already stored in the order when the field is left empty', async () => {
  const n = await numeroPago();
  await db.query("UPDATE sports.shipping_dispatches SET state = 'pending', next_attempt_at = now()");
  await db.query('UPDATE sports.order_private_details d SET cpf_ciphertext = $1 FROM sports.orders o WHERE o.id = d.order_id AND o.order_number::text = $2', [encryptCpf('52998224725', chave), n]);
  const [linha] = await (await call('/pedidos?busca=' + n)).json();
  assert.equal(linha.tem_cpf, true);
  calls = []; replies = [{ status: 201, body: { ok: true } }];
  const r = await (await call(`/pedidos/${n}/enviar`, { body: { documento: '' } })).json();
  assert.equal(r.envio, 'accepted');
  assert.equal(JSON.parse(calls[0].options.body).customer.document, '52998224725');
});

test('reads the tracking code from the real RastroCode response and registers it for already accepted orders', async () => {
  const real = { success: true, data: { status: 'paid', tracking_code: 'VLTEHAD78PABR', transaction_id: 'SC-17', awaiting_credit: false } };
  assert.equal(trackingFromResponse(real), 'VLTEHAD78PABR');
  assert.equal(trackingFromResponse({ data: { ...real.data, awaiting_credit: true } }), null, 'sem crédito, sem código');
  assert.equal(trackingFromResponse({ data: { tracking_code: '<x>' } }), null);
  const n = await numeroPago();
  await db.query("UPDATE sports.shipping_dispatches SET state = 'accepted', accepted_at = now(), provider_response = $1", [JSON.stringify(real)]);
  const outro = await call(`/pedidos/${n}/registrar-codigo`, { body: {} });
  assert.equal(outro.status, 409, 'não sobrescreve um código diferente já registrado');
  await db.query('DELETE FROM sports.shipments');
  const ok = await (await call(`/pedidos/${n}/registrar-codigo`, { body: {} })).json();
  assert.equal(ok.rastreio, 'VLTEHAD78PABR');
  const [linha] = await (await call('/pedidos?busca=' + n)).json();
  assert.equal(linha.rastreio, 'VLTEHAD78PABR');
});
