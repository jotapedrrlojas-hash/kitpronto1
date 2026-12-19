import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { avisosPublicacao, resumoAvisos, situacaoParecido, soladoDoNome, soladoDoAtributo, vagasFotos } from '../admin-web/conferencia.mjs';
// Lógica herdada da SportsChuteiras, testada com os dados de chuteira que as migrações antigas semeiam:
// aplica até a 062. A 063 (Kit Pronto) apaga essas categorias e tem testes próprios (tests/kitpronto-catalogo.test.mjs).
const LOJA_NOVA = '063';

async function setup(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec("create role anon; create role authenticated; create schema auth; create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;");
  const dir = new URL('../db/migrations/', import.meta.url);
  for (const n of (await readdir(dir)).filter((s) => s.endsWith('.sql') && s < LOJA_NOVA).sort()) await db.exec(await readFile(new URL(n, dir), 'utf8'));
  const ids = { estoque: randomUUID(), marketing: randomUUID(), atendimento: randomUUID() };
  await db.query("INSERT INTO sports.admins (subject_id, role) VALUES ($1, 'estoque'), ($2, 'marketing'), ($3, 'atendimento')", [ids.estoque, ids.marketing, ids.atendimento]);
  await db.exec("INSERT INTO sports.categories (slug, name) VALUES ('campo', 'Campo') ON CONFLICT (slug) DO NOTHING");
  const chamar = (fn) => (who) => async (acao, dados) => {
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [who]);
    await db.exec('set role authenticated');
    try { return (await db.query(`select public.${fn}($1, $2::jsonb) r`, [acao, JSON.stringify(dados)])).rows[0].r; }
    finally { await db.exec('reset role'); }
  };
  const importar = chamar('sc_importar_produtos')(ids.estoque);
  const conf = chamar('sc_importar_conferencia');
  const fotos = chamar('sc_fotos_produto')(ids.estoque);
  const criar = (slug, nome, cor, categoria = 'campo', n = 2) => importar('criar', {
    slug, nome, marca: 'Nike', categoria, cor, preco_centavos: '14990',
    fotos: Array.from({ length: n }, (_, i) => ({ chave: `fotos/${slug}/0${i + 1}.jpg`, descricao: nome })),
  });
  return { db, ids, importar, conf, fotos, criar };
}

test('imported products start with stock "not checked"; checking it is recorded; manual products stay checked', async (t) => {
  const { db, ids, conf, criar } = await setup(t);
  await criar('campo-nike-tiempo-preta', 'Nike Tiempo Legend FG', 'Preta');
  const { rows: [p] } = await db.query("SELECT estoque_conferido FROM sports.products WHERE slug = 'campo-nike-tiempo-preta'");
  assert.equal(p.estoque_conferido, false);
  const { rows: [m] } = await db.query("INSERT INTO sports.products (category_id, slug, name) SELECT id, 'manual-x', 'Manual' FROM sports.categories WHERE slug = 'campo' RETURNING estoque_conferido");
  assert.equal(m.estoque_conferido, true, 'cadastro manual não muda');

  const [info] = await conf(ids.marketing)('checar', { slugs: ['campo-nike-tiempo-preta'] });
  assert.equal(info.capa, true);
  assert.equal(info.numeracoes, 15);
  assert.equal(info.ilimitadas, 15);
  assert.equal(info.departamento, 'chuteiras');
  assert.deepEqual(avisosPublicacao(info).map((a) => a.chave), ['estoque']);

  await assert.rejects(conf(ids.marketing)('conferir', { slug: 'campo-nike-tiempo-preta' }), (e) => e.code === '42501', 'marketing só lê');
  await assert.rejects(conf(ids.atendimento)('checar', { slugs: [] }), (e) => e.code === '42501');
  await conf(ids.estoque)('conferir', { slug: 'campo-nike-tiempo-preta' });
  const [depois] = await conf(ids.estoque)('checar', { slugs: ['campo-nike-tiempo-preta'] });
  assert.equal(depois.estoque_conferido, true);
  assert.deepEqual(avisosPublicacao(depois), []);
  const audit = await db.query("SELECT entity_id FROM sports.admin_audit WHERE action = 'estoque_conferido'");
  assert.deepEqual(audit.rows.map((r) => r.entity_id), ['campo-nike-tiempo-preta']);
});

test('similar products: same name and colour is a duplicate, same name other colour is another colour; photos go to the existing product', async (t) => {
  const { ids, conf, fotos, criar } = await setup(t);
  await criar('campo-nike-tiempo-preta', 'Nike Tiempo Legend FG', 'Preta', 'campo', 15);
  const p = await conf(ids.estoque)('parecidos', { itens: [
    { chave: 'a', slug: 'campo-nike-tiempo-legend-fg-preta', nome: 'Tiempo Legend FG', cor: 'preta', categoria: 'campo' },  // sem a marca no nome
    { chave: 'b', slug: 'campo-nike-tiempo-legend-fg-azul', nome: 'Nike Tiempo Legend FG', cor: 'Azul', categoria: 'campo' },
    { chave: 'c', slug: 'campo-nike-tiempo-preta', nome: 'Outro nome', cor: 'X', categoria: 'campo' },
    { chave: 'd', slug: 'bola-x', nome: 'Bola Oficial', cor: 'Branca', categoria: 'bola-campo' },
  ] });
  assert.equal(p.a.length, 1);
  assert.equal(p.a[0].slug, 'campo-nike-tiempo-preta');
  assert.equal(p.a[0].mesma_cor, true);
  assert.equal(p.a[0].total_fotos, 15);
  assert.equal(p.a[0].fotos.length, 8, 'até 8 fotos para comparar');
  assert.deepEqual(p.a[0].cores, ['Preta']);
  assert.equal(situacaoParecido(p.a).tipo, 'duplicado');
  assert.equal(situacaoParecido(p.b).tipo, 'outra_cor');
  assert.equal(situacaoParecido(p.c).tipo, 'duplicado', 'mesmo endereço');
  assert.equal(p.c[0].exato, true);
  assert.deepEqual(p.d, []);
  assert.equal(situacaoParecido(p.d), null);
  assert.equal(vagasFotos(p.a[0]), 1);

  // Adicionar fotos ao produto existente: as novas entram depois das atuais; o limite de 16 continua valendo.
  const r = await fotos('adicionar', { slug: 'campo-nike-tiempo-preta', chaves: ['fotos/campo-nike-tiempo-preta/2026-12-17-novo.jpg'] });
  assert.equal(r.length, 16);
  assert.equal(r[15].chave, 'fotos/campo-nike-tiempo-preta/2026-12-17-novo.jpg');
  await assert.rejects(fotos('adicionar', { slug: 'campo-nike-tiempo-preta', chaves: ['fotos/campo-nike-tiempo-preta/mais.jpg'] }), /Limite de 16/);
});

test('warnings before publishing: missing cover, category that does not match the name, sole mismatch', async () => {
  const base = { nome: 'Nike Mercurial Vapor 16 Elite FG', categoria: 'campo', categoria_nome: 'Campo', departamento: 'chuteiras', capa: true, estoque_conferido: true, numeracoes: 15 };
  assert.deepEqual(avisosPublicacao(base), []);
  assert.deepEqual(avisosPublicacao({ ...base, capa: false }).map((a) => a.chave), ['capa']);
  assert.match(avisosPublicacao({ ...base, nome: 'Nike Mercurial Vapor 16 Club IC' })[0].texto, /solado Futsal, mas a categoria é Campo/);
  assert.match(avisosPublicacao({ ...base, nome: 'Nike Phantom', categoria: 'futsal', categoria_nome: 'Futsal', tipo_trava: 'Travas de alumínio' })[0].texto, /Trava mista/);
  assert.deepEqual(avisosPublicacao({ ...base, nome: 'Bola Nike Flight' }).map((a) => a.chave), ['categoria']);
  assert.deepEqual(avisosPublicacao({ ...base, nome: 'Luva Goleiro Nike', categoria: 'luvas-goleiro', departamento: 'acessorios' }), []);
  assert.deepEqual(avisosPublicacao({ ...base, nome: 'Chuteira Infantil Nike', categoria: 'infantil', categoria_nome: 'Infantil' }), []);
  assert.equal(soladoDoNome('Predator Elite'), null, 'sem sigla, sem aviso');
  assert.equal(soladoDoAtributo('Sola lisa de borracha'), 'futsal');
  assert.equal(resumoAvisos([{ ...base, capa: false }, { ...base, estoque_conferido: false }, base]), '1 sem capa, 1 com estoque não conferido');
});

test('054 down script restores the import function from 042 and removes the flag', async (t) => {
  const { db, criar } = await setup(t);
  await db.exec(await readFile(new URL('../db/reverter/054_importacao_conferencia_down.sql', import.meta.url), 'utf8'));
  const { rows } = await db.query("SELECT 1 FROM information_schema.columns WHERE table_schema = 'sports' AND table_name = 'products' AND column_name = 'estoque_conferido'");
  assert.equal(rows.length, 0);
  assert.equal((await db.query("SELECT to_regprocedure('public.sc_importar_conferencia(text,jsonb)') r")).rows[0].r, null);
  await criar('campo-depois-do-down', 'Nike Depois', 'Branca');
  assert.equal((await db.query("SELECT count(*)::int n FROM sports.variants v JOIN sports.products p ON p.id = v.product_id WHERE p.slug = 'campo-depois-do-down'")).rows[0].n, 15);
});
