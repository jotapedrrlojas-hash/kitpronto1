import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { vitrineRepository, normalizeHome, defaultHome, parseReviewForm, safeHref, isLive } from '../server/vitrine-data.mjs';

async function setup(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec("create role anon; create role authenticated; create schema auth; create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;");
  const dir = new URL('../db/migrations/', import.meta.url);
  for (const nome of (await readdir(dir)).filter((s) => s.endsWith('.sql')).sort()) await db.exec(await readFile(new URL(nome, dir), 'utf8'));
  await db.exec(`
    INSERT INTO sports.categories (slug, name) VALUES ('campo', 'Campo'), ('futsal', 'Futsal');
    INSERT INTO sports.products (category_id, name, slug, published_at) SELECT id, 'Chuteira Campo', 'chuteira-campo', now() - interval '1 day' FROM sports.categories WHERE slug = 'campo';
    INSERT INTO sports.products (category_id, name, slug, published_at) SELECT id, 'Chuteira Futsal', 'chuteira-futsal', now() - interval '1 day' FROM sports.categories WHERE slug = 'futsal';
    INSERT INTO sports.variants (product_id, sku, size_label, color_label, price_cents, active, unlimited_stock)
      SELECT id, slug || '-40', '40', 'Preta', 20000, true, true FROM sports.products;`);
  const marketing = randomUUID(), atendimento = randomUUID(), estoque = randomUUID();
  await db.query("INSERT INTO sports.admins (subject_id, role) VALUES ($1, 'marketing'), ($2, 'atendimento'), ($3, 'estoque')", [marketing, atendimento, estoque]);
  const as = (fn) => async (acao, dados = {}, who = marketing) => {
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [who]);
    await db.exec('set role authenticated');
    try { return (await db.query(`select public.${fn}($1, $2::jsonb) as r`, [acao, JSON.stringify(dados)])).rows[0].r; }
    finally { await db.exec('reset role'); }
  };
  return { db, marketing, atendimento, estoque, avaliacao: as('sc_avaliacao'), home: as('sc_home'), promocao: as('sc_promocao') };
}

test('reviews: role check, manual entry needs authorization, only approved reviews are public', async (t) => {
  const { db, atendimento, estoque, avaliacao } = await setup(t);
  const repo = vitrineRepository(db, { log: () => {} });
  await assert.rejects(avaliacao('painel', {}, estoque), { code: '42501' });
  const base = { produto: 'chuteira-campo', nome: 'Carlos M.', nota: '5', titulo: 'Ótima', comentario: 'Encaixe perfeito no pé, recomendo.' };
  await assert.rejects(avaliacao('criar', base), /autorização/);
  await assert.rejects(avaliacao('criar', { ...base, nota: '6', autorizacao: 'WhatsApp, autorizou' }), /1 a 5/);
  await assert.rejects(avaliacao('criar', { ...base, fotos: ['outra-pasta/x.webp'], autorizacao: 'WhatsApp, autorizou' }), /avaliacoes\//);
  const { id } = await avaliacao('criar', { ...base, autorizacao: 'WhatsApp em 02/12, cliente autorizou' }, atendimento);
  assert.equal((await repo.reviews('chuteira-campo')).count, 0, 'pending review is not public');
  await avaliacao('moderar', { id, status: 'approved' }, atendimento);
  await avaliacao('criar', { ...base, nome: 'Ana', nota: '3', comentario: 'Boa, mas a forma é estreita.', status: 'approved', autorizacao: 'E-mail, autorizou' });
  const r = await repo.reviews('chuteira-campo', 'menor');
  assert.equal(r.count, 2);
  assert.equal(r.avg, 4);
  assert.deepEqual(r.dist, [1, 0, 1, 0, 0]);
  assert.equal(r.items[0].rating, 3, 'sorted lowest first');
  assert.deepEqual(await repo.ratings(['chuteira-campo', 'chuteira-futsal']), { 'chuteira-campo': { avg: 4, count: 2 } });
  await avaliacao('moderar', { id, status: 'hidden' });
  assert.equal((await repo.reviews('chuteira-campo')).count, 1, 'hidden review leaves the store');
  const painel = await avaliacao('painel');
  assert.equal(painel.total, 2);
  assert.equal(painel.produtos_sem_avaliacao, 1);
  const lista = await avaliacao('listar', { status: 'hidden' });
  assert.equal(lista.length, 1);
  assert.equal(lista[0].autorizacao, 'WhatsApp em 02/12, cliente autorizou');
  await assert.rejects(avaliacao('remover', { id }, atendimento), { code: '42501' }, 'support cannot delete');
  const gerente = randomUUID();
  await db.query("INSERT INTO sports.admins (subject_id, role) VALUES ($1, 'gerente')", [gerente]);
  await avaliacao('remover', { id }, gerente);
  const { rows } = await db.query("SELECT count(*)::int n FROM sports.admin_audit WHERE action LIKE 'avaliacao.%'");
  assert.ok(rows[0].n >= 4, 'moderation is audited');
});

test('reviews sent on the site arrive pending; verified only with a real paid order', async (t) => {
  const { db } = await setup(t);
  const repo = vitrineRepository(db, { log: () => {} });
  const { review, errors } = parseReviewForm({ nome: 'Lu', nota: '4', comentario: 'Muito confortável no society.', aceite: 'on' });
  assert.deepEqual(errors, []);
  assert.deepEqual(await repo.submitReview('chuteira-campo', review), { ok: true, verified: false });
  assert.deepEqual(await repo.submitReview('chuteira-campo', { ...review, pedido: '123', email: 'a@b.co' }), { error: 'pedido' });
  assert.deepEqual(await repo.submitReview('nao-existe', review), { error: 'produto' });
  const { rows: [r] } = await db.query('SELECT status, verified_purchase, source FROM sports.product_reviews');
  assert.deepEqual(r, { status: 'pending', verified_purchase: false, source: 'site' });
  assert.ok(parseReviewForm({ nome: 'X', nota: '9', comentario: 'curto' }).errors.length >= 3);
});

test('promotions apply the sale price during the period and restore it afterwards', async (t) => {
  const { db, promocao } = await setup(t);
  const price = async () => (await db.query("SELECT sale_price_cents FROM sports.variants WHERE sku = 'chuteira-campo-40'")).rows[0].sale_price_cents;
  await assert.rejects(promocao('criar', { nome: 'Black', percentual: '95', inicio: new Date().toISOString(), fim: new Date(Date.now() + 864e5).toISOString(), categoria: 'campo' }), /1 a 90/);
  await assert.rejects(promocao('criar', { nome: 'Datas', percentual: '10', inicio: new Date().toISOString(), fim: new Date(Date.now() - 864e5).toISOString(), categoria: 'campo' }), /data final/);
  const { id } = await promocao('criar', { nome: 'Semana do Campo', percentual: '20', inicio: new Date(Date.now() - 6e4).toISOString(), fim: new Date(Date.now() + 864e5).toISOString(), categoria: 'campo' });
  await promocao('listar');
  assert.equal(await price(), 16000);
  const repo = vitrineRepository(db, { log: () => {} });
  const promos = await repo.promotions(['chuteira-campo', 'chuteira-futsal']);
  assert.equal(promos['chuteira-campo'].name, 'Semana do Campo');
  assert.equal(promos['chuteira-futsal'], undefined);
  const [p] = await promocao('listar');
  assert.equal(p.situacao, 'Em andamento');
  assert.equal(p.variantes_com_preco, 1);
  await promocao('desativar', { id });
  assert.equal(await price(), null, 'original price is back');
});

test('home editor: draft with expiring preview, publish, and sanitized config', async (t) => {
  const { db, home, estoque } = await setup(t);
  const repo = vitrineRepository(db, { log: () => {} });
  await assert.rejects(home('obter', {}, estoque), { code: '42501' });
  assert.deepEqual(await repo.home(), defaultHome(), 'default before anything is published');
  const inicial = await home('obter');
  const config = { ...defaultHome(), banners: [{ active: true, title: 'Nova coleção', subtitle: 'Teste', cta1: { label: 'Ver', href: 'https://malicioso.example/' }, image_desktop: 'banners/a.webp' }] };
  await assert.rejects(home('salvar_rascunho', { config, revisao: inicial.revisao + 5 }), /outra pessoa/);
  const salvo = await home('salvar_rascunho', { config, revisao: inicial.revisao });
  const previa = await repo.preview(salvo.previa);
  assert.equal(previa.banners[0].title, 'Nova coleção');
  assert.equal(previa.banners[0].cta1.href, '/catalogo', 'external link is replaced');
  assert.equal((await repo.home()).banners[0].title, 'SEU PRÓXIMO JOGO COMEÇA AQUI.', 'store unchanged before publishing');
  assert.equal(await repo.preview(randomUUID()), null);
  await home('publicar', { revisao: salvo.revisao });
  assert.equal((await repo.home()).banners[0].title, 'Nova coleção');
  assert.equal(normalizeHome({ banners: Array.from({ length: 6 }, (_, i) => ({ title: 'B' + i })) }).banners.length, 4);
  assert.equal(normalizeHome({ banners: [{ title: 'x', image_desktop: '../segredo' }] }).banners[0].image_desktop, '');
  assert.equal(safeHref('//evil.example'), '/catalogo');
  assert.equal(safeHref('/catalogo?categoria=campo'), '/catalogo?categoria=campo');
});

test('storefront keeps working with default content when migration 017 is missing', async () => {
  const fake = { query: async () => { throw Object.assign(new Error('relation does not exist'), { code: '42P01' }); } };
  const repo = vitrineRepository(fake, { log: () => {} });
  assert.deepEqual(await repo.home(), defaultHome());
  assert.equal(await repo.reviews('x'), null);
  assert.deepEqual(await repo.ratings(['x']), {});
});

test('review filters change only the list; the summary always uses every approved review', async (t) => {
  const { db, avaliacao } = await setup(t);
  const repo = vitrineRepository(db, { log: () => {} });
  const base = { produto: 'chuteira-campo', titulo: '', status: 'approved', autorizacao: 'E-mail, autorizou' };
  await avaliacao('criar', { ...base, nome: 'Ana', nota: '5', comentario: 'Excelente, encaixe perfeito.', verificada: true });
  await avaliacao('criar', { ...base, nome: 'Bia', nota: '4', comentario: 'Muito boa para o society.' });
  await avaliacao('criar', { ...base, nome: 'Caio', nota: '2', comentario: 'Forma pequena para o meu pé.' });
  const all = await repo.reviews('chuteira-campo');
  assert.equal(all.recommend, 66, '2 of 3 gave 4-5 stars, rounded down');
  const five = await repo.reviews('chuteira-campo', 'recentes', { stars: 5 });
  assert.equal(five.count, 3);
  assert.deepEqual(five.items.map((r) => r.public_name), ['Ana']);
  const verified = await repo.reviews('chuteira-campo', 'recentes', { verified: true });
  assert.ok(verified.items.every((r) => r.verified_purchase));
  assert.equal(verified.items.length, verified.verified);
});

test('banners: schedule window, internal name and image-only mode survive normalization', () => {
  const now = Date.parse('2026-12-06T12:00:00Z');
  const h = normalizeHome({
    banners: [
      { title: 'Agora', active: true, name: 'Interno', starts_at: '2026-12-01T00:00:00Z', ends_at: '2026-12-31T00:00:00Z', text_visible: false },
      { title: 'Futuro', active: true, starts_at: '2027-01-01T00:00:00Z' },
      { title: 'Vencido', active: true, ends_at: '2026-12-05T00:00:00Z' },
      { title: 'Data ruim', active: true, starts_at: 'amanhã' },
    ],
    promo_banners: [{ title: 'Promo', active: true, starts_at: '2027-01-01T00:00:00Z' }],
  });
  const [agora, futuro, vencido, ruim] = h.banners;
  assert.equal(agora.name, 'Interno');
  assert.equal(agora.text_visible, false);
  assert.equal(agora.starts_at, '2026-12-01T00:00:00.000Z');
  assert.equal(ruim.starts_at, '');
  assert.deepEqual(h.banners.map((b) => isLive(b, now)), [true, false, false, true]);
  assert.equal(isLive(h.promo_banners[0], now), false);
  assert.equal(isLive(futuro, Date.parse('2027-01-02T00:00:00Z')), true);
  assert.equal(isLive(vencido, Date.parse('2026-12-04T00:00:00Z')), true);
});

test('home: section texts, category order, card text and panel cover come from the published config', async (t) => {
  const { db } = await setup(t);
  const h = normalizeHome({
    sections: [{ id: 'destaques', active: true, kicker: '  Escolha da semana ', title: 'Os mais pedidos do mês', text: 'x'.repeat(400) }, { id: 'categorias', active: true, title: 'Escolha seu terreno de jogo' }],
    categories: [{ slug: 'premium', active: true, text: 'Seleção da loja' }, { slug: 'kits-escolares', active: true, text: 'Da creche ao 9º ano', image_key: 'banners/capa-kits.webp' }],
  });
  const destaques = h.sections.find((s) => s.id === 'destaques');
  assert.equal(destaques.kicker, 'Escolha da semana');
  assert.equal(destaques.text.length, 280);
  assert.deepEqual(h.categories.slice(0, 2).map((c) => c.slug), ['premium', 'kits-escolares'], 'panel order is kept');
  assert.equal(h.categories[0].text, 'Seleção da loja');
  assert.equal(normalizeHome({ categories: [{ slug: 'kits-escolares', image_key: '../x' }] }).categories.find((c) => c.slug === 'kits-escolares').image_key, '');

  await db.query('update sports.home_settings set published = $1::jsonb', [JSON.stringify(h)]);
  await db.exec(`INSERT INTO sports.products (category_id, name, slug, published_at) SELECT id, 'Kit Completo', 'kit-completo', now() - interval '2 days' FROM sports.categories WHERE slug = 'kits-escolares';
    INSERT INTO sports.variants (product_id, sku, size_label, color_label, price_cents, active, unlimited_stock)
      SELECT id, 'kit-completo-inf', 'Educação Infantil', 'Única', 14900, true, true FROM sports.products WHERE slug = 'kit-completo';`);
  const { default: express } = await import('express');
  const { createStorefront } = await import('../server/storefront.mjs');
  const server = express().use(createStorefront({ db, productMediaBaseUrl: 'https://midia.example.test/produtos/' })).listen(0);
  t.after(() => server.close());
  const html = await (await fetch(`http://127.0.0.1:${server.address().port}/`)).text();
  assert.match(html, /<p class="kicker">Escolha da semana<\/p><h2 id="[^"]+">Os mais pedidos do mês<\/h2><p class="sec-lede">x{280}<\/p>/);
  assert.match(html, /Escolha seu terreno <span>de jogo<\/span>/);
  const tiles = [...html.matchAll(/class="cat cat--([a-z-]+)"/g)].map((m) => m[1]);
  assert.deepEqual(tiles.slice(0, 1), ['kits-escolares']);
  assert.match(html, /<small>Da creche ao 9º ano<\/small><b>Kits escolares<\/b>/);
  assert.match(html, /class="cat-photo"[^>]*src="\/img\/\d+\/banners\/capa-kits\.webp"|src="\/img\/\d+\/banners\/capa-kits\.webp"[^>]*class="cat-photo"/);
});

test('home: banner com título de uma ou duas palavras não derruba a página inicial', async (t) => {
  const { db } = await setup(t);
  const { default: express } = await import('express');
  const { createStorefront } = await import('../server/storefront.mjs');
  for (const [title, esperado] of [['Promoção', /hero-title"><span>Promoção<\/span><\/h1>/], ['Nova <coleção>', /hero-title"><span>Nova &lt;coleção&gt;<\/span><\/h1>/], ['Entre em campo', /hero-title">Entre <span>em campo<\/span><\/h1>/]]) {
    await db.query('update sports.home_settings set published = $1::jsonb', [JSON.stringify(normalizeHome({ banners: [{ active: true, title }] }))]);
    const server = express().use(createStorefront({ db, productMediaBaseUrl: 'https://midia.example.test/produtos/' })).listen(0);
    t.after(() => server.close());
    const r = await fetch(`http://127.0.0.1:${server.address().port}/`);
    assert.equal(r.status, 200, title);
    assert.match(await r.text(), esperado);
  }
});

test('canal do WhatsApp: só link oficial de canal, some sem link e aparece no rodapé e depois do cadastro', async (t) => {
  const { canalWhatsapp, CANAL_PADRAO } = await import('../admin-web/canal-whatsapp.mjs');
  const url = 'https://whatsapp.com/channel/0029VaTeste1234567890ab';
  for (const ok of [url, url + '?utm=x', ' www.whatsapp.com/channel/0029VaTeste1234567890ab/ ']) assert.equal(canalWhatsapp(ok), url);
  for (const ruim of ['', null, 5, 'https://chat.whatsapp.com/ABCDEFGHIJKL', 'https://wa.me/5511999999999', 'https://whatsapp.com.golpe.com/channel/0029VaTeste1234567890ab', 'javascript:alert(1)//whatsapp.com/channel/0029VaTeste1234567890ab', url + '"><script>']) assert.equal(canalWhatsapp(ruim), '');
  assert.equal(canalWhatsapp(CANAL_PADRAO), CANAL_PADRAO);
  assert.deepEqual([normalizeHome({ sections: [] }).whats_channel, normalizeHome({ whats_channel: '' }).whats_channel], [CANAL_PADRAO, ''], 'nunca salvo usa o canal da loja; salvo vazio desliga');
  const { db } = await setup(t);
  const { default: express } = await import('express');
  const { createStorefront } = await import('../server/storefront.mjs');
  const abrir = async (canal) => {
    await db.query('update sports.home_settings set published = $1::jsonb', [JSON.stringify({ ...normalizeHome({}), whats_channel: canal })]);
    const server = express().use(createStorefront({ db, productMediaBaseUrl: 'https://midia.example.test/produtos/' })).listen(0);
    t.after(() => server.close());
    return (await fetch(`http://127.0.0.1:${server.address().port}/catalogo`)).text();
  };
  for (const vazio of ['', 'https://chat.whatsapp.com/ABCDEFGHIJKL']) assert.doesNotMatch(await abrir(vazio), /canal-link|<!--canal-|class="lead-canal"/);
  const html = await abrir(url);
  assert.equal(html.split(`href="${url}" target="_blank" rel="noopener"`).length - 1, 2);
  assert.match(html, /class="lead-canal"/);
  const { aplicarCanal, CANAL_MARCADOR } = await import('../server/store-markup.mjs');
  assert.match(aplicarCanal(CANAL_MARCADOR.pedido, url), /after-card--canal.*Entrar no canal/);
  assert.equal(aplicarCanal(CANAL_MARCADOR.pedido, ''), '');
  assert.doesNotMatch(html, /<!--canal-/);
});

test('vitrine v3: vantagens do painel, até 3 cards de coleção, categorias em bolinhas e preço em destaque', async (t) => {
  const { db } = await setup(t);
  const padrao = normalizeHome({ sections: [{ id: 'destaques', active: true }] });
  assert.ok(padrao.perks.some((k) => k.text === 'Devolução em até 7 dias'), 'lista padrão quando o painel ainda não salvou');
  assert.ok(!padrao.perks.some((k) => /7\.000 entregas|Melhor preço|90 dias/.test(k.text)), 'sem números herdados da outra loja');
  const h = normalizeHome({
    perks: [{ icon: 'gift', text: ' Brinde acima de R$ 199 ' }, { icon: '<script>', text: 'Garantia de 90 dias' }, { icon: 'truck', text: '' }, { icon: 'swap', text: 'Trocas', href: 'javascript:alert(1)' }],
    promo_banners: [1, 2, 3, 4].map((n) => ({ active: true, title: 'Coleção ' + n, href: '/catalogo' })),
  });
  assert.deepEqual(h.perks.map((k) => [k.icon, k.text]), [['gift', 'Brinde acima de R$ 199'], ['check', 'Garantia de 90 dias'], ['swap', 'Trocas']]);
  assert.ok(!h.perks[2].href || h.perks[2].href.startsWith('/'), 'link externo/perigoso não passa');
  assert.equal(h.promo_banners.length, 3);
  await db.query('update sports.home_settings set published = $1::jsonb', [JSON.stringify(h)]);
  const { default: express } = await import('express');
  const { createStorefront } = await import('../server/storefront.mjs');
  const server = express().use(createStorefront({ db, productMediaBaseUrl: 'https://midia.example.test/produtos/' })).listen(0);
  t.after(() => server.close());
  const get = async (p) => (await fetch(`http://127.0.0.1:${server.address().port}${p}`)).text();
  const home = await get('/');
  assert.match(home, /class="categories categories--circles/);
  assert.match(home, /data-rail-step="1"/);
  assert.equal((home.match(/class="promo"/g) ?? []).length, 3);
  assert.match(home, /promos--3/);
  const pdp = await get('/produto/chuteira-campo');
  // Brinde é da promoção do painel (regra única): aviso solto de brinde não aparece; as demais vantagens, sim.
  assert.match(pdp, /<ul class="pdp-trust"[^>]*><li><svg[^>]*>.*?<\/svg><span>Garantia de 90 dias<\/span><\/li>/);
  assert.doesNotMatch(pdp, /Brinde acima de R\$ 199/);
  assert.match(pdp, /<span class="price-flag">Melhor preço<\/span><p class="big-price">R\$\s200,00<\/p>/);
});

test('home sem banner ativo e barra do topo com vários avisos girando', async (t) => {
  const { db } = await setup(t);
  // Formato antigo (um texto só) continua valendo como um item.
  assert.deepEqual(normalizeHome({ topbar: { active: true, text: 'Frete grátis', href: '/entrega' } }).topbar.items, [{ icon: 'bolt', text: 'Frete grátis', href: '/entrega' }]);
  const h = normalizeHome({
    banners: [{ active: false, title: 'Desligado' }],
    topbar: { active: true, items: [{ icon: 'truck', text: 'Frete grátis para todo o Brasil', href: '/entrega' }, { icon: 'shield', text: 'Compra 100% segura' }, { icon: 'xss', text: '<b>oi</b>', href: 'https://evil.example' }, { text: '' }] },
  });
  assert.equal(h.topbar.items.length, 3, 'empty item dropped');
  assert.deepEqual(h.topbar.items[2], { icon: 'check', text: '<b>oi</b>', href: '' }, 'unknown icon and external link are cleaned');
  assert.equal(normalizeHome({ banners: [] }).banners.length, 0, 'empty list saved by the panel stays empty');
  assert.equal(normalizeHome({ sections: [] }).banners.length, 1, 'no banner list at all keeps the default');

  await db.query('update sports.home_settings set published = $1::jsonb', [JSON.stringify(h)]);
  const { default: express } = await import('express');
  const { createStorefront } = await import('../server/storefront.mjs');
  const server = express().use(createStorefront({ db })).listen(0);
  t.after(() => server.close());
  const html = await (await fetch(`http://127.0.0.1:${server.address().port}/`)).text();
  assert.doesNotMatch(html, /class="hero/, 'no hero when every banner is off');
  assert.doesNotMatch(html, /SEU PRÓXIMO JOGO/);
  assert.match(html, /<h1 class="visually-hidden">/, 'page keeps one h1');
  assert.match(html, /class="topbar topbar--roll/);
  assert.equal(html.match(/class="topbar[ "]/g).length, 1, 'top bar appears only once');
  assert.match(html, /Compra 100% segura/);
  assert.match(html, /&lt;b&gt;oi&lt;\/b&gt;/);
  assert.match(html, /<ul class="topbar-list" aria-hidden="true">/, 'copy for the loop is hidden from screen readers');
});

// Migração 046: o selo "Compra verificada" só vem de um pedido pago com o produto, nunca de marcação manual.
test('reviews: verified badge only from a paid order with the product (migration 046), reversible', async (t) => {
  const { db, avaliacao } = await setup(t);
  const pedido = async (status, slug) => {
    const { rows: [o] } = await db.query('INSERT INTO sports.orders (status, subtotal_cents, shipping_cents) VALUES ($1, 20000, 0) RETURNING id, order_number', [status]);
    await db.query(`INSERT INTO sports.order_items (order_id, variant_id, sku_snapshot, product_snapshot, size_snapshot, color_snapshot, quantity, unit_price_cents)
      SELECT $1, v.id, v.sku, p.name, '40', 'Preta', 1, 20000 FROM sports.variants v JOIN sports.products p ON p.id = v.product_id WHERE p.slug = $2`, [o.id, slug]);
    return String(o.order_number);
  };
  const pago = await pedido('delivered', 'chuteira-campo');
  const pendente = await pedido('awaiting_payment', 'chuteira-campo');
  const outro = await pedido('confirmed', 'chuteira-futsal');
  const base = { produto: 'chuteira-campo', nome: 'Carlos M.', nota: '5', comentario: 'Chuteira excelente, muito confortável.', autorizacao: 'WhatsApp, autorizou' };
  const selo = async (id) => (await db.query('SELECT verified_purchase v FROM sports.product_reviews WHERE id = $1', [id])).rows[0].v;

  const manual = await avaliacao('criar', { ...base, verificada: true });
  assert.equal(await selo(manual.id), false, 'a caixinha antiga não dá mais o selo');
  await assert.rejects(avaliacao('criar', { ...base, pedido: pendente }), /não está pago/);
  await assert.rejects(avaliacao('criar', { ...base, pedido: outro }), /não está pago ou não tem este produto/);
  const ok = await avaliacao('criar', { ...base, pedido: '#' + pago });
  assert.equal(await selo(ok.id), true);
  await assert.rejects(avaliacao('criar', { ...base, pedido: pago }), /já tem uma avaliação/);
  const lista = await avaliacao('listar');
  assert.equal(String(lista.find((r) => r.id === ok.id).pedido), pago);
  await avaliacao('editar', { ...base, id: ok.id, pedido: '' });
  assert.equal(await selo(ok.id), false, 'tirar o pedido tira o selo');

  // Nem um INSERT direto consegue o selo sem pedido.
  const { rows: [d] } = await db.query(`INSERT INTO sports.product_reviews (product_id, public_name, rating, comment, verified_purchase)
    SELECT id, 'Ana', 5, 'Comentário direto no banco.', true FROM sports.products WHERE slug = 'chuteira-campo' RETURNING id, verified_purchase`);
  assert.equal(d.verified_purchase, false);

  // Reversão: um selo antigo sem pedido (gravado antes da 046) volta.
  await db.exec('ALTER TABLE sports.product_reviews DISABLE TRIGGER selo_compra_verificada');
  await db.query('UPDATE sports.product_reviews SET verified_purchase = true WHERE id = $1', [manual.id]);
  await db.exec('ALTER TABLE sports.product_reviews ENABLE TRIGGER selo_compra_verificada');
  await db.exec(await readFile(new URL('../db/migrations/046_selo_compra_verificada.sql', import.meta.url), 'utf8'));
  assert.equal(await selo(manual.id), false);
  await db.exec(await readFile(new URL('../db/reverter/046_selo_compra_verificada_down.sql', import.meta.url), 'utf8'));
  assert.equal(await selo(manual.id), true);
  const voltou = await avaliacao('criar', { ...base, nome: 'Bia', verificada: true });
  assert.equal(await selo(voltou.id), true, 'função antiga restaurada');
});
