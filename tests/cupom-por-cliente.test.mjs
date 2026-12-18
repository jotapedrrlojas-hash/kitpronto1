import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

async function setup(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec("create role anon; create role authenticated; create schema auth; create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;");
  const dir = new URL('../db/migrations/', import.meta.url);
  for (const n of (await readdir(dir)).filter((s) => s.endsWith('.sql')).sort()) await db.exec(await readFile(new URL(n, dir), 'utf8'));
  const ids = { gerente: randomUUID(), marketing: randomUUID(), atendimento: randomUUID() };
  await db.query("INSERT INTO sports.admins (subject_id, role) VALUES ($1, 'gerente'), ($2, 'marketing'), ($3, 'atendimento')", [ids.gerente, ids.marketing, ids.atendimento]);
  const cupom = (who) => async (acao, dados = {}) => {
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [ids[who]]);
    await db.exec('set role authenticated');
    try { return (await db.query('select public.sc_cupom($1, $2::jsonb) r', [acao, JSON.stringify(dados)])).rows[0].r; } finally { await db.exec('reset role'); }
  };
  let n = 0;
  /** Pedido com cupom aplicado pelo caminho real (apply_order_coupon) e os dados do comprador. */
  const pedido = async (codigo, email, telefone, status = 'awaiting_payment') => {
    const { rows: [o] } = await db.query("INSERT INTO sports.orders (status, subtotal_cents, shipping_cents) VALUES ('awaiting_payment', 20000, 0) RETURNING id, order_number");
    await db.query('SELECT sports.apply_order_coupon($1, $2, sports.chaves_cliente($3, $4, null))', [o.id, codigo, email, telefone]);
    await db.query(`INSERT INTO sports.order_private_details (order_id, buyer_name, buyer_email, buyer_phone, postal_code, street, street_number, neighborhood, city, state)
      VALUES ($1, $2, $3, coalesce($4, ''), '01001000', 'Rua A', '1', 'Centro', 'São Paulo', 'SP')`, [o.id, 'Cliente ' + (++n), email, telefone]);
    if (status !== 'awaiting_payment') await db.query('UPDATE sports.orders SET status = $2 WHERE id = $1', [o.id, status]);
    return o;
  };
  return { db, cupom, pedido };
}

test('chaves do cliente: e-mail normalizado, celular sem 55, CPF só como hash', async (t) => {
  const { db } = await setup(t);
  const chaves = async (...a) => (await db.query('select sports.chaves_cliente($1, $2, $3) c', a)).rows[0].c;
  assert.deepEqual(await chaves(' Jo.Ao+loja@GMAIL.com ', '+55 (11) 91234-5678', null), ['e:joao@gmail.com', 't:11912345678']);
  assert.deepEqual(await chaves('jo.ao+x@empresa.com.br', '1133334444', 'ab'.repeat(20)), ['e:jo.ao@empresa.com.br', 't:1133334444', 'c:' + 'ab'.repeat(20)]);
  assert.deepEqual(await chaves('sem-arroba', '123', '52998224725'), [], 'CPF aberto não vira chave');
});

test('painel: criar com limite por cliente, mudar o limite, ver quem usou (marketing mascarado) e repetidos', async (t) => {
  const { db, cupom, pedido } = await setup(t);
  await assert.rejects(cupom('gerente')('criar', { codigo: 'TOPO', tipo: 'percent', valor: '10', limite: '2', limite_cliente: '3' }), /não pode passar do limite total/);
  await cupom('gerente')('criar', { codigo: 'VOLTA', tipo: 'percent', valor: '10' });
  await cupom('gerente')('criar', { codigo: 'PRIMEIRA', tipo: 'percent', valor: '15', limite_cliente: '1' });
  let lista = await cupom('marketing')('listar');
  assert.deepEqual(lista.filter((c) => ['PRIMEIRA', 'VOLTA'].includes(c.codigo)).map((c) => [c.codigo, c.limite_cliente]), [['PRIMEIRA', 1], ['VOLTA', null]]);
  await assert.rejects(cupom('atendimento')('listar'), /permission|privilege/i);

  // Antes de limitar, o mesmo cliente usou duas vezes: a tela mostra a repetição.
  await pedido('VOLTA', 'ana@example.test', '11911112222', 'confirmed');
  await pedido('VOLTA', 'ANA@example.test', '21900000000', 'confirmed');
  await pedido('VOLTA', 'bia@example.test', '11933334444');
  const usos = await cupom('gerente')('usos', { codigo: 'VOLTA' });
  assert.deepEqual(usos.map((u) => [u.email, u.outros_usos]).sort(), [['ANA@example.test', 1], ['ana@example.test', 1], ['bia@example.test', 0]]);
  const mascarado = await cupom('marketing')('usos', { codigo: 'VOLTA' });
  assert.ok(mascarado.every((u) => u.email.includes('•••@')), 'marketing vê o e-mail mascarado');

  await cupom('marketing')('limite_cliente', { codigo: 'VOLTA', limite_cliente: '2' });
  lista = await cupom('gerente')('listar');
  assert.equal(lista.find((c) => c.codigo === 'VOLTA').limite_cliente, 2);
  await assert.rejects(pedido('VOLTA', 'ana@example.test', '11999999999'), /ja_usado/, 'Ana já chegou a 2');
  await pedido('VOLTA', 'bia@example.test', null);
  await cupom('gerente')('limite_cliente', { codigo: 'VOLTA', limite_cliente: '' });
  await pedido('VOLTA', 'ana@example.test', null);
  await assert.rejects(cupom('gerente')('limite_cliente', { codigo: 'VOLTA', limite_cliente: '0' }), /a partir de 1/);
  const { rows: auditoria } = await db.query("select action from sports.admin_audit where action like 'cupom.%' order by created_at");
  assert.ok(auditoria.filter((a) => a.action === 'cupom.limite_cliente').length >= 2);

  // Sem dados do comprador (servidor antigo, 2 argumentos), o limite por cliente não bloqueia.
  const { rows: [o] } = await db.query("INSERT INTO sports.orders (status, subtotal_cents, shipping_cents) VALUES ('awaiting_payment', 20000, 0) RETURNING id");
  await db.query("SELECT sports.apply_order_coupon($1, 'PRIMEIRA')", [o.id]);
});

test('migração 056 é reversível e pode rodar de novo', async (t) => {
  const { db, pedido } = await setup(t);
  await db.exec("INSERT INTO sports.coupons (code, kind, value, max_uses_per_customer) VALUES ('UMA', 'percent', 10, 1)");
  await pedido('UMA', 'ana@example.test', null, 'confirmed');
  await db.exec(await readFile(new URL('../db/migrations/056_cupom_por_cliente.sql', import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL('../db/reverter/056_cupom_por_cliente_down.sql', import.meta.url), 'utf8'));
  const { rows: [r] } = await db.query(`select to_regprocedure('sports.apply_order_coupon(uuid,text,text[])') is null a, to_regprocedure('sports.chaves_cliente(text,text,text)') is null b,
    not exists (select 1 from information_schema.columns where table_schema = 'sports' and table_name = 'coupons' and column_name = 'max_uses_per_customer') c,
    (select count(*) from sports.coupon_redemptions)::int usos, prosrc not like '%limite_cliente%' d from pg_proc where proname = 'sc_cupom'`);
  assert.deepEqual(r, { a: true, b: true, c: true, usos: 1, d: true });
  await db.exec(await readFile(new URL('../db/migrations/056_cupom_por_cliente.sql', import.meta.url), 'utf8'));
  const { rows: [k] } = await db.query('select buyer_keys from sports.coupon_redemptions');
  assert.deepEqual(k.buyer_keys, ['e:ana@example.test'], 'rodar de novo recria as chaves pelos dados do pedido');
});
