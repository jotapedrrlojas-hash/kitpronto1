// Kit Pronto, Fase 2: migração 063 (kits, séries, order bump, nome da criança), seed do catálogo e rótulos de série.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { SERIES, isSerie, compareVariacao, ordenarVariacoes, rotuloVariacao, nomeVariacao } from '../server/series.mjs';
import { DEPARTMENTS, fallbackMenu } from '../server/catalogo-comercial.mjs';
import { categoryGuide } from '../server/store-markup.mjs';

const seed = () => readFile(new URL('../db/seed/kitpronto-produtos.sql', import.meta.url), 'utf8');

async function banco(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec("create role anon; create role authenticated; create schema auth; create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;");
  const dir = new URL('../db/migrations/', import.meta.url);
  for (const nome of (await readdir(dir)).filter((s) => s.endsWith('.sql')).sort()) await db.exec(await readFile(new URL(nome, dir), 'utf8'));
  return db;
}

test('séries: ordem escolar, rótulo curto e nome do campo', () => {
  assert.deepEqual(SERIES, ['Educação Infantil', '1º ao 5º ano', '6º ao 9º ano']);
  assert.ok(isSerie('1º ao 5º ano') && !isSerie('40'));
  // Por tamanho do texto (o que o banco faz) "Educação Infantil" viria por último; a loja ordena pela escola.
  assert.deepEqual(ordenarVariacoes(['6º ao 9º ano', 'Educação Infantil', '1º ao 5º ano']), SERIES);
  assert.deepEqual(['M', 'P', '10', '9'].sort(compareVariacao), ['9', '10', 'M', 'P']);
  assert.equal(rotuloVariacao('1º ao 5º ano'), '1º ao 5º ano');
  assert.equal(rotuloVariacao('Único'), '');
  assert.equal(rotuloVariacao(''), '');
  assert.equal(rotuloVariacao('40'), 'Tam. 40');
  assert.equal(nomeVariacao(SERIES), 'Série');
  assert.equal(nomeVariacao(['Único']), 'Tamanho');
});

test('menu: kits escolares primeiro, sem as modalidades de chuteira', () => {
  assert.deepEqual(DEPARTMENTS.slice(0, 2), [['kits', 'Kits escolares'], ['complementos', 'Complementos']]);
  assert.deepEqual(categoryGuide.map(([slug]) => slug), ['kits-escolares']);
  const menu = fallbackMenu();
  assert.equal(menu.departments[0].key, 'kits');
  assert.deepEqual(menu.departments[0].categories.map((c) => c.slug), ['kits-escolares']);
});

test('migração 063 + seed: 3 kits × 3 séries em rascunho, etiquetas sem preço como order bump, seed repetível', async (t) => {
  const db = await banco(t);
  const { rows: cats } = await db.query("select slug, department from sports.categories where slug in ('kits-escolares', 'complementos') order by slug");
  assert.deepEqual(cats, [{ slug: 'complementos', department: 'complementos' }, { slug: 'kits-escolares', department: 'kits' }]);
  const { rows: [{ legado }] } = await db.query("select count(*)::int as legado from sports.categories where department not in ('kits', 'complementos')");
  assert.equal(legado, 0, 'categorias de chuteira sem produto foram removidas');

  await db.exec(await seed());
  await db.exec(await seed()); // de novo: não duplica
  const { rows: kits } = await db.query(`select p.slug, p.description, p.published_at, p.order_bump,
      json_agg(v.size_label order by sports.ordem_serie(v.size_label)) as series, min(v.price_cents) as min, max(v.price_cents) as max,
      bool_and(v.unlimited_stock) as ilimitado
    from sports.products p join sports.variants v on v.product_id = p.id group by p.id order by min(v.price_cents)`);
  assert.deepEqual(kits.map((k) => [k.slug, k.min, k.max]), [['kit-essencial', 9900, 9900], ['kit-completo', 14900, 14900], ['kit-premium', 21900, 21900]]);
  for (const k of kits) {
    assert.deepEqual(k.series, SERIES);
    assert.equal(k.description, '', 'conteúdo do kit é preenchido no painel');
    assert.equal(k.published_at, null, 'nasce como rascunho');
    assert.equal(k.ilimitado, true, 'sob encomenda');
    assert.equal(k.order_bump, false);
  }
  const { rows: [etq] } = await db.query(`select p.order_bump, p.published_at, (select count(*)::int from sports.variants v where v.product_id = p.id) as variantes
    from sports.products p where slug = 'etiquetas-nome-crianca'`);
  assert.deepEqual(etq, { order_bump: true, published_at: null, variantes: 0 });

  const { rows: [tam] } = await db.query("select sports.tamanhos_da_categoria(id) as t from sports.categories where slug = 'kits-escolares'");
  assert.deepEqual(tam.t, SERIES);
  const { rows: [uni] } = await db.query("select sports.tamanhos_da_categoria(id) as t from sports.categories where slug = 'complementos'");
  assert.deepEqual(uni.t, ['Único']);

  // Só um order bump por vez (índice único parcial).
  await assert.rejects(db.query("update sports.products set order_bump = true where slug = 'kit-completo'"), /unique|duplicate/i);
});

test('order bump no painel: só gerente ou admin liga; um produto por vez; mostra o que falta para aparecer', async (t) => {
  const db = await banco(t);
  await db.exec(await seed());
  const gerente = randomUUID(), estoque = randomUUID();
  await db.query("insert into sports.admins (subject_id, role) values ($1, 'gerente'), ($2, 'estoque')", [gerente, estoque]);
  const rpc = async (who, acao, produto = null) => {
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [who]);
    await db.exec('set role authenticated');
    try { return (await db.query('select public.sc_order_bump($1, $2) as r', [acao, produto])).rows[0].r; } finally { await db.exec('reset role'); }
  };
  assert.deepEqual(await rpc(estoque, 'ver'), { produto: 'etiquetas-nome-crianca', nome: 'Etiquetas com o nome da criança', publicado: false, preco: null });
  await assert.rejects(rpc(estoque, 'ligar', 'kit-completo'), /permission|privilege/i);
  const r = await rpc(gerente, 'ligar', 'kit-completo');
  assert.equal(r.produto, 'kit-completo');
  const { rows } = await db.query('select slug from sports.products where order_bump');
  assert.deepEqual(rows, [{ slug: 'kit-completo' }]);
  assert.equal(await rpc(gerente, 'desligar', 'kit-completo'), null);
  const { rows: [audit] } = await db.query("select count(*)::int as n from sports.admin_audit where action like 'order_bump:%'");
  assert.equal(audit.n, 2);
});

test('nome da criança: até 60 caracteres, no pedido do painel, na exportação e apagado na anonimização (LGPD)', async (t) => {
  const db = await banco(t);
  const { rows: [col] } = await db.query(`select data_type from information_schema.columns
    where table_schema = 'sports' and table_name = 'order_private_details' and column_name = 'child_name'`);
  assert.equal(col.data_type, 'text');
  const { rows: [{ def }] } = await db.query("select pg_get_functiondef('public.sc_dados_clientes(text, jsonb)'::regprocedure) as def");
  assert.match(def, /'crianca', d\.child_name\)/, 'tela Pedidos');
  assert.match(def, /'nome_crianca', d\.child_name/, 'exportação');
  assert.match(def, /child_name = null/, 'anonimização');
  assert.doesNotMatch(def, /SportsChuteiras/);
  // A migração pode rodar de novo sem duplicar os trechos.
  await db.exec(await readFile(new URL('../db/migrations/063_kitpronto.sql', import.meta.url), 'utf8'));
  const { rows: [{ def: again }] } = await db.query("select pg_get_functiondef('public.sc_dados_clientes(text, jsonb)'::regprocedure) as def");
  assert.equal(again, def);
});
