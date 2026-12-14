import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { randomUUID } from 'node:crypto';
import { gatewayForma } from '../admin-web/forma-pagamento.mjs';

// Migração 044: forma de pagamento (Pix/cartão) por cobrança, e o painel mostrando "Mercado Pago / Pix" x "Mercado Pago / Cartão".
test('044: forma deduzida nas cobranças antigas e exibida no painel (lista de pagamentos e últimos pagos)', async (t) => {
  const db = new PGlite(); t.after(() => db.close());
  await db.exec("create role anon; create role authenticated; create schema auth; create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;");
  const dir = new URL('../db/migrations/', import.meta.url);
  const nomes = (await readdir(dir)).filter((s) => s.endsWith('.sql')).sort();
  for (const nome of nomes.filter((n) => n < '044')) await db.exec(await readFile(new URL(nome, dir), 'utf8'));
  // Cobranças criadas antes da 044 (sem coluna method).
  await db.exec(`
    insert into sports.categories(slug,name) values ('campo','Campo');
    insert into sports.orders(status, subtotal_cents, shipping_cents) select 'confirmed', 10000, 0 from generate_series(1,5);`);
  const ids = (await db.query('select id from sports.orders order by order_number')).rows.map((r) => r.id);
  const pay = (i, provider, charge, pix) => db.query(
    "insert into sports.payments(order_id, provider, provider_charge_id, idempotency_key, amount_cents, status, expires_at, pix_code, paid_at) values ($1,$2,$3,gen_random_uuid(),10000,'paid',now(),$4,now())",
    [ids[i], provider, charge, pix]);
  await pay(0, 'mercadopago', 'ORDPIX1', '000201pix');
  await pay(1, 'mercadopago', 'ORDCARD1', null);
  await pay(2, 'stripe', 'cs_test_1', null);
  await pay(3, 'manual', 'manual-dinheiro-4', null);
  await pay(4, 'paradise', 'PAR1', '000201par');
  const sql044 = await readFile(new URL(nomes.find((n) => n.startsWith('044')), dir), 'utf8');
  await db.exec(sql044);
  await db.exec(sql044); // pode repetir
  const metodos = (await db.query('select p.provider, p.method from sports.payments p join sports.orders o on o.id = p.order_id order by o.order_number')).rows;
  assert.deepEqual(metodos.map((r) => r.method), ['pix', 'cartao', 'cartao', 'dinheiro', 'pix']);
  await assert.rejects(db.query("update sports.payments set method = 'boleto'"), /payments_method_check/);

  const admin = randomUUID();
  await db.query("insert into sports.admins(subject_id, role) values ($1, 'financeiro')", [admin]);
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [admin]);
  await db.exec('set role authenticated');
  const lista = (await db.query("select public.sc_painel('financeiro', '{}'::jsonb) r")).rows[0].r;
  const porPedido = Object.fromEntries(lista.map((r) => [r.pedido, gatewayForma(r.provedor, r.metodo)]));
  assert.deepEqual(porPedido, { 1: 'Mercado Pago / Pix', 2: 'Mercado Pago / Cartão', 3: 'Stripe / Cartão', 4: 'Venda manual / Dinheiro', 5: 'Paradise / Pix' });
  const pend = (await db.query('select public.sc_pendencias() r')).rows[0].r;
  assert.ok(pend.ultimos_pagos.every((r) => typeof r.metodo === 'string'));
  assert.equal(pend.pix_7d.gerados, 2, 'conversão do Pix conta só Pix de gateway');
  await db.exec('reset role');
});

test('gatewayForma: sem a forma (migração não aplicada) mostra só o gateway', () => {
  assert.equal(gatewayForma('mercadopago', undefined), 'Mercado Pago');
  assert.equal(gatewayForma('mercadopago', 'cartao'), 'Mercado Pago / Cartão');
  assert.equal(gatewayForma('vizzionpay', 'pix'), 'VizzionPay / Pix');
});
