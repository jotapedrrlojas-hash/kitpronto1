// Dashboard rápido (migração 058): mesmos números das chamadas antigas, perfis, reversão, memória curta e plano B.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { criarCache } from '../admin-web/cache-painel.mjs';
import { carregarPeriodo, chavePeriodo, temChamadaUnica } from '../admin-web/dashboard-dados.mjs';

const DIR = new URL('../db/migrations/', import.meta.url);
const dono = '11111111-1111-4111-8111-111111111111', financeiro = '22222222-2222-4222-8222-222222222222', marketing = '33333333-3333-4333-8333-333333333333';

test('sc_dashboard devolve os mesmos números das funções antigas, respeita perfis e é reversível', async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec("create role anon; create role authenticated; create schema auth; create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;");
  for (const n of (await readdir(DIR)).filter((x) => x.endsWith('.sql')).sort()) await db.exec(await readFile(new URL(n, DIR), 'utf8'));
  await db.query("insert into sports.admins (subject_id, role) values ($1, 'superadmin'), ($2, 'financeiro'), ($3, 'marketing')", [dono, financeiro, marketing]);
  // Vendas espalhadas por 40 dias, com horários perto da virada do dia em Brasília; metade com custo cadastrado.
  await db.exec(`
    set session_replication_role = replica;
    insert into sports.products (category_id, slug, name, description) select id, 'teste-a', 'Teste A', 'x' from sports.categories limit 1;
    insert into sports.variants (product_id, sku, size_label, color_label, price_cents, cost_cents, unlimited_stock)
      select id, s, right(s, 1), 'Azul', 30000, c, true from sports.products, (values ('A-1', 9000), ('A-2', null)) v(s, c) where slug = 'teste-a';
    insert into sports.orders (status, subtotal_cents, shipping_cents, created_at)
      select (case when g % 3 = 0 then 'awaiting_payment' else 'delivered' end)::sports.order_status, 20000 + g * 37, 1500, now() - g * interval '7 hours' from generate_series(0, 130) g;
    insert into sports.order_items (order_id, variant_id, sku_snapshot, product_snapshot, size_snapshot, color_snapshot, quantity, unit_price_cents)
      select o.id, v.id, v.sku, 'Teste A', '40', 'Azul', 1, o.subtotal_cents from sports.orders o join sports.variants v on v.sku = case when o.order_number % 2 = 0 then 'A-1' else 'A-2' end;
    insert into sports.payments (order_id, provider, provider_charge_id, idempotency_key, amount_cents, status, expires_at, paid_at, method)
      select id, 'mercadopago', 'c-' || id, gen_random_uuid(), total_cents, 'paid', now(), created_at + interval '10 minutes', case when order_number % 5 = 0 then 'cartao' else 'pix' end
      from sports.orders where status = 'delivered';
    insert into sports.pix_avulso (amount_cents, description, payer_email, status, paid_at)
      select 1000 + g, 'Teste avulso', 'a@example.test', case when g % 4 = 0 then 'refunded' else 'paid' end, now() - g * interval '2 days' from generate_series(0, 20) g;
    insert into sports.leads (email, origem, consentimento_em, status, criado_em)
      select 'l' || g || '@example.test', 'site', now(), case when g % 2 = 0 then 'novo' else 'contatado' end, now() - g * interval '20 hours' from generate_series(0, 50) g;
    insert into sports.ads_gastos_manuais (plataforma, campanha, dia, valor_cents) select 'meta', 'teste', current_date - g, 700 + g from generate_series(0, 30) g;
    update sports.ads_config set taxa_pix_bp = 99, taxa_cartao_bp = 499, imposto_bp = 600, custo_fixo_mes_cents = 90000;
    set session_replication_role = origin;`);
  const como = (quem, sql, p) => db.transaction(async (tx) => {
    await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [quem]);
    await tx.query('set local role authenticated');
    return (await tx.query(`select to_jsonb(${sql}) r`, p)).rows[0].r;
  });
  const { rows: [{ hoje }] } = await db.query("select ((now() at time zone 'America/Sao_Paulo')::date)::text hoje");
  const menos = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') - n * 864e5).toISOString().slice(0, 10);

  for (const [dias, agr] of [[1, 'day'], [7, 'day'], [30, 'week'], [365, 'month']]) {
    const ini = menos(hoje, dias - 1);
    const r = await como(dono, 'public.sc_dashboard($1, $2, $3)', [ini, hoje, agr]);
    for (const [lado, i, f] of [['atual', ini, hoje], ['anterior', menos(ini, dias), menos(ini, 1)]]) {
      const o = JSON.stringify({ inicio: i, fim: f }), x = r[lado], onde = `${lado} ${dias}d`;
      assert.deepEqual(x.resumo, await como(dono, "public.sc_painel('resumo', $1)", [o]), 'resumo ' + onde);
      assert.deepEqual(x.relatorio, await como(dono, 'public.sc_relatorio($1, $2, $3)', [i, f, agr]), 'relatório ' + onde);
      const geral = await como(dono, "public.sc_relatorios('geral', $1)", [o]);
      assert.ok(Object.keys(x.geral).length >= 9);
      for (const [k, v] of Object.entries(x.geral)) assert.equal(v, geral[k], `geral.${k} ${onde}`);
      const leads = await como(dono, "public.sc_leads('resumo', $1)", [o]);
      assert.deepEqual(x.leads, { periodo: leads.periodo, hoje: leads.hoje, novos: leads.novos }, 'leads ' + onde);
      assert.equal(x.pix.recebido, geral.pix_avulso, 'pix ' + onde);
      assert.equal(x.pix.quantidade, geral.pix_avulso_qtd);
      assert.equal(x.pix.serie.reduce((s, p) => s + p.recebido, 0), x.pix.recebido);
    }
    assert.equal(r.atual.pix.anterior, r.anterior.pix.recebido);
    assert.equal(r.pix_ultimos.length, 8);
  }
  const anterior = await como(dono, 'public.sc_dashboard($1, $2)', [menos(hoje, 6), hoje]);
  assert.ok(anterior.atual.resumo.recebido > 0 && anterior.atual.geral.custo_incompleto > 0, 'a comparação usa dados de verdade');

  assert.equal((await como(financeiro, 'public.sc_dashboard($1, $2)', [hoje, hoje])).atual.leads, null, 'financeiro não vê leads');
  await assert.rejects(como(marketing, 'public.sc_dashboard($1, $2)', [hoje, hoje]), { code: '42501' });
  await assert.rejects(como(dono, 'sports.dashboard_resultado($1, $2)', [hoje, hoje]), { code: '42501' });
  await assert.rejects(como(dono, 'public.sc_dashboard($1, $2)', [hoje, menos(hoje, 1)]), /Período/);
  await assert.rejects(db.transaction(async (tx) => { await tx.query('set local role anon'); await tx.query('select public.sc_dashboard(current_date, current_date)'); }), { code: '42501' });

  const ida = await readFile(new URL('058_dashboard_rapido.sql', DIR), 'utf8');
  await db.exec(ida); // pode repetir
  await db.exec(await readFile(new URL('../db/reverter/058_dashboard_rapido_down.sql', import.meta.url), 'utf8'));
  const { rows: [sobrou] } = await db.query("select to_regprocedure('public.sc_dashboard(date,date,text)') f, to_regclass('sports.payments_pagos_em') i");
  assert.deepEqual(sobrou, { f: null, i: null });
  await db.exec(ida);
});

test('memória curta: reaproveita, junta buscas iguais, cancela a anterior e esquece ao sair', async () => {
  let t = 0, chamadas = 0;
  const c = criarCache({ agora: () => t, limite: 2 });
  const fn = async () => ++chamadas;
  assert.deepEqual(await Promise.all([c.buscar('a', fn), c.buscar('a', fn)]), [1, 1], 'duas iguais viram uma');
  t = 50; assert.equal(await c.buscar('a', fn, { maxIdade: 100 }), 1);
  t = 200; assert.equal(await c.buscar('a', fn, { maxIdade: 100 }), 2);
  assert.equal(c.idade('a'), 0);

  let soltar, sinal;
  const lenta = c.buscar('b', (s) => { sinal = s; return new Promise((ok) => { soltar = ok; }); });
  c.cancelar('a');
  assert.equal(sinal.aborted, true);
  soltar('velho'); await lenta;
  assert.equal(c.ler('b'), null, 'resposta cancelada não é guardada');

  await assert.rejects(c.buscar('erro', async () => { throw Error('x'); }));
  assert.equal(c.ler('erro'), null);
  await c.buscar('d', fn); await c.buscar('e', fn);
  assert.equal(c.ler('a'), null, 'guarda só os mais recentes');
  c.limpar();
  assert.equal(c.ler('e'), null);
});

test('período: uma chamada só; sem a migração, chamadas antigas todas em paralelo e cancelamento não vira dado vazio', async () => {
  const lado = (n) => ({ resumo: { pedidos: n }, relatorio: { n }, geral: { n }, leads: { n }, pix: { disponivel: true, n } });
  const feitas = [];
  const ctx = { role: 'superadmin', servidor: async (p) => { feitas.push(p.split('?')[0]); return { disponivel: false }; },
    request: async (p, corpo, metodo, { signal }) => { assert.ok(signal); feitas.push(p.split('/').pop()); return { atual: lado(1), anterior: lado(2), pix_ultimos: ['u'] }; } };
  const { signal } = new AbortController();
  const r = await carregarPeriodo(ctx, '2026-12-01', '2026-12-07', 'day', signal);
  assert.deepEqual(feitas, ['sc_dashboard']);
  assert.deepEqual([r.atual.rel.n, r.atual.pix.ultimos, r.anterior.ger.n], [1, ['u'], 2]);

  await assert.rejects(carregarPeriodo({ ...ctx, request: async () => { throw Object.assign(Error('cai'), { status: 500 }); } }, '2026-12-01', '2026-12-07', 'day', signal), /cai/);
  assert.equal(temChamadaUnica(), true, 'erro comum não desliga a chamada única');

  feitas.length = 0;
  let emVoo = 0, pico = 0;
  const antigo = { ...ctx, request: async (p) => {
    if (p.endsWith('sc_dashboard')) throw Object.assign(Error('falta'), { status: 404 });
    feitas.push(p.split('/').pop()); emVoo++; pico = Math.max(pico, emVoo); await new Promise((ok) => setTimeout(ok, 5)); emVoo--; return {}; } };
  await carregarPeriodo(antigo, '2026-12-01', '2026-12-07', 'day', signal);
  assert.equal(temChamadaUnica(), false);
  assert.equal(feitas.length, 10); assert.equal(pico, 8, 'as 8 do banco saem juntas');

  const ctrl = new AbortController();
  const p = carregarPeriodo(antigo, '2026-12-01', '2026-12-07', 'day', ctrl.signal);
  ctrl.abort();
  await assert.rejects(p, { code: 'CANCELADO' });
  assert.equal(chavePeriodo('a', 'b', 'day'), 'a|b|day');
});

test('telas do menu: cada arquivo citado em rotas.js existe e exporta a tela', async () => {
  const ler = (f) => readFile(new URL('../admin-web/' + f, import.meta.url), 'utf8');
  const rotas = await ler('rotas.js');
  const telas = [...rotas.matchAll(/tela\('([^']+)', '([^']+)'\)/g)];
  assert.ok(telas.length > 35);
  for (const [, arquivo, nome] of telas) assert.match(await ler(arquivo), new RegExp(`export (async function|function|const) ${nome}\\b`), arquivo + ' ' + nome);
  for (const [, m] of (await ler('index.html')).matchAll(/modulepreload" href="\/admin\/([^"]+)"/g)) assert.ok(await ler(m), m);
});
