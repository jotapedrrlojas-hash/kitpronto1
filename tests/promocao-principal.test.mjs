import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

const dir = new URL('../db/migrations/', import.meta.url);
async function setup(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec("create role anon; create role authenticated; create schema auth; create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;");
  for (const nome of (await readdir(dir)).filter((n) => n.endsWith('.sql') && n < '044').sort()) await db.exec(await readFile(new URL(nome, dir), 'utf8'));
  await db.exec(`INSERT INTO sports.categories (slug, name, department) VALUES ('campo', 'Campo', 'chuteiras'), ('society', 'Society', 'chuteiras') ON CONFLICT (slug) DO NOTHING`);
  const admin = randomUUID();
  await db.query("INSERT INTO sports.admins (subject_id, role) VALUES ($1, 'marketing')", [admin]);
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [admin]);
  const add = async (slug, nome, cat, preco) => {
    const { rows: [p] } = await db.query(`INSERT INTO sports.products (category_id, slug, name, published_at) VALUES ((SELECT id FROM sports.categories WHERE slug = $1), $2, $3, now()) RETURNING id`, [cat, slug, nome]);
    await db.query(`INSERT INTO sports.variants (product_id, sku, size_label, color_label, price_cents, unlimited_stock) VALUES ($1, $2, '40', 'Preta', $3, true)`, [p.id, slug + '-40', preco]);
  };
  await add('campo-a', 'Chuteira Campo A', 'campo', 20000);
  await add('campo-b', 'Chuteira Campo B', 'campo', 15000);
  await add('society-brinde', 'Chuteira Society Brinde Nike', 'society', 9900);
  const campanha = async (acao, dados) => (await db.query('SELECT public.sc_campanha($1, $2::jsonb) r', [acao, JSON.stringify(dados)])).rows[0].r;
  const carrinho = async (linhas) => (await db.query('SELECT sports.campaign_benefits($1::jsonb) r', [JSON.stringify(linhas.map(([sku, quantity]) => ({ sku, quantity }))) ])).rows[0].r;
  return { db, campanha, carrinho };
}
const regra = (extra = {}) => ({ nome: 'Leve 2 ganhe Society', beneficio: 'gift', escopo: 'products', produtos: ['campo-a', 'campo-b'], qtd_minima: 2, minimo: 30000,
  brinde_sku: 'society-brinde-40', inicio: new Date(Date.now() - 3600e3).toISOString(), fim: new Date(Date.now() + 86400e3).toISOString(), ...extra });

test('Promoção principal: uma só, nome curto do brinde, "falta" no carrinho e brinde a R$ 0 ao atingir a regra', async (t) => {
  const { db, campanha, carrinho } = await setup(t);
  const { id } = await campanha('criar', regra({ principal: true, brinde_rotulo: 'a Society' }));
  const { id: outra } = await campanha('criar', regra({ nome: 'Outra principal', principal: true }));
  let lista = await campanha('listar', {});
  assert.deepEqual(lista.filter((c) => c.principal).map((c) => c.id), [outra], 'criar outra principal tira a anterior');
  await campanha('principal', { id });
  await campanha('desativar', { id: outra });
  lista = await campanha('listar', {});
  assert.deepEqual(lista.filter((c) => c.principal).map((c) => c.id), [id]);
  assert.equal(lista.find((c) => c.id === id).brinde_rotulo, 'a Society');
  const { rows: promo } = await db.query('SELECT id, featured, gift_label FROM sports.public_campaign_promo WHERE featured');
  assert.deepEqual(promo, [{ id, featured: true, gift_label: 'a Society' }]);

  // 1 item participante: falta 1 item (e R$ 100); nada de brinde.
  let r = await carrinho([['campo-a-40', 1]]);
  assert.equal(r.gifts.length, 0);
  assert.equal(r.hints[0].featured, true);
  assert.equal(r.hints[0].gift, 'a Society');
  assert.equal(r.hints[0].missing_quantity, 1);
  assert.equal(r.hints[0].missing_cents, 10000);
  assert.equal(r.hints[0].quantity, 1);
  // Produto fora da regra não conta.
  r = await carrinho([['campo-a-40', 1], ['society-brinde-40', 1]]);
  assert.equal(r.gifts.length, 0, 'o próprio brinde no carrinho não dispara outro');
  // Regra atingida: brinde entra (o preço zero é do pedido; aqui só o item).
  r = await carrinho([['campo-a-40', 1], ['campo-b-40', 1]]);
  assert.equal(r.gifts.length, 1);
  assert.equal(r.gifts[0].sku, 'society-brinde-40');
  assert.equal(r.gifts[0].gift, 'a Society');
  assert.equal(r.gifts[0].featured, true);

  await assert.rejects(campanha('rotulo', { id, brinde_rotulo: 'x' }), /2 a 40/);
  await campanha('rotulo', { id, brinde_rotulo: '' });
  r = await carrinho([['campo-a-40', 1]]);
  assert.equal(r.hints[0].gift, 'Chuteira Society Brinde Nike', 'sem nome curto, vale o nome do produto');
  await campanha('principal_remover', { id });
  assert.equal((await db.query('SELECT count(*)::int n FROM sports.campaigns WHERE featured')).rows[0].n, 0);
  // Departamento Camisas (042) aceito nas campanhas.
  await campanha('criar', regra({ nome: 'Camisas', escopo: 'department', alvo: 'camisas', produtos: [] }));
});
