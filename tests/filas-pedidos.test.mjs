import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { dispatchRepository } from '../server/rastrocode.mjs';
import { createLojaCheckout } from '../server/loja-checkout.mjs';

async function setup(t) {
  const pg = new PGlite();
  t.after(() => pg.close());
  await pg.exec("create role anon; create role authenticated; create schema auth; create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;");
  const dir = new URL('../db/migrations/', import.meta.url);
  for (const n of (await readdir(dir)).filter((s) => s.endsWith('.sql')).sort()) await pg.exec(await readFile(new URL(n, dir), 'utf8'));
  const ids = { dono: randomUUID(), atendimento: randomUUID(), financeiro: randomUUID(), marketing: randomUUID() };
  await pg.query("insert into sports.admins (subject_id, role) values ($1, 'superadmin'), ($2, 'atendimento'), ($3, 'financeiro'), ($4, 'marketing')",
    [ids.dono, ids.atendimento, ids.financeiro, ids.marketing]);
  const rpc = async (who, acao, dados = {}) => {
    await pg.query("select set_config('request.jwt.claim.sub', $1, false)", [who]);
    try { return (await pg.query('select public.sc_pedidos_fila($1, $2) r', [acao, JSON.stringify(dados)])).rows[0].r; }
    finally { await pg.query("select set_config('request.jwt.claim.sub', '', false)"); }
  };
  const pedido = async (status, total = 30000) => {
    const { rows: [o] } = await pg.query('INSERT INTO sports.orders (status, subtotal_cents, shipping_cents) VALUES ($1, $2, 0) RETURNING id, order_number::text AS numero', [status, total]);
    await pg.query(`INSERT INTO sports.order_private_details (order_id, buyer_name, buyer_email, buyer_phone, postal_code, street, street_number, neighborhood, city, state)
      VALUES ($1, 'Ana Lima', 'a@x.test', '11988887777', '01010000', 'Rua', '1', 'Centro', 'São Paulo', 'SP')`, [o.id]);
    return o;
  };
  const cobranca = (o, { status = 'pending', expira = "now() + interval '20 minutes'", provider = 'mercadopago' } = {}) => pg.query(
    `INSERT INTO sports.payments (order_id, provider, provider_charge_id, idempotency_key, amount_cents, status, expires_at, paid_at, method)
     VALUES ($1, $2, $3, $4, 30000, $5::sports.payment_status, ${expira}, CASE WHEN $5::text = 'paid' THEN now() END, 'pix') RETURNING id`,
    [o.id, provider, 'ch-' + randomUUID().slice(0, 8), randomUUID(), status]).then((r) => r.rows[0].id);
  return { pg, ids, rpc, pedido, cobranca };
}

test('orders fall into one work queue each: open Pix, expired Pix, mismatch, to prepare, accepted (not posted) and shipping failure', async (t) => {
  const { pg, ids, rpc, pedido, cobranca } = await setup(t);
  const aberto = await pedido('awaiting_payment'); await cobranca(aberto);
  const expirado = await pedido('awaiting_payment'); await cobranca(expirado, { expira: "now() - interval '1 minute'" });
  const divergente = await pedido('awaiting_payment');
  const pay = await cobranca(divergente, { status: 'expired', expira: "now() - interval '1 hour'" });
  await pg.query("INSERT INTO sports.payment_events (provider, event_id, payment_id, event_type) VALUES ('mercadopago', 'divergente:x', $1, 'review:paid-after-expiry')", [pay]);
  const preparar = await pedido('confirmed');
  const falha = await pedido('confirmed');
  await pg.query("INSERT INTO sports.shipping_dispatches (order_id, state, last_error_code) VALUES ($1, 'rejected', 'HTTP_422')", [falha.id]);
  const aceito = await pedido('confirmed');
  await pedido('delivered');

  const repo = dispatchRepository(pg);
  assert.equal(await repo.registerTracking(aceito.id, { code: 'RC123BR', carrier: 'RastroCode', actorId: ids.dono }), true);
  const { rows: [s] } = await pg.query("SELECT o.status::text, sh.aceito_em IS NOT NULL AS aceito, sh.shipped_at FROM sports.orders o JOIN sports.shipments sh ON sh.order_id = o.id WHERE o.id = $1", [aceito.id]);
  assert.deepEqual(s, { status: 'preparing', aceito: true, shipped_at: null }, 'accepted by RastroCode is not posted');
  assert.equal((await pg.query("SELECT count(*)::int c FROM sports.shipments WHERE shipped_at IS NOT NULL")).rows[0].c, 0, 'customer tracking still hidden');

  assert.deepEqual(await rpc(ids.atendimento, 'contagens'), { pix_aberto: 1, pix_expirado: 1, divergencia: 1, a_preparar: 1, falha_envio: 1, aceito: 1 });
  const fila = async (f) => (await rpc(ids.atendimento, 'listar', { fila: f })).map((r) => r.numero);
  assert.deepEqual(await fila('pix_aberto'), [aberto.numero]);
  assert.deepEqual(await fila('pix_expirado'), [expirado.numero]);
  assert.deepEqual(await fila('divergencia'), [divergente.numero]);
  assert.deepEqual(await fila('a_preparar'), [preparar.numero]);
  assert.deepEqual(await fila('falha_envio'), [falha.numero]);
  assert.deepEqual(await fila('aceito'), [aceito.numero]);
  await assert.rejects(rpc(ids.atendimento, 'listar', { fila: 'x' }), /Fila inválida/);
  await assert.rejects(rpc(ids.marketing, 'contagens'), /permission|privilege/i);

  // Postar: só quem tem código aceito; vira enviado, com data de postagem e histórico.
  await assert.rejects(rpc(ids.atendimento, 'postar', { numero: preparar.numero }), /Registrar envio/);
  assert.deepEqual(await rpc(ids.atendimento, 'postar', { numero: aceito.numero }), { ok: true });
  const { rows: [p] } = await pg.query("SELECT o.status::text, sh.shipped_at IS NOT NULL AS postado FROM sports.orders o JOIN sports.shipments sh ON sh.order_id = o.id WHERE o.id = $1", [aceito.id]);
  assert.deepEqual(p, { status: 'shipped', postado: true });
  assert.equal((await pg.query("SELECT count(*)::int c FROM sports.admin_audit WHERE action = 'envio.postado'")).rows[0].c, 1);
  const d = await rpc(ids.atendimento, 'detalhe', { numero: aceito.numero });
  assert.equal(d.remessa.codigo, 'RC123BR');
  assert.ok(d.remessa.aceito_em && d.remessa.postado_em);
});

test('checking the gateway records the last answer without creating a charge; payments tab joins store and one-off Pix with estimated fee', async (t) => {
  const { pg, ids, rpc, pedido, cobranca } = await setup(t);
  const o = await pedido('awaiting_payment');
  await cobranca(o);
  let consultas = 0;
  const client = { async findByReference(orderId, pay) { consultas++; return { chargeId: pay.provider_charge_id, orderId, status: 'pending', providerStatus: 'action_required', amountCents: 30000 }; } };
  const loja = createLojaCheckout({ db: pg, gateways: { mercadopago: { client, webhookToken: 'x'.repeat(32) } }, origin: 'https://loja.test', render: () => '', log: () => {} });
  const r = await loja.recheckPayment(o.id, { origem: 'painel', actorId: ids.atendimento });
  assert.equal(r.situacao, 'pendente');
  assert.equal(consultas, 1);
  assert.equal((await pg.query('SELECT count(*)::int c FROM sports.payments WHERE order_id = $1', [o.id])).rows[0].c, 1, 'no new charge');
  const d = await rpc(ids.atendimento, 'detalhe', { numero: o.numero });
  assert.equal(d.fila, 'pix_aberto');
  assert.equal(d.consultas.length, 1);
  assert.equal(d.consultas[0].gateway, 'action_required');
  assert.equal(d.consultas[0].origem, 'painel');
  assert.equal((await rpc(ids.atendimento, 'listar', { fila: 'pix_aberto' }))[0].ultima_consulta.situacao, 'pendente');

  await pg.query('UPDATE sports.ads_config SET taxa_pix_bp = 99');
  const pago = await pedido('confirmed'); await cobranca(pago, { status: 'paid' });
  await pg.query("INSERT INTO sports.pix_avulso (amount_cents, description, payer_email, status, paid_at) VALUES (10000, 'Sinal encomenda', 'b@x.test', 'paid', now())");
  await assert.rejects(rpc(ids.atendimento, 'pagamentos'), /permission|privilege/i);
  const tx = await rpc(ids.financeiro, 'pagamentos');
  assert.equal(tx.itens.length, 3);
  assert.equal(tx.totais.bruto, 40000);
  assert.equal(tx.totais.loja, 30000);
  assert.equal(tx.totais.avulso, 10000);
  assert.equal(tx.totais.taxa, Math.floor(30000 * 99 / 10000) + Math.floor(10000 * 99 / 10000));
  assert.equal(tx.totais.divergentes, 0);
  await assert.rejects(rpc(ids.financeiro, 'pagamentos', { inicio: '2026-01-01', fim: '2025-01-01' }), /Período inválido/);
});
