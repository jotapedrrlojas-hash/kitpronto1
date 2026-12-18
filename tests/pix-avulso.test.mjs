import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';
import { createMercadoPagoCardClient } from '../server/mercadopago-card.mjs';
import { createPixAvulsoPainel, aplicarPixAvulso, parseValor, validarCobranca } from '../server/pix-avulso-painel.mjs';

const db = new PGlite();
const admin = randomUUID(), estoque = randomUUID();
let server, base, created = [], fail = null;
const orders = new Map();

// Mercado Pago falso no formato da Checkout API via Orders (Pix nasce action_required/waiting_transfer).
const fakeFetch = async (url, options) => {
  const u = new URL(url);
  const res = (status, json) => ({ ok: status < 300, status, json: async () => json });
  if (u.pathname === '/v1/orders' && options.method === 'POST') {
    if (fail) { const f = fail; fail = null; return res(f, { errors: [{ code: 'invalid_payer', details: ['payer.email: invalid'] }] }); }
    const body = JSON.parse(options.body);
    created.push(body);
    const id = 'ORDTST' + String(created.length).padStart(10, '0');
    const o = { id, user_id: '777', status: 'action_required', status_detail: 'waiting_transfer', currency: 'BRL', total_amount: body.total_amount,
      external_reference: body.external_reference, last_updated_date: '2026-12-12T12:00:00.000Z',
      transactions: { payments: [{ id: 'PAY1', amount: body.total_amount, status: 'action_required', status_detail: 'waiting_transfer', date_of_expiration: '2026-12-13T12:00:00.000+00:00',
        payment_method: { id: 'pix', type: 'bank_transfer', qr_code: '00020126580014br.gov.bcb.pix0136' + id + '6304ABCD' } }] } };
    orders.set(id, o);
    return res(201, o);
  }
  const m = /^\/v1\/orders\/(ORD\w+)$/.exec(u.pathname);
  if (m && orders.has(m[1])) return res(200, orders.get(m[1]));
  return res(404, {});
};
const pagar = (id) => { const o = orders.get(id); o.status = 'processed'; o.status_detail = 'accredited'; o.transactions.payments[0].status = 'processed'; };
const client = createMercadoPagoCardClient({ accessToken: 'TEST-1', publicKey: 'TEST-pk', collectorId: '777', fetchImpl: fakeFetch });

before(async () => {
  await db.exec('create role anon; create role authenticated;');
  for (const f of ['001_base.sql', '038_pix_avulso.sql']) await db.exec(await readFile(new URL('../db/migrations/' + f, import.meta.url), 'utf8'));
  await db.query("INSERT INTO sports.admins (subject_id, role) VALUES ($1, 'superadmin'), ($2, 'estoque')", [admin, estoque]).catch(async () =>
    db.query("INSERT INTO sports.admins (subject_id, role) VALUES ($1, 'superadmin')", [admin]));
  const app = express();
  app.use(createPixAvulsoPainel({ db, client, allowedOrigins: ['https://painel.example.test'],
    verifyToken: async (t) => ({ 'tok-admin': admin, 'tok-estoque': estoque })[t] ?? null }));
  await new Promise((ok) => { server = app.listen(0, '127.0.0.1', ok); });
  base = `http://127.0.0.1:${server.address().port}/api/painel/pix-avulso`;
});
after(async () => { server?.close(); await db.close(); });

const call = async (path, { token = 'tok-admin', body } = {}) => {
  const r = await fetch(base + path, { method: body ? 'POST' : 'GET',
    headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json() };
};
const form = { valor: '1.234,56', descricao: 'Chuteira nº 41 + frete', nome: 'Ana Souza', email: 'ana@example.test', cpf: '529.982.247-25', validade: '24h' };

test('value parsing and validation', () => {
  assert.equal(parseValor('149,90'), 14990);
  assert.equal(parseValor('1.234,56'), 123456);
  assert.equal(parseValor('R$ 10'), 1000);
  assert.equal(parseValor('149.9'), 14990);
  assert.equal(parseValor(14990), 14990);
  assert.equal(parseValor('abc'), null);
  assert.equal(parseValor('1,234.56'), null);
  assert.deepEqual(validarCobranca(form).dados, { cents: 123456, descricao: 'Chuteira nº 41 + frete', nome: 'Ana Souza', email: 'ana@example.test', cpf: '52998224725', minutos: 1440 });
  assert.equal(validarCobranca({ ...form, valor: '0,50' }).erros.length, 1);
  assert.equal(validarCobranca({ ...form, email: 'x' }).erros.length, 1);
  assert.equal(validarCobranca({ ...form, cpf: '111.111.111-11' }).erros.length, 1);
  assert.equal(validarCobranca({ ...form, validade: '99d' }).erros.length, 1);
});

test('session and profile are required', async () => {
  assert.equal((await call('/estado', { token: null })).status, 401);
  const est = await call('/estado', { token: 'tok-estoque' });
  assert.ok([401, 403].includes(est.status));
  assert.deepEqual((await call('/estado')).json, { configurado: true, migracao: true, manual: false });
});

test('creates a Pix with the chosen value, shows QR, and only "paid" after re-reading Mercado Pago', async () => {
  const r = await call('/cobrancas', { body: form });
  assert.equal(r.status, 201);
  assert.equal(r.json.valor, 123456);
  assert.equal(r.json.situacao, 'pending');
  assert.match(r.json.copiaECola, /^000201/);
  assert.ok(r.json.qr.startsWith('data:image/png;base64,'));
  const body = created.at(-1);
  assert.equal(body.total_amount, '1234.56');
  assert.equal(body.external_reference, 'avulso-' + r.json.id);
  assert.deepEqual(body.transactions.payments[0].payment_method, { id: 'pix', type: 'bank_transfer' });
  assert.equal(body.transactions.payments[0].expiration_time, 'P1D');
  assert.deepEqual(body.payer, { email: 'ana@example.test', first_name: 'Ana', last_name: 'Souza', identification: { type: 'CPF', number: '52998224725' } });
  assert.equal((await db.query("SELECT count(*)::int n FROM sports.admin_audit WHERE action = 'pix_avulso.gerar'")).rows[0].n, 1);

  // Ainda não pago.
  assert.equal((await call(`/cobrancas/${r.json.id}/atualizar`, { body: {} })).json.situacao, 'pending');
  pagar(r.json.mercadopago);
  const pago = await call(`/cobrancas/${r.json.id}/atualizar`, { body: {} });
  assert.equal(pago.json.situacao, 'paid');
  assert.ok(pago.json.pago);
  const lista = await call('/cobrancas');
  assert.equal(lista.json[0].situacao, 'paid');
  assert.equal(lista.json[0].copiaECola, undefined, 'list does not carry the Pix code');
});

test('webhook path: wrong amount or reference is ignored; paid never goes back to pending', async () => {
  const r = (await call('/cobrancas', { body: { ...form, valor: '50,00' } })).json;
  const snap = await client.findPayment(r.mercadopago);
  assert.deepEqual(await aplicarPixAvulso(db, { ...snap, amountCents: 4999 }), { ok: false, motivo: 'divergente' });
  assert.equal((await aplicarPixAvulso(db, { ...snap, orderId: 'outro' })).ok, false);
  pagar(r.mercadopago);
  assert.deepEqual(await aplicarPixAvulso(db, await client.findPayment(r.mercadopago)), { ok: true, situacao: 'paid' });
  assert.deepEqual(await aplicarPixAvulso(db, snap), { ok: true, situacao: 'paid' }, 'an old "pending" event does not undo payment');
});

test('Mercado Pago refusal: clear message and the charge is marked as not generated', async () => {
  fail = 400;
  const r = await call('/cobrancas', { body: { ...form, valor: '10,00' } });
  assert.equal(r.status, 502);
  assert.match(r.json.erro, /recusou os dados/);
  assert.equal((await db.query("SELECT status FROM sports.pix_avulso WHERE amount_cents = 1000")).rows[0].status, 'failed');
  assert.equal((await call('/cobrancas', { body: { ...form, valor: '' } })).status, 400);
});
