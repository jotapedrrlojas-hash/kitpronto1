// Evolução comercial (migração 020): menu por departamento, coleção Premium, brindes e descontos no carrinho.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';
import { createStorefront } from '../server/storefront.mjs';
import { createParadiseClient, createParadiseWebhook } from '../server/paradise.mjs';
import { createLojaCheckout } from '../server/loja-checkout.mjs';
import { merchRepository } from '../server/catalogo-comercial.mjs';
import { normalizeHome, HOME_SECTIONS } from '../server/vitrine-data.mjs';
// Lógica herdada da SportsChuteiras, testada com os dados de chuteira que as migrações antigas semeiam:
// aplica até a 062. A 063 (Kit Pronto) apaga essas categorias e tem testes próprios (tests/kitpronto-catalogo.test.mjs).
const LOJA_NOVA = '063';

const origin = 'https://loja.example.test';
const token = 'w'.repeat(40);
const cpf = '529.982.247-25';
const mig = new URL('../db/migrations/', import.meta.url);

function fakeParadise() {
  const charges = new Map();
  const calls = [];
  let next = 500;
  const fetchImpl = async (url, options) => {
    const u = new URL(url);
    calls.push({ path: u.pathname, body: options.body ? JSON.parse(options.body) : null });
    if (u.pathname === '/api/v1/transaction') {
      const body = JSON.parse(options.body);
      const id = next++;
      charges.set(body.reference, { id, external_id: body.reference, status: 'pending', amount: body.amount, updated_at: '2026-12-06 10:00:00' });
      return { ok: true, status: 200, json: async () => ({ status: 'success', transaction_id: id, id: body.reference, qr_code: '00020126PIX' + id, qr_code_base64: 'data:image/png;base64,iVBORw0KGgo=', amount: body.amount, expires_at: '2026-12-06 23:59:00' }) };
    }
    if (u.pathname === '/api/v1/query') {
      const row = charges.get(u.searchParams.get('external_id'));
      return { ok: true, status: 200, json: async () => (row ? [{ ...row }] : []) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  return { charges, calls, fetchImpl };
}

async function setup(t) {
  const db = new PGlite();
  await db.exec("create role anon; create role authenticated; create schema auth; create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;");
  for (const n of (await readdir(mig)).filter((s) => s.endsWith('.sql') && s < LOJA_NOVA).sort()) await db.exec(await readFile(new URL(n, mig), 'utf8'));
  await db.exec(`
    INSERT INTO sports.categories (slug, name) VALUES ('campo', 'Campo'), ('futsal', 'Futsal');
    INSERT INTO sports.products (category_id, slug, name, published_at)
      SELECT id, 'chuteira-campo', 'Chuteira Campo Pro', now() - interval '2 day' FROM sports.categories WHERE slug = 'campo';
    INSERT INTO sports.products (category_id, slug, name, published_at)
      SELECT id, 'chuteira-futsal', 'Chuteira Futsal Max', now() - interval '1 day' FROM sports.categories WHERE slug = 'futsal';
    INSERT INTO sports.products (category_id, slug, name, published_at)
      SELECT id, 'garrafa-sport', 'Garrafa Sport 750 ml', now() - interval '1 day' FROM sports.categories WHERE slug = 'garrafas-hidratacao';
    INSERT INTO sports.variants (product_id, sku, size_label, color_label, price_cents, unlimited_stock)
      SELECT id, 'SC-' || slug || '-40', '40', 'Preta', 20000, true FROM sports.products WHERE slug LIKE 'chuteira-%';
    INSERT INTO sports.variants (product_id, sku, size_label, color_label, price_cents, unlimited_stock)
      SELECT id, 'SC-garrafa', 'Único', 'Azul', 5900, false FROM sports.products WHERE slug = 'garrafa-sport';
    INSERT INTO sports.inventory (variant_id, on_hand) SELECT id, 1 FROM sports.variants WHERE sku = 'SC-garrafa';
    INSERT INTO sports.coupons (code, kind, value, min_subtotal_cents) VALUES ('DEZ', 'percent', 10, 0);`);
  const marketing = randomUUID(), estoque = randomUUID();
  await db.query("INSERT INTO sports.admins (subject_id, role) VALUES ($1, 'marketing'), ($2, 'estoque')", [marketing, estoque]);
  const as = (fn) => async (acao, dados = {}, who = marketing) => {
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [who]);
    await db.exec('set role authenticated');
    try { return (await db.query(`select public.${fn}($1, $2::jsonb) as r`, [acao, JSON.stringify(dados)])).rows[0].r; }
    finally { await db.exec('reset role'); }
  };
  const paradise = fakeParadise();
  const client = createParadiseClient({ apiKey: 'k'.repeat(40), baseUrl: 'https://gateway.example.test', storeId: '1', fetchImpl: paradise.fetchImpl });
  let clock = new Date('2026-12-06T13:05:00.000Z');
  let loja;
  const app = express();
  app.use(createParadiseWebhook({ client, token, onVerifiedCharge: (c, id) => loja.applyVerifiedCharge(c, id) }));
  const viaCep = async () => ({ ok: true, json: async () => ({ erro: 'true' }) });
  app.use(createStorefront({ db, checkout: ({ render }) => (loja = createLojaCheckout({
    db, gateways: { paradise: { client, webhookToken: token } }, origin, render, fetchImpl: viaCep, now: () => clock, log: () => {} })) }));
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const jar = new Map();
  const request = async (path, { method = 'GET', form } = {}) => {
    const res = await fetch(base + path, { method, redirect: 'manual',
      headers: { ...(jar.size ? { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') } : {}), ...(form ? { 'content-type': 'application/x-www-form-urlencoded', origin } : {}) },
      body: form ? new URLSearchParams(form).toString() : undefined });
    for (const c of res.headers.getSetCookie()) { const [k, v] = c.split(';')[0].split('='); if (/Max-Age=0/.test(c)) jar.delete(k); else jar.set(k, v); }
    return { res, html: await res.text() };
  };
  t.after(async () => { server.close(); await db.close(); });
  return { db, marketing, estoque, vitrine: as('sc_catalogo_vitrine'), campanha: as('sc_campanha'), paradise, request, jar, setClock: (d) => { clock = d; } };
}

const buyerFor = (html, extra = {}) => ({ tentativa: /name="tentativa" value="([^"]+)"/.exec(html)[1], validade: /name="validade" value="([^"]+)"/.exec(html)[1],
  nome: 'Cliente Teste', email: 'c@example.test', telefone: '11900000000', cpf, cep: '01001000', rua: 'Rua A', numero: '10', bairro: 'Centro',
  cidade: 'São Paulo', uf: 'SP', aceite: 'on', frete: 'gratis', ...extra });
const periodo = () => ({ inicio: new Date(Date.now() - 3600e3).toISOString(), fim: new Date(Date.now() + 7 * 864e5).toISOString() });

test('migration 020 runs twice, and the menu hides empty or hidden categories', async (t) => {
  const s = await setup(t);
  await s.db.exec(await readFile(new URL('020_catalogo_comercial.sql', mig), 'utf8'));
  const merch = merchRepository(s.db, { log: () => {}, ttl: 0 });
  const menu = await merch.menu();
  assert.equal(menu.ready, true);
  assert.deepEqual(menu.departments.map((d) => d.key), ['chuteiras', 'garrafas'], 'only departments with published products');
  assert.deepEqual(menu.departments[0].categories.map((c) => c.slug), ['campo', 'futsal'], 'empty Infantil stays hidden');
  assert.deepEqual(menu.collections.map((c) => c.slug).includes('premium'), false, 'empty Premium stays hidden');

  await assert.rejects(s.vitrine('categoria_salvar', { slug: 'campo', visivel: false }, s.estoque), { code: '42501' }, 'stock role is read-only');
  await s.vitrine('categoria_salvar', { slug: 'futsal', visivel: false, nome_menu: 'Futsal indoor' });
  merch.invalidate?.();
  const after = await merchRepository(s.db, { log: () => {}, ttl: 0 }).menu();
  assert.deepEqual(after.departments[0].categories.map((c) => c.slug), ['campo']);

  const home = await s.request('/');
  assert.match(home.html, /class="nav-group/);
  assert.match(home.html, /href="\/catalogo\?departamento=garrafas"/);
  assert.doesNotMatch(home.html, /departamento=bolas/, 'no link to the empty Bolas department');
  assert.match(home.html, /id="gear-title">Garrafas e Hidratação/, 'gear shelf is named after what it really shows');
});

test('Premium collection reuses the product (no duplicate) and gets its own page', async (t) => {
  const s = await setup(t);
  await assert.rejects(s.vitrine('colecao_adicionar', { slug: 'premium', produtos: ['chuteira-campo'] }, s.estoque), { code: '42501' });
  await assert.rejects(s.vitrine('colecao_adicionar', { slug: 'ofertas', produtos: ['chuteira-campo'] }), /automaticamente/);
  await assert.rejects(s.vitrine('colecao_adicionar', { slug: 'premium', produtos: ['nao-existe'] }), /não foi encontrado/);
  await s.vitrine('colecao_adicionar', { slug: 'premium', produtos: ['chuteira-campo'] });
  await s.vitrine('colecao_adicionar', { slug: 'premium', produtos: ['chuteira-campo'] });
  assert.equal((await s.db.query('SELECT count(*)::int n FROM sports.products')).rows[0].n, 3, 'no product copy');
  assert.equal((await s.vitrine('colecao_produtos', { slug: 'premium' })).length, 1);

  const page = await s.request('/colecao/premium');
  assert.equal(page.res.status, 200);
  assert.match(page.html, /catalog-hero--premium/);
  assert.match(page.html, /Chuteira Campo Pro/);
  assert.doesNotMatch(page.html, /Chuteira Futsal Max/);
  assert.match((await s.request('/catalogo?categoria=campo')).html, /Chuteira Campo Pro/, 'still in its own category');
  assert.match((await s.request('/produto/chuteira-campo')).html, /badge--premium/);
  assert.match((await s.request('/')).html, /premium-band/, 'home shows the Premium shelf');
  assert.equal((await s.request('/colecao/nao-existe')).res.status, 404);

  await s.vitrine('colecao_remover', { slug: 'premium', produtos: ['chuteira-campo'] });
  assert.doesNotMatch((await s.request('/')).html, /premium-band/, 'empty collection disappears');
});

test('gift needs stock, leaves when the condition fails, and is reserved and consumed with the order', async (t) => {
  const s = await setup(t);
  await assert.rejects(s.campanha('criar', { nome: 'Sem brinde', beneficio: 'gift', escopo: 'department', alvo: 'chuteiras', ...periodo() }), /SKU do brinde/);
  await s.campanha('criar', { nome: 'Chuteira + garrafa', chamada: 'Compre uma chuteira e ganhe uma garrafa', beneficio: 'gift', brinde_sku: 'SC-garrafa', escopo: 'department', alvo: 'chuteiras', ...periodo() });
  const merch = merchRepository(s.db, { log: () => {}, ttl: 0 });

  const withShoe = await merch.cartBenefits(new Map([['SC-chuteira-campo-40', 1]]));
  assert.equal(withShoe.gifts.length, 1);
  assert.equal(withShoe.gifts[0].sku, 'SC-garrafa');
  assert.equal((await merch.cartBenefits(new Map([['SC-garrafa', 1]]))).gifts.length, 0, 'buying only the bottle gives nothing');

  const pdp = (await s.request('/produto/chuteira-campo')).html;
  assert.match(pdp, /offer-card--gift/);
  assert.match(pdp, /Ganhe um brinde/, 'department-only gift is not called "toda compra"');
  // Regra única: a loja descreve a regra pelos campos da campanha (admin-web/regra-promocao.mjs); o texto livre é só o título.
  const regra = /Na compra de 1 chuteira, ganhe Garrafa/;
  assert.match(pdp, regra);
  assert.doesNotMatch(pdp, /<p>Compre uma chuteira e ganhe uma garrafa<\/p>/, 'o texto livre não substitui a regra');
  const home = (await s.request('/')).html;
  assert.match(home, /Compre uma chuteira e ganhe uma garrafa/, 'título da campanha na vitrine');
  assert.match(home, regra);

  // Carrinho: brinde aparece; tirando a chuteira, some.
  await s.request('/carrinho/adicionar', { method: 'POST', form: { slug: 'chuteira-campo', variante: '40|Preta' } });
  const cart = await s.request('/carrinho');
  assert.match(cart.html, /Brinde da promoção Chuteira \+ garrafa/);
  assert.match(cart.html, /Garrafa Sport 750 ml/);

  // Pedido: brinde a R$ 0, reservado; cobrança só da chuteira.
  const done = await s.request('/finalizar', { method: 'POST', form: buyerFor((await s.request('/finalizar')).html) });
  assert.equal(done.res.status, 303);
  const orderId = done.res.headers.get('location').split('/').pop();
  const { rows: items } = await s.db.query('SELECT sku_snapshot, unit_price_cents, is_gift FROM sports.order_items WHERE order_id = $1 ORDER BY is_gift', [orderId]);
  assert.deepEqual(items.map((i) => [i.sku_snapshot, i.unit_price_cents, i.is_gift]), [['SC-chuteira-campo-40', 20000, false], ['SC-garrafa', 0, true]]);
  assert.equal(s.paradise.calls.find((c) => c.path === '/api/v1/transaction').body.amount, 20000);
  assert.deepEqual((await s.db.query("SELECT on_hand, reserved FROM sports.inventory i JOIN sports.variants v ON v.id = i.variant_id WHERE v.sku = 'SC-garrafa'")).rows[0], { on_hand: 1, reserved: 1 });
  assert.match((await s.request('/pedido/' + orderId)).html, /Grátis/);

  // Último brinde reservado: o próximo carrinho não recebe brinde (sem estoque não se oferece).
  assert.equal((await merch.cartBenefits(new Map([['SC-chuteira-futsal-40', 1]]))).gifts.length, 0);

  // Pagamento confirmado consome o estoque do brinde.
  Object.assign(s.paradise.charges.get(orderId), { status: 'approved', updated_at: '2026-12-06 10:04:00' });
  await s.request('/webhooks/paradise/' + token, { method: 'POST', form: { external_id: orderId } });
  await s.request('/pedido/' + orderId);
  assert.equal((await s.db.query('SELECT status FROM sports.orders WHERE id = $1', [orderId])).rows[0].status, 'confirmed');
  assert.deepEqual((await s.db.query("SELECT on_hand, reserved FROM sports.inventory i JOIN sports.variants v ON v.id = i.variant_id WHERE v.sku = 'SC-garrafa'")).rows[0], { on_hand: 0, reserved: 0 });
  const [listed] = await s.campanha('listar');
  assert.equal(listed.pedidos_pagos, 1);
  assert.equal(listed.brinde_disponivel, 0);
});

test('unpaid order with a gift releases the gift stock when it expires', async (t) => {
  const s = await setup(t);
  await s.campanha('criar', { nome: 'Chuteira + garrafa', beneficio: 'gift', brinde_sku: 'SC-garrafa', escopo: 'all', ...periodo() });
  await s.request('/carrinho/adicionar', { method: 'POST', form: { slug: 'chuteira-futsal', variante: '40|Preta' } });
  const done = await s.request('/finalizar', { method: 'POST', form: buyerFor((await s.request('/finalizar')).html) });
  const orderId = done.res.headers.get('location').split('/').pop();
  await s.db.query("UPDATE sports.payments SET status = 'expired' WHERE order_id = $1", [orderId]);
  await s.db.query("UPDATE sports.order_assembly_requests SET reservation_expires_at = now() - interval '1 minute' WHERE order_id = $1", [orderId]);
  assert.equal((await s.db.query('SELECT sports.expire_unpaid_assembled_order($1) AS ok', [orderId])).rows[0].ok, true);
  assert.deepEqual((await s.db.query("SELECT on_hand, reserved FROM sports.inventory i JOIN sports.variants v ON v.id = i.variant_id WHERE v.sku = 'SC-garrafa'")).rows[0], { on_hand: 1, reserved: 0 });
});

test('cart discount + coupon stack on the server; browser values are ignored', async (t) => {
  const s = await setup(t);
  await assert.rejects(s.campanha('criar', { nome: 'Fixo sem mínimo', beneficio: 'fixed', valor: '3000', escopo: 'all', ...periodo() }), /mínimo da compra/);
  await s.campanha('criar', { nome: 'Futsal 10', beneficio: 'percent', valor: '10', escopo: 'products', produtos: ['chuteira-futsal'], ...periodo() });
  await s.request('/carrinho/adicionar', { method: 'POST', form: { slug: 'chuteira-futsal', variante: '40|Preta' } });
  const cart = await s.request('/carrinho');
  assert.match(cart.html, /Futsal 10<\/dt><dd>− R\$\s?20,00/);
  assert.match(cart.html, /Você economiza <b>R\$\s?20,00/);
  const page = await s.request('/finalizar');
  const done = await s.request('/finalizar', { method: 'POST', form: buyerFor(page.html, { cupom: 'DEZ', desconto: '19999' }) });
  assert.equal(done.res.status, 303);
  const orderId = done.res.headers.get('location').split('/').pop();
  // 200,00 − 10% da promoção (20,00) − 10% do cupom sobre 180,00 (18,00) = 162,00
  assert.deepEqual((await s.db.query('SELECT discount_cents, total_cents FROM sports.orders WHERE id = $1', [orderId])).rows[0], { discount_cents: 3800, total_cents: 16200 });
  assert.equal(s.paradise.calls.find((c) => c.path === '/api/v1/transaction').body.amount, 16200);
  const order = await s.request('/pedido/' + orderId);
  assert.match(order.html, /Futsal 10<\/dt><dd>− R\$\s?20,00/);
  assert.match(order.html, /Desconto do cupom<\/dt><dd>− R\$\s?18,00/);

  // Condição deixa de valer (campanha desativada): carrinho novo não recebe mais o desconto.
  const [c] = await s.campanha('listar');
  await s.campanha('desativar', { id: c.id });
  await s.request('/carrinho/adicionar', { method: 'POST', form: { slug: 'chuteira-futsal', variante: '40|Preta' } });
  assert.doesNotMatch((await s.request('/carrinho')).html, /Futsal 10<\/dt>/);
});

test('home sections: new blocks are inserted next to their neighbours, not at the end', () => {
  const old = { sections: [{ id: 'beneficios', active: true }, { id: 'destaques', active: false }, { id: 'ofertas', active: true }, { id: 'chamada', active: true }] };
  const ids = normalizeHome(old).sections.map((x) => x.id);
  assert.equal(ids.indexOf('premium'), ids.indexOf('destaques') + 1);
  assert.equal(ids.indexOf('promocoes-especiais'), ids.indexOf('ofertas') + 1);
  assert.ok(ids.indexOf('bolas-acessorios') < ids.indexOf('chamada'));
  assert.equal(ids.length, HOME_SECTIONS.length);
  assert.equal(normalizeHome(old).sections.find((x) => x.id === 'destaques').active, false, 'saved choices survive');
});

// Migração 021: combo, importação de avaliações do WhatsApp, contador/urgência e atributos.
const as021 = (s, fn, unary = false) => async (acao, dados = {}, who = s.marketing) => {
  await s.db.query("select set_config('request.jwt.claim.sub', $1, false)", [who]);
  await s.db.exec('set role authenticated');
  try {
    return unary ? (await s.db.query(`select public.${fn}($1::jsonb) as r`, [JSON.stringify(dados)])).rows[0].r
      : (await s.db.query(`select public.${fn}($1, $2::jsonb) as r`, [acao, JSON.stringify(dados)])).rows[0].r;
  } finally { await s.db.exec('reset role'); }
};

test('combo discount needs both groups in the cart and covers both items', async (t) => {
  const s = await setup(t);
  await assert.rejects(s.campanha('criar', { nome: 'Combo inválido', beneficio: 'percent', valor: '10', escopo: 'category', alvo: 'futsal',
    combo_escopo: 'category', combo_alvo: 'futsal', combo_nome: 'uma chuteira', ...periodo() }), /grupo diferente/);
  await s.campanha('criar', { nome: 'Combo Garrafa', beneficio: 'percent', valor: '10', escopo: 'category', alvo: 'futsal',
    combo_escopo: 'department', combo_alvo: 'garrafas', combo_nome: 'uma garrafa', ...periodo() });
  const page = await s.request('/produto/chuteira-futsal');
  assert.match(page.html, /levando também uma garrafa/);
  await s.request('/carrinho/adicionar', { method: 'POST', form: { slug: 'chuteira-futsal', variante: '40|Preta' } });
  let cart = await s.request('/carrinho');
  assert.doesNotMatch(cart.html, /Combo Garrafa<\/dt>/, 'no discount without the combo item');
  assert.match(cart.html, /Adicione uma garrafa para/);
  await s.request('/carrinho/adicionar', { method: 'POST', form: { slug: 'garrafa-sport', variante: 'Único|Azul' } });
  cart = await s.request('/carrinho');
  // 10% de (200,00 + 59,00)
  assert.match(cart.html, /Combo Garrafa<\/dt><dd>− R\$\s?25,90/);
});

test('WhatsApp import is all-or-nothing, needs authorization and never marks verified purchase', async (t) => {
  const s = await setup(t);
  const importar = as021(s, 'sc_avaliacao_importar', true);
  const ok = { produto: 'chuteira-campo', nome: 'João S.', nota: '5', comentario: 'Chegou rápido e serviu certinho.' };
  await assert.rejects(importar('', { itens: [ok], autorizacao: 'curta' }), /autorização/);
  await assert.rejects(importar('', { itens: [ok, { ...ok, produto: 'nao-existe' }], autorizacao: 'Autorizaram pelo WhatsApp' }), /Avaliação 2/);
  assert.equal((await s.db.query("SELECT count(*)::int n FROM sports.product_reviews WHERE source = 'importacao'")).rows[0].n, 0);
  await assert.rejects(importar('', { itens: [ok], autorizacao: 'Autorizaram pelo WhatsApp' }, s.estoque), { code: '42501' });
  const r = await importar('', { itens: [ok, { ...ok, nome: 'Ana P.', nota: '4' }], autorizacao: 'Autorizaram pelo WhatsApp', status: 'approved' });
  assert.deepEqual(r, { importadas: 2, status: 'approved' });
  const rows = (await s.db.query("SELECT verified_purchase, status FROM sports.product_reviews WHERE source = 'importacao'")).rows;
  assert.ok(rows.length === 2 && rows.every((x) => x.verified_purchase === false && x.status === 'approved'));
});

test('countdown, low stock and attributes are validated and shown with real stock', async (t) => {
  const s = await setup(t);
  const conv = as021(s, 'sc_conversao');
  const futuro = new Date(Date.now() + 2 * 864e5).toISOString();
  await assert.rejects(conv('salvar', { config: { countdown: { active: true, title: 'Black', ends_at: '2020-01-01T00:00:00Z' } } }), /futuro/);
  await assert.rejects(conv('salvar', { config: { countdown: { active: true, title: 'Black', ends_at: futuro, href: 'https://evil.example' } } }), /página da loja/);
  await assert.rejects(conv('salvar', { config: { low_stock: { active: true, threshold: 3, text: 'Últimas unidades' } } }), /\{n\}/);
  await conv('salvar', { config: { countdown: { active: true, title: 'Semana do Futsal', ends_at: futuro, href: '/catalogo', places: ['home', 'produto'] },
    low_stock: { active: true, threshold: 3, text: 'Só restam {n}' }, message: { active: true, text: 'Envio no mesmo dia útil' } } });
  const attr = as021(s, 'sc_produto_atributos');
  await assert.rejects(attr('salvar', { slug: 'garrafa-sport', atributos: { cor_secreta: 'x' } }), /desconhecido/);
  await attr('salvar', { slug: 'garrafa-sport', atributos: { capacidade: '750 ml', material: 'Plástico livre de BPA' } });
  const home = await s.request('/');
  assert.match(home.html, /Semana do Futsal/);
  const garrafa = await s.request('/produto/garrafa-sport');
  assert.match(garrafa.html, /<dt>Capacidade<\/dt><dd>750 ml<\/dd>/);
  assert.match(garrafa.html, /Só restam 1/, 'real free stock (1 unit)');
  assert.match(garrafa.html, /Envio no mesmo dia útil/);
  const chuteira = await s.request('/produto/chuteira-campo');
  assert.doesNotMatch(chuteira.html, /Só restam/, 'unlimited stock never shows scarcity');
});

test('migration 020 still runs after 021', async (t) => {
  const s = await setup(t);
  await s.db.exec(await readFile(new URL('020_catalogo_comercial.sql', mig), 'utf8'));
  await s.db.exec(await readFile(new URL('021_experiencia_comercial.sql', mig), 'utf8'));
});

test('"Leve mais, pague menos": opções clicáveis com os preços das campanhas reais, iguais ao carrinho', async (t) => {
  const s = await setup(t);
  const { volumeTotal } = await import('../server/storefront.mjs');
  // R$ 200 cada: 2 pares com R$ 50 off; 3 pares com 25% off (o carrinho usa a maior, nunca soma).
  await s.campanha('criar', { nome: 'Leve 2', beneficio: 'fixed', valor: '5000', minimo: '5001', qtd_minima: '2', escopo: 'all', ...periodo() });
  await s.campanha('criar', { nome: 'Leve 3', beneficio: 'percent', valor: '25', qtd_minima: '3', escopo: 'all', ...periodo() });
  const rules = [{ q: 2, s: 5001, b: 'fixed', v: 5000 }, { q: 3, s: 0, b: 'percent', v: 25 }];
  assert.deepEqual([1, 2, 3, 4].map((n) => volumeTotal(rules, n, 20000)), [20000, 35000, 45000, 60000]);

  const pdp = (await s.request('/produto/chuteira-campo')).html;
  assert.match(pdp, /Leve mais, pague menos/);
  assert.match(pdp, /data-vol-qty="1" aria-pressed="true"><span class="vol-q">1 par<\/span><b data-vol-total>R\$\s200,00<\/b>/);
  assert.match(pdp, /data-vol-qty="2"[^>]*><span class="vol-q">2 pares<\/span><b data-vol-total>R\$\s350,00<\/b><small data-vol-each>R\$\s175,00 cada/);
  assert.match(pdp, /data-vol-qty="3"[^>]*><span class="vol-q">3 pares<\/span><b data-vol-total>R\$\s450,00<\/b><small data-vol-each>R\$\s150,00 cada/);
  assert.match(pdp, /Vale para qualquer combinação de modelos, cores e tamanhos\. O desconto aparece no carrinho\./);
  assert.doesNotMatch(pdp, /Promoções aplicáveis/, 'old long list is gone');

  // O carrinho cobra exatamente o que a opção de 3 pares mostrou.
  await s.request('/carrinho/adicionar', { method: 'POST', form: { slug: 'chuteira-campo', variante: '40|Preta', quantidade: '3' } });
  const benefits = await merchRepository(s.db, { log: () => {}, ttl: 0 }).cartBenefits(new Map([['SC-chuteira-campo-40', 3]]));
  assert.equal(60000 - benefits.discount_cents, 45000);
});
