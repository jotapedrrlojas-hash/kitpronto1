import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { diferencasVitrine, resumoDiferencas } from '../admin-web/vitrine-diff.mjs';
import { origemReceita, resultado } from '../admin-web/relatorios-calc.mjs';

async function setup(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec("create role anon; create role authenticated; create schema auth; create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;");
  const dir = new URL('../db/migrations/', import.meta.url);
  for (const n of (await readdir(dir)).filter((s) => s.endsWith('.sql')).sort()) await db.exec(await readFile(new URL(n, dir), 'utf8'));
  const ids = { marketing: randomUUID(), atendimento: randomUUID() };
  await db.query("INSERT INTO sports.admins (subject_id, role) VALUES ($1, 'marketing'), ($2, 'atendimento')", [ids.marketing, ids.atendimento]);
  const como = (who) => async (sql, params) => {
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [who]);
    await db.exec('set role authenticated');
    try { return (await db.query(sql, params)).rows[0].r; } finally { await db.exec('reset role'); }
  };
  const home = (who = ids.marketing) => (acao, dados = {}) => como(who)('select public.sc_home($1, $2::jsonb) r', [acao, JSON.stringify(dados)]);
  const custos = (who = ids.marketing) => (dados = {}) => como(who)('select public.sc_custos_campanha($1::jsonb) r', [JSON.stringify(dados)]);
  return { db, ids, home, custos };
}

test('publishing only /oferta leaves the other saved home changes in the draft', async (t) => {
  const { db, home } = await setup(t);
  const h = home();
  let e = await h('obter');
  const publicado = { banners: [{ title: 'Velho' }], offer_page: { title: 'Antigo' } };
  await h('salvar_rascunho', { revisao: e.revisao, config: publicado });
  e = await h('obter');
  await h('publicar', { revisao: e.revisao });
  e = await h('obter');
  const rascunho = { banners: [{ title: 'Novo banner' }], offer_page: { title: 'Ache a sua chuteira', button: 'Ver' } };
  await h('salvar_rascunho', { revisao: e.revisao, config: rascunho });
  e = await h('obter');

  await assert.rejects(h('publicar_parte', { revisao: e.revisao, partes: ['banners'] }), /Parte inválida/);
  await assert.rejects(h('publicar_parte', { revisao: e.revisao, partes: [] }), /Parte inválida/);
  await assert.rejects(h('publicar_parte', { revisao: e.revisao - 1, partes: ['offer_page'] }), /alterada por outra pessoa/);
  await h('publicar_parte', { revisao: e.revisao, partes: ['offer_page'] });
  e = await h('obter');
  assert.deepEqual(e.publicado, { banners: [{ title: 'Velho' }], offer_page: { title: 'Ache a sua chuteira', button: 'Ver' } }, 'só a /oferta foi para a loja');
  assert.deepEqual(e.rascunho, rascunho, 'o banner novo continua esperando no rascunho');
  assert.deepEqual(diferencasVitrine(e.publicado, e.rascunho).map((x) => x.parte), ['banners']);
  const audit = await db.query("SELECT action FROM sports.admin_audit WHERE action LIKE 'home.%' ORDER BY id");
  assert.ok(audit.rows.some((r) => r.action === 'home.publicar_parte'));

  // /oferta sem texto salvo no rascunho: volta ao padrão na loja (a chave sai do publicado).
  await h('salvar_rascunho', { revisao: e.revisao, config: { banners: [{ title: 'Novo banner' }] } });
  e = await h('obter');
  await h('publicar_parte', { revisao: e.revisao, partes: ['offer_page'] });
  e = await h('obter');
  assert.deepEqual(e.publicado, { banners: [{ title: 'Velho' }] });
});

test('campaign spend: TikTok by linked id or by name, plus manual spend, per utm_campaign', async (t) => {
  const { db, ids, custos } = await setup(t);
  await db.exec(`
    INSERT INTO sports.campanhas (nome, origem, meio, utm_campaign, ads_campanha_id) VALUES ('Black', 'tiktok', 'cpc', 'black-friday', '111');
    INSERT INTO sports.ads_campanhas_dia (plataforma, campanha_id, dia, campanha_nome, gasto_centavos) VALUES
      ('tiktok', '111', (now() at time zone 'America/Sao_Paulo')::date, 'Nome qualquer', 10000),
      ('tiktok', '111', (now() at time zone 'America/Sao_Paulo')::date - 1, 'Nome qualquer', 5000),
      ('tiktok', '222', (now() at time zone 'America/Sao_Paulo')::date, 'Natal Society', 3000),
      ('tiktok', '333', (now() at time zone 'America/Sao_Paulo')::date - 60, 'Antiga', 9999);
    INSERT INTO sports.ads_gastos_manuais (plataforma, campanha, dia, valor_cents) VALUES
      ('meta', 'black-friday', (now() at time zone 'America/Sao_Paulo')::date, 2000),
      ('influenciador', 'joao', (now() at time zone 'America/Sao_Paulo')::date, 7000);`);
  const r = await custos()({ dias: 30 });
  assert.deepEqual(r.custos['black-friday'], { tiktok: 15000, manual: 2000, total: 17000 });
  assert.deepEqual(r.custos['natal-society'], { tiktok: 3000, manual: 0, total: 3000 }, 'sem cadastro: pelo nome');
  assert.deepEqual(r.custos.joao, { tiktok: 0, manual: 7000, total: 7000 });
  assert.equal(r.custos.antiga, undefined, 'fora do período');
  await assert.rejects(custos(ids.atendimento)({ dias: 30 }), (e) => e.code === '42501');
  await assert.rejects(custos()({ dias: 0 }), /Período inválido/);
});

test('055 down script restores sc_home from 017 and removes the campaign cost function', async (t) => {
  const { db, home } = await setup(t);
  await db.exec(await readFile(new URL('../db/reverter/055_vitrine_campanhas_down.sql', import.meta.url), 'utf8'));
  assert.equal((await db.query("SELECT to_regprocedure('public.sc_custos_campanha(jsonb)') r")).rows[0].r, null);
  const e = await home()('obter');
  await assert.rejects(home()('publicar_parte', { revisao: e.revisao, partes: ['offer_page'] }), /Ação inválida/);
  await home()('publicar', { revisao: e.revisao });
});

test('what changes on the storefront and where the money came from', () => {
  const pub = { banners: [{ name: 'Verão', title: 'A' }], sections: [{ id: 'ofertas', active: true }, { id: 'novidades', active: true }], offer_page: {}, featured: ['a'] };
  const ras = { banners: [{ name: 'Verão', title: 'B' }, { name: 'Black', title: 'C' }], sections: [{ id: 'novidades', active: true }, { id: 'ofertas', active: false }], offer_page: { title: 'Novo' }, featured: ['a'] };
  const d = diferencasVitrine(pub, ras, { secoes: { ofertas: 'Ofertas' } });
  assert.deepEqual(d.map((x) => x.parte), ['banners', 'sections', 'offer_page']);
  assert.equal(d[0].detalhe, '1 banner novo (Black); 1 banner alterado (Verão)');
  assert.match(d[1].detalhe, /some: Ofertas/);
  assert.match(d[1].detalhe, /ordem das seções mudou/);
  assert.equal(d[2].detalhe, '1 texto (título)');
  assert.match(resumoDiferencas(d), /^Banners principais: /);
  assert.deepEqual(diferencasVitrine({ offer_page: undefined, brands: undefined }, { offer_page: {}, brands: [] }), [], 'vazio = padrão');

  const g = { pedidos_valor: 30000, pedidos_pagos: 2, pix_avulso: 10000, pix_avulso_qtd: 1 };
  const [loja, avulso, total] = origemReceita(g);
  assert.deepEqual([loja.valor, avulso.valor, total.valor], [30000, 10000, 40000]);
  assert.equal(total.valor, resultado(g).faturamento, 'total = faturamento do resultado');
  assert.equal(loja.parte, 0.75);
  assert.equal(avulso.qtd, '1 cobrança paga');
  assert.equal(total.qtd, '3 pagamentos');
  assert.equal(origemReceita({}).every((o) => o.valor === 0 && (o.parte == null)), true);
});
