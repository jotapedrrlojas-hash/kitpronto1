import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

async function setup(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec("create role anon; create role authenticated; create schema auth; create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;");
  const dir = new URL('../db/migrations/', import.meta.url);
  for (const n of (await readdir(dir)).filter((s) => s.endsWith('.sql')).sort()) await db.exec(await readFile(new URL(n, dir), 'utf8'));
  const ids = { gerente: randomUUID(), atendimento: randomUUID(), marketing: randomUUID() };
  await db.query("INSERT INTO sports.admins (subject_id, role) VALUES ($1, 'gerente'), ($2, 'atendimento'), ($3, 'marketing')", [ids.gerente, ids.atendimento, ids.marketing]);
  const rec = (who) => async (acao, dados = {}) => {
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [ids[who]]);
    await db.exec('set role authenticated');
    try { return (await db.query('select public.sc_recuperacao($1, $2::jsonb) r', [acao, JSON.stringify(dados)])).rows[0].r; } finally { await db.exec('reset role'); }
  };
  /** Contato guardado pela loja (mesmo INSERT do servidor), parado há `minutos`. */
  const contato = async (nome, email, telefone, minutos, subtotal = 29900) => {
    const { rows: [d] } = await db.query(
      `INSERT INTO sports.checkout_drafts (scope_hash, buyer_name, buyer_email, buyer_phone, cart, items, subtotal_cents, created_at, updated_at)
       VALUES ($1, $2, $3, $4, 'SC-x*1', '[{"produto":"Chuteira X","tamanho":"40","quantidade":1,"preco":29900}]', $5,
               now() - make_interval(mins => $6), now() - make_interval(mins => $6)) RETURNING id`,
      [createHash('sha256').update(randomUUID()).digest('hex'), nome, email, telefone, subtotal, minutos]);
    return d.id;
  };
  const pedidoPago = async (email, telefone, status = 'confirmed') => {
    const { rows: [o] } = await db.query("INSERT INTO sports.orders (status, subtotal_cents, shipping_cents) VALUES ('awaiting_payment', 29900, 0) RETURNING id, order_number");
    await db.query(`INSERT INTO sports.order_private_details (order_id, buyer_name, buyer_email, buyer_phone, postal_code, street, street_number, neighborhood, city, state)
      VALUES ($1, 'Cliente', $2, $3, '01001000', 'Rua A', '1', 'Centro', 'São Paulo', 'SP')`, [o.id, email, telefone]);
    if (status !== 'awaiting_payment') await db.query('UPDATE sports.orders SET status = $2 WHERE id = $1', [o.id, status]);
    return o;
  };
  return { db, rec, contato, pedidoPago };
}

test('painel: em aberto, criou pedido e comprou depois; só depois de 20 min; perfis', async (t) => {
  const { db, rec, contato, pedidoPago } = await setup(t);
  const aberto = await contato('Ana Silva', 'ana@example.test', '11988887777', 60);
  const comprou = await contato('Bia Souza', 'bia@example.test', '21977776666', 120);
  const pedido = await contato('Caio Lima', '', '31966665555', 90);
  await contato('Davi Preenchendo', 'davi@example.test', '41955554444', 5);
  await contato('Eva Antiga', 'eva@example.test', '51944443333', 60 * 24 * 10);
  // Bia pagou outro pedido com o celular (+55 no cadastro); Caio criou o pedido e não pagou.
  await pedidoPago('outro@example.test', '+55 21 97777-6666');
  const o = await pedidoPago('caio@example.test', '31966665555', 'awaiting_payment');
  await db.query('UPDATE sports.checkout_drafts SET order_id = $2 WHERE id = $1', [pedido, o.id]);

  const d = await rec('atendimento')('listar', { dias: 7 });
  const por = Object.fromEntries(d.lista.map((c) => [c.nome, c]));
  assert.deepEqual(Object.keys(por).sort(), ['Ana Silva', 'Bia Souza', 'Caio Lima'], 'quem ainda preenche e quem passou do período não aparecem');
  assert.equal(por['Ana Silva'].situacao, 'aberto');
  assert.equal(por['Bia Souza'].situacao, 'pago');
  assert.equal(por['Caio Lima'].situacao, 'pedido');
  assert.equal(por['Caio Lima'].pedido, o.order_number);
  assert.deepEqual([d.quantidade, d.recuperados, d.valor, d.valor_recuperado], [3, 1, 59800, 29900]);
  assert.equal(por['Ana Silva'].itens[0].produto, 'Chuteira X');
  assert.equal((await rec('gerente')('listar', { dias: 30 })).quantidade, 4);
  await assert.rejects(rec('marketing')('listar'), /permission|privilege/i, 'marketing não vê contato de cliente');

  await rec('atendimento')('contatado', { id: aberto });
  const depois = (await rec('gerente')('listar')).lista.find((c) => c.id === aberto);
  assert.ok(depois.contatado_em);
  assert.equal((await rec('gerente')('listar')).contatados, 1);
  await rec('gerente')('descartar', { id: comprou });
  await assert.rejects(rec('gerente')('descartar', { id: comprou }), /não encontrado/);
  await assert.rejects(rec('gerente')('contatado', { id: 'x' }), /não encontrado/);
  const { rows: aud } = await db.query("select action from sports.admin_audit where action like 'recuperacao.%' order by created_at");
  assert.deepEqual(aud.map((a) => a.action), ['recuperacao.contatado', 'recuperacao.descartar']);
});

test('retenção de 30 dias e o navegador sem acesso à tabela', async (t) => {
  const { db, rec, contato } = await setup(t);
  await contato('Velho', 'velho@example.test', '11911112222', 60 * 24 * 31);
  await contato('Novo', 'novo@example.test', '11933334444', 60);
  await rec('gerente')('listar');
  assert.deepEqual((await db.query('select buyer_name from sports.checkout_drafts')).rows.map((r) => r.buyer_name), ['Novo']);
  await db.exec('set role authenticated');
  try { await assert.rejects(db.query('select * from sports.checkout_drafts'), /permission/); } finally { await db.exec('reset role'); }
  await db.exec('set role anon');
  try { await assert.rejects(db.query('select public.sc_recuperacao($1)', ['listar']), /permission/); } finally { await db.exec('reset role'); }
});

test('migração 057 é reversível e pode rodar de novo', async (t) => {
  const { db, contato } = await setup(t);
  await contato('Ana', 'ana@example.test', '11988887777', 60);
  await db.exec(await readFile(new URL('../db/migrations/057_carrinho_abandonado.sql', import.meta.url), 'utf8'));
  assert.equal((await db.query('select count(*)::int n from sports.checkout_drafts')).rows[0].n, 1, 'rodar de novo não apaga');
  await db.exec(await readFile(new URL('../db/reverter/057_carrinho_abandonado_down.sql', import.meta.url), 'utf8'));
  assert.equal((await db.query("select to_regclass('sports.checkout_drafts') is null ok")).rows[0].ok, true);
  assert.equal((await db.query("select to_regprocedure('public.sc_recuperacao(text,jsonb)') is null ok")).rows[0].ok, true);
  await db.exec(await readFile(new URL('../db/migrations/057_carrinho_abandonado.sql', import.meta.url), 'utf8'));
});
