// Migração 030: bolas, bolsas, garrafas e acessórios cadastrados em categorias de chuteira saem da aba Chuteiras.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';
import { createStorefront } from '../server/storefront.mjs';
// Lógica herdada da SportsChuteiras, testada com os dados de chuteira que as migrações antigas semeiam:
// aplica até a 062. A 063 (Kit Pronto) apaga essas categorias e tem testes próprios (tests/kitpronto-catalogo.test.mjs).
const LOJA_NOVA = '063';

const mig = new URL('../db/migrations/', import.meta.url);

test('migração 030 move só o que não é chuteira e a aba Chuteiras fica só com chuteiras', async (t) => {
  const db = new PGlite();
  await db.exec("create role anon; create role authenticated; create schema auth; create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;");
  const files = (await readdir(mig)).filter((s) => s.endsWith('.sql') && s < LOJA_NOVA).sort();
  for (const n of files) await db.exec(await readFile(new URL(n, mig), 'utf8'));
  const produtos = [
    ['campo', 'Nike Phantom GX Elite', 'campo'],
    ['campo', 'Chuteira Society Bola Branca', 'campo'],       // chuteira com "Bola" no meio do nome: fica
    ['futsal', 'Munich Rondo Olympix 14 IN', 'futsal'],
    ['campo', 'Bola de Futebol Nike Pitch', 'bola-campo'],
    ['campo', 'Bola de Futebol Nike Train', 'bola-treino'],
    ['society', 'Bola de Futebol Society Brasil Nike Society', 'bola-society'],
    ['futsal', 'Bola de Futsal Nike Maestro', 'bola-futsal'],
    ['campo', 'Mala Kipsta Kipocket 55 L', 'bolsas-mochilas'],
    ['campo', 'Squeeze Térmica Alto Giro 650 ml', 'garrafas-hidratacao'],
    ['campo', 'Meião Nike Strike Unissex', 'acessorios'],
    ['campo', 'Braçadeira Reversível de Capitão Kipsta', 'acessorios'],
    ['campo', 'Kit de Automassagem Decathlon com Rolo, Bola e Bastão', 'acessorios'],
  ];
  await db.exec("INSERT INTO sports.categories (slug, name) VALUES ('campo', 'Campo'), ('society', 'Society'), ('futsal', 'Futsal')");
  for (const [i, [cat, name]] of produtos.entries()) {
    await db.query(`INSERT INTO sports.products (category_id, slug, name, published_at) SELECT id, $2, $3, now() FROM sports.categories WHERE slug = $1`, [cat, 'p-' + i, name]);
    // Como a importação faz: chuteira (p-0), bola com estoque controlado (p-3) e mala ilimitada (p-7) com 32 a 46.
    const sizes = [0, 3, 7].includes(i) ? Array.from({ length: 15 }, (_, n) => String(32 + n)) : ['40'];
    for (const s of sizes) {
      await db.query(`INSERT INTO sports.variants (product_id, sku, size_label, color_label, price_cents, unlimited_stock) SELECT id, $2, $3, 'Preta', 10000, $4 FROM sports.products WHERE slug = $1`,
        ['p-' + i, `SKU-${i}-${s}`, s, i !== 3]);
      if (i === 3) await db.query(`INSERT INTO sports.inventory (variant_id, on_hand, reserved) SELECT id, 2, $2 FROM sports.variants WHERE sku = $1`, [`SKU-3-${s}`, s === '41' ? 1 : 0]);
    }
  }
  const variantsBefore = (await db.query('SELECT count(*)::int AS n FROM sports.variants')).rows[0].n;
  const keys = async () => Object.fromEntries((await db.query('SELECT slug, model_key FROM sports.products')).rows.map((r) => [r.slug, r.model_key]));
  const before = await keys();

  const migration = await readFile(new URL(files.find((f) => f.startsWith('030_')), mig), 'utf8');
  await db.exec(migration);
  await db.exec(migration); // pode repetir sem efeito colateral

  const { rows } = await db.query('SELECT p.slug, c.slug AS cat FROM sports.products p JOIN sports.categories c ON c.id = p.category_id');
  const cat = Object.fromEntries(rows.map((r) => [r.slug, r.cat]));
  produtos.forEach(([, name, expected], i) => assert.equal(cat['p-' + i], expected, name));
  assert.deepEqual(await keys(), before, 'endereço e agrupamento de cores não mudam');
  assert.equal((await db.query('SELECT count(*)::int AS n FROM sports.products')).rows[0].n, produtos.length, 'nenhum produto apagado');

  // Numeração: fora das chuteiras vira "Único"; chuteira continua com 32 a 46; nada é apagado.
  assert.equal((await db.query('SELECT count(*)::int AS n FROM sports.variants')).rows[0].n, variantsBefore, 'nenhuma variante apagada');
  const ativas = async (slug) => (await db.query(`SELECT v.sku, v.size_label, v.unlimited_stock, i.on_hand, i.reserved FROM sports.variants v
    JOIN sports.products p ON p.id = v.product_id LEFT JOIN sports.inventory i ON i.variant_id = v.id WHERE p.slug = $1 AND v.active ORDER BY v.sku`, [slug])).rows;
  assert.equal((await ativas('p-0')).length, 15, 'chuteira mantém as 15 numerações');
  const bola = await ativas('p-3');
  assert.deepEqual(bola.map((v) => [v.sku, v.size_label, v.unlimited_stock, v.on_hand]), [['SKU-3-32', 'Único', false, 29]], 'bola: uma opção com o saldo livre somado (30 − 1 reservado)');
  const reservada = (await db.query("SELECT active, on_hand, reserved FROM sports.inventory i JOIN sports.variants v ON v.id = i.variant_id WHERE sku = 'SKU-3-41'")).rows[0];
  assert.deepEqual(reservada, { active: false, on_hand: 1, reserved: 1 }, 'o reservado por pedido em aberto fica onde está');
  assert.deepEqual((await ativas('p-7')).map((v) => [v.size_label, v.unlimited_stock]), [['Único', true]], 'mala ilimitada continua ilimitada');
  assert.deepEqual((await ativas('p-9')).map((v) => v.size_label), ['40'], 'só uma numeração: não mexe (não é o padrão da importação)');

  const app = express();
  app.use(createStorefront({ db }));
  const server = app.listen(0);
  t.after(() => server.close());
  const get = async (p) => (await fetch(`http://127.0.0.1:${server.address().port}${p}`)).text();

  for (const path of ['/catalogo', '/catalogo?departamento=chuteiras']) {
    const html = await get(path);
    assert.match(html, /Nike Phantom GX Elite/, path);
    assert.match(html, /Munich Rondo Olympix/, path);
    assert.doesNotMatch(html, /Bola de Futebol Nike Pitch|Mala Kipsta|Squeeze T|Meião Nike/, path + ' sem bolas e acessórios');
  }
  // O que a loja enxerga (view pública do catálogo).
  const loja = async (slug) => (await db.query('SELECT size_label, available FROM sports.catalog_items WHERE slug = $1 ORDER BY size_label', [slug])).rows;
  assert.deepEqual(await loja('p-3'), [{ size_label: 'Único', available: true }], 'loja: bola só com tamanho único, disponível');
  assert.equal((await loja('p-0')).length, 15, 'loja: chuteira com 32 a 46');
  assert.match(await get('/catalogo?departamento=bolas'), /Bola de Futebol Nike Pitch/, 'bolas no departamento próprio');
  assert.match(await get('/catalogo?q=mei%C3%A3o'), /Meião Nike Strike/, 'busca encontra acessórios');
  const home = await get('/');
  const menu = home.match(/aria-label="Chuteiras">([\s\S]*?)<\/div><\/div><\/div>/)?.[1] ?? '';
  assert.ok(menu, 'mega menu Chuteiras existe');
  assert.doesNotMatch(menu, /bola-|bolsas|garrafas|acessorios/, 'mega menu Chuteiras sem bolas e acessórios');
  assert.match(home, /departamento=bolas/, 'bolas continuam no menu, no grupo próprio');
});
