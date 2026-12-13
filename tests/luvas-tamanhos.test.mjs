import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const dir = new URL('../db/migrations/', import.meta.url);
async function setup(t, ate) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec("create role anon; create role authenticated; create schema auth; create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;");
  for (const nome of (await readdir(dir)).filter((n) => n.endsWith('.sql') && n < ate).sort()) await db.exec(await readFile(new URL(nome, dir), 'utf8'));
  return db;
}
async function produto(db, nome, slug, categoria = 'campo') {
  await db.query("INSERT INTO sports.categories (slug, name, department) VALUES ('campo', 'Campo', 'chuteiras') ON CONFLICT (slug) DO NOTHING");
  const { rows: [p] } = await db.query(`INSERT INTO sports.products (category_id, slug, name, published_at)
    VALUES ((SELECT id FROM sports.categories WHERE slug = $1), $2, $3, now()) RETURNING id`, [categoria, slug, nome]);
  for (let n = 32; n <= 46; n++) {
    const { rows: [v] } = await db.query(`INSERT INTO sports.variants (product_id, sku, size_label, color_label, price_cents, unlimited_stock)
      VALUES ($1, $2, $3, 'Azul', 8799, $4) RETURNING id`, [p.id, `SC-${slug}-${n}`, String(n), n !== 40]);
    await db.query('INSERT INTO sports.inventory (variant_id, on_hand) VALUES ($1, $2)', [v.id, n === 40 ? 3 : 0]);
  }
  return p.id;
}
const ativos = async (db, id) => (await db.query(`SELECT v.size_label s, v.price_cents p, v.unlimited_stock u, coalesce(i.on_hand, 0) o
  FROM sports.variants v LEFT JOIN sports.inventory i ON i.variant_id = v.id WHERE v.product_id = $1 AND v.active ORDER BY length(v.size_label), v.size_label`, [id])).rows;

test('Migração 041: luvas passam para Acessórios com tamanhos 5 a 12; chuteiras não mudam', async (t) => {
  const db = await setup(t, '041');
  const luva = await produto(db, 'Luva de Goleiro N1 Horus', 'campo-luva-de-goleiro-n1-horus-azul');
  const chuteira = await produto(db, 'Nike Mercurial Vapor 16 FG', 'campo-nike-mercurial-azul');
  const sql = await readFile(new URL('041_luvas_tamanhos.sql', dir), 'utf8');
  await db.exec(sql);
  await db.exec(sql); // repetir não muda nada

  const l = await ativos(db, luva);
  assert.deepEqual(l.map((v) => v.s), ['5', '6', '7', '8', '9', '10', '11', '12']);
  assert.ok(l.every((v) => v.p === 8799 && v.u === true), 'mesmo preço; tinha numeração ilimitada, continua ilimitada');
  assert.equal(l.find((v) => v.s === '9').o, 3, 'saldo livre das numerações antigas fica no tamanho 9');
  const { rows: [c] } = await db.query('SELECT c.slug FROM sports.products p JOIN sports.categories c ON c.id = p.category_id WHERE p.id = $1', [luva]);
  assert.equal(c.slug, 'acessorios');
  const { rows: [velhas] } = await db.query("SELECT count(*)::int n FROM sports.variants WHERE product_id = $1 AND NOT active AND size_label ~ '^(3|4)'", [luva]);
  assert.equal(velhas.n, 15, 'numerações 32–46 desativadas, não apagadas');

  assert.equal((await ativos(db, chuteira)).length, 15);
  const { rows: [cc] } = await db.query('SELECT c.slug FROM sports.products p JOIN sports.categories c ON c.id = p.category_id WHERE p.id = $1', [chuteira]);
  assert.equal(cc.slug, 'campo');
});
