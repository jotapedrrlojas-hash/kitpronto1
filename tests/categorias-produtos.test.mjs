import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

const dir = new URL('../db/migrations/', import.meta.url);
async function setup(t, ate) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec("create role anon; create role authenticated; create schema auth; create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;");
  for (const nome of (await readdir(dir)).filter((n) => n.endsWith('.sql') && n < ate).sort()) await db.exec(await readFile(new URL(nome, dir), 'utf8'));
  await db.exec(`INSERT INTO sports.categories (slug, name, department) VALUES ('campo', 'Campo', 'chuteiras'), ('futsal', 'Futsal', 'chuteiras') ON CONFLICT (slug) DO NOTHING`);
  return db;
}
async function produto(db, nome, slug, categoria) {
  const { rows: [p] } = await db.query(`INSERT INTO sports.products (category_id, slug, name, published_at)
    VALUES ((SELECT id FROM sports.categories WHERE slug = $1), $2, $3, now()) RETURNING id`, [categoria, slug, nome]);
  for (let n = 32; n <= 46; n++) {
    const { rows: [v] } = await db.query(`INSERT INTO sports.variants (product_id, sku, size_label, color_label, price_cents, sale_price_cents, unlimited_stock)
      VALUES ($1, $2, $3, 'Preta', 12990, 9990, $4) RETURNING id`, [p.id, `SC-${slug}-${n}`, String(n), n !== 40]);
    await db.query('INSERT INTO sports.inventory (variant_id, on_hand) VALUES ($1, $2)', [v.id, n === 40 ? 4 : 0]);
  }
  return slug;
}
const estado = async (db, slug) => {
  const { rows: [c] } = await db.query('SELECT c.slug FROM sports.products p JOIN sports.categories c ON c.id = p.category_id WHERE p.slug = $1', [slug]);
  const { rows } = await db.query(`SELECT v.size_label s, v.price_cents p, v.sale_price_cents sp, coalesce(i.on_hand, 0) o FROM sports.variants v
    JOIN sports.products p ON p.id = v.product_id LEFT JOIN sports.inventory i ON i.variant_id = v.id
    WHERE p.slug = $1 AND v.active ORDER BY length(v.size_label), v.size_label`, [slug]);
  return { categoria: c.slug, tamanhos: rows.map((r) => r.s), rows };
};

test('Migração 042: produtos que não são chuteira saem de Campo/Futsal com os tamanhos do tipo', async (t) => {
  const db = await setup(t, '042');
  await produto(db, 'Bola Penalty Max 500 Futsal', 'futsal-bola-penalty', 'futsal');
  await produto(db, 'Caneleira personalizada', 'campo-caneleira', 'campo');
  await produto(db, 'Bolsa porta-chuteiras Puma', 'campo-bolsa', 'campo');
  await produto(db, 'Camisa Brasil Torcedor', 'campo-camisa-brasil', 'campo');
  await produto(db, 'Prancheta tática com ímã e caneta', 'campo-prancheta', 'campo');
  await produto(db, 'Nike Mercurial Vapor 16 Elite FG', 'campo-mercurial', 'campo');
  const sql = await readFile(new URL('042_categorias_produtos.sql', dir), 'utf8');
  await db.exec(sql);
  await db.exec(sql); // repetir não muda nada

  const bola = await estado(db, 'futsal-bola-penalty');
  assert.equal(bola.categoria, 'bola-futsal');
  assert.deepEqual(bola.tamanhos, ['Único']);
  assert.equal(bola.rows[0].o, 4, 'saldo livre das numerações antigas fica no Único');
  assert.equal(bola.rows[0].sp, 9990, 'promocional mantido');
  assert.deepEqual(await estado(db, 'campo-caneleira').then((e) => [e.categoria, e.tamanhos]), ['acessorios', ['Único']]);
  assert.deepEqual(await estado(db, 'campo-bolsa').then((e) => [e.categoria, e.tamanhos]), ['bolsas-mochilas', ['Único']]);
  assert.deepEqual(await estado(db, 'campo-prancheta').then((e) => e.categoria), 'acessorios');
  const camisa = await estado(db, 'campo-camisa-brasil');
  assert.equal(camisa.categoria, 'camisas');
  assert.deepEqual(camisa.tamanhos, ['G', 'M', 'P', 'GG', 'XGG']);
  assert.equal(camisa.rows.find((r) => r.s === 'M').o, 4, 'saldo vai para o M');
  const chuteira = await estado(db, 'campo-mercurial');
  assert.equal(chuteira.categoria, 'campo');
  assert.equal(chuteira.tamanhos.length, 15, 'chuteira não muda');
  const { rows: [velhas] } = await db.query("SELECT count(*)::int n FROM sports.variants v JOIN sports.products p ON p.id = v.product_id WHERE p.slug = 'campo-caneleira' AND NOT v.active");
  assert.equal(velhas.n, 14, 'numerações antigas desativadas, não apagadas');
});

test('Migração 042: luvas vão para Luvas de goleiro e o painel troca a categoria com tamanhos certos', async (t) => {
  const db = await setup(t, '042');
  await produto(db, 'Luva de Goleiro N1 Horus', 'campo-luva-n1', 'campo');
  await db.exec(await readFile(new URL('041_luvas_tamanhos.sql', dir), 'utf8')); // como já está no Supabase
  await produto(db, 'Kit Treino Pro', 'campo-kit-treino', 'campo');
  await produto(db, 'Nike Air Max Slide', 'campo-slide', 'campo');
  await db.exec(await readFile(new URL('042_categorias_produtos.sql', dir), 'utf8'));
  const luva = await estado(db, 'campo-luva-n1');
  assert.equal(luva.categoria, 'luvas-goleiro');
  assert.deepEqual(luva.tamanhos, ['5', '6', '7', '8', '9', '10', '11', '12']);
  assert.equal((await estado(db, 'campo-slide')).categoria, 'campo', 'nome sem tipo conhecido fica onde está (troca pelo painel)');

  const admin = randomUUID();
  await db.query("INSERT INTO sports.admins (subject_id, role) VALUES ($1, 'store_admin')", [admin]);
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [admin]);
  await db.exec('set role authenticated');
  const { rows: [r] } = await db.query("SELECT public.sc_produto_categoria('campo-slide', 'acessorios') r");
  await db.exec('reset role');
  assert.equal(r.r.cores_ajustadas, 1);
  assert.deepEqual(await estado(db, 'campo-slide').then((e) => [e.categoria, e.tamanhos]), ['acessorios', ['Único']]);

  await db.exec('set role anon');
  await assert.rejects(db.query("SELECT public.sc_produto_categoria('campo-kit-treino', 'campo')"), /permission/i);
  await db.exec('reset role');
});

test('Importação por pastas (042): cada categoria nasce com os tamanhos do seu tipo', async (t) => {
  const db = await setup(t, '043');
  const admin = randomUUID();
  await db.query("INSERT INTO sports.admins (subject_id, role) VALUES ($1, 'store_admin')", [admin]);
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [admin]);
  const criar = async (slug, nome, categoria) => {
    await db.exec('set role authenticated');
    try {
      await db.query("SELECT public.sc_importar_produtos('criar', $1::jsonb)", [JSON.stringify({ slug, nome, cor: 'Branca', categoria, preco_centavos: '15990',
        fotos: [{ chave: `fotos/${slug}/01.webp`, descricao: nome }] })]);
    } finally { await db.exec('reset role'); }
    return estado(db, slug);
  };
  assert.deepEqual((await criar('camisas-brasil', 'Camisa Brasil', 'camisas')).tamanhos, ['G', 'M', 'P', 'GG', 'XGG']);
  assert.deepEqual((await criar('bola-campo-trionda', 'Bola Trionda', 'bola-campo')).tamanhos, ['Único']);
  assert.deepEqual((await criar('luvas-poker', 'Luva Poker Bolt', 'luvas-goleiro')).tamanhos, ['5', '6', '7', '8', '9', '10', '11', '12']);
  const luvaErrada = await criar('campo-luva-x', 'Luva X Pro', 'campo');
  assert.equal(luvaErrada.categoria, 'luvas-goleiro', 'luva marcada como chuteira vai para Luvas');
  assert.equal((await criar('campo-phantom', 'Nike Phantom 6 Elite FG', 'campo')).tamanhos.length, 15);
});
