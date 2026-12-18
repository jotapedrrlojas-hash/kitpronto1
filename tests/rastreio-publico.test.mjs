import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';
import { createPublicTracking, trackingSteps } from '../server/rastreio-publico.mjs';

async function setup() {
  const db = new PGlite();
  await db.exec("create role anon; create role authenticated; create schema auth; create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;");
  const dir = new URL('../db/migrations/', import.meta.url);
  for (const nome of (await readdir(dir)).filter((s) => s.endsWith('.sql')).sort()) await db.exec(await readFile(new URL(nome, dir), 'utf8'));
  const { rows: [o] } = await db.query("INSERT INTO sports.orders (status, subtotal_cents, shipping_cents) VALUES ('confirmed', 14900, 0) RETURNING id, order_number::text AS numero");
  await db.query(`INSERT INTO sports.order_private_details (order_id, buyer_name, buyer_email, buyer_phone, postal_code, street, street_number, neighborhood, city, state)
    VALUES ($1, 'Cliente Teste', 'cliente@example.test', '11900000000', '01001000', 'Rua A', '1', 'Centro', 'São Paulo', 'SP')`, [o.id]);
  await db.query("INSERT INTO sports.order_history (order_id, status, created_at) VALUES ($1, 'awaiting_payment', '2026-12-06T12:00:00Z'), ($1, 'confirmed', '2026-12-06T12:05:00Z')", [o.id]);
  const admin = randomUUID();
  await db.query("INSERT INTO sports.admins (subject_id, role) VALUES ($1, 'store_admin')", [admin]);
  const envio = async (acao, dados, who = admin) => {
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [who]);
    await db.exec('set role authenticated');
    try { return (await db.query('select public.sc_envio($1, $2::jsonb) as r', [acao, JSON.stringify(dados)])).rows[0].r; }
    finally { await db.exec('reset role'); }
  };
  const app = express().use(createPublicTracking({ db, render: (res, o, status = 200) => res.status(status).type('html').send(o.body) }));
  const server = app.listen(0);
  const post = async (form) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/rastrear-pedido`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form) });
    return { status: res.status, html: await res.text() };
  };
  return { db, o, envio, post, close: async () => { server.close(); await db.close(); } };
}

test('tracking shows only steps the store registered, never invented ones', async (t) => {
  const s = await setup();
  t.after(s.close);
  const wrong = await s.post({ pedido: s.o.numero, email: 'outra@example.test' });
  assert.equal(wrong.status, 404);
  assert.match(wrong.html, /Não encontramos um pedido com esse número e e-mail/);
  assert.equal((await s.post({ pedido: 'abc', email: 'x' })).status, 422);

  const paid = await s.post({ pedido: s.o.numero, email: 'CLIENTE@example.test ' });
  assert.equal(paid.status, 200);
  assert.match(paid.html, /<h2 class="tracking-status">Pagamento confirmado<\/h2>/);
  assert.doesNotMatch(paid.html, /Saiu para entrega/, 'no carrier step without carrier data');
  assert.doesNotMatch(paid.html, /Cliente Teste|Rua A|11900000000/, 'no personal data on the page');
  assert.match(paid.html, /O código de rastreio aparece aqui assim que o pedido for enviado/);

  // Painel: envio real → cliente vê transportadora e código; outro perfil não pode.
  const outsider = randomUUID();
  await s.db.query("INSERT INTO sports.admins (subject_id, role) VALUES ($1, 'marketing')", [outsider]);
  await assert.rejects(s.envio('enviar', { numero: s.o.numero, transportadora: 'Correios', codigo: 'AB123456789BR' }, outsider), { code: '42501' });
  await assert.rejects(s.envio('entregue', { numero: s.o.numero }), /Registre o envio antes/);
  await assert.rejects(s.envio('enviar', { numero: s.o.numero, transportadora: 'Correios', codigo: 'x' }), /Código de rastreio inválido/);
  await s.envio('enviar', { numero: s.o.numero, transportadora: 'Correios', codigo: 'ab123456789br' });
  const shipped = await s.post({ pedido: s.o.numero, email: 'cliente@example.test' });
  assert.match(shipped.html, /<h2 class="tracking-status">Enviado<\/h2>/);
  assert.match(shipped.html, /AB123456789BR/);
  assert.match(shipped.html, /rastreamento\.correios\.com\.br/);
  assert.match(shipped.html, /<li class="is-done"><span class="dot" aria-hidden="true"><\/span><div><strong>Em preparação<\/strong><\/div><\/li>/, 'skipped step is done but has no date');

  await s.envio('entregue', { numero: s.o.numero });
  const delivered = await s.post({ pedido: s.o.numero, email: 'cliente@example.test' });
  assert.match(delivered.html, /<h2 class="tracking-status">Entregue<\/h2>/);
  const { rows } = await s.db.query("SELECT action FROM sports.admin_audit WHERE action LIKE 'envio.%' ORDER BY id");
  assert.deepEqual(rows.map((r) => r.action), ['envio.enviar', 'envio.entregue']);
  // Migração 049: a troca de status também fica na auditoria, com antes → depois.
  const { rows: st } = await s.db.query("SELECT antes->>'status' AS de, depois->>'status' AS para FROM sports.admin_audit WHERE action = 'orders.update' ORDER BY id");
  assert.deepEqual(st.map((r) => r.para), ['shipped', 'delivered']);
});

test('carrier events appear only when marked as carrier data', () => {
  const steps = trackingSteps({ createdAt: '2026-12-06T12:00:00Z', history: [{ status: 'confirmed', at: '2026-12-06T12:05:00Z' }], shipment: null,
    events: [{ status: 'out_for_delivery', at: '2026-12-08T09:00:00Z' }] });
  assert.deepEqual(steps.map((s) => [s.label, s.done]), [
    ['Pedido recebido', true], ['Pagamento confirmado', true], ['Em preparação', true], ['Enviado', true],
    ['Em trânsito', true], ['Saiu para entrega', true], ['Entregue', false]]);
  assert.equal(steps.find((s) => s.label === 'Enviado').at, null, 'no invented date');
});
