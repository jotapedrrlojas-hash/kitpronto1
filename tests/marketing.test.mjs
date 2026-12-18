import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';
import { createFunnel, parseFunnelEvent } from '../server/funil.mjs';
import { parseUtm, encodeUtm, decodeUtm, captureUtm, attributionRecorder, UTM_COOKIE, CLICK_COOKIE, parseClick, decodeClick, encodeClick } from '../server/atribuicao.mjs';
import { integrationStatus, reportIntegrations } from '../server/integracoes.mjs';
import { applyPanelPixels, analytics } from '../server/store-config.mjs';

async function setup(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec("create role anon; create role authenticated; create schema auth; create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;");
  const dir = new URL('../db/migrations/', import.meta.url);
  for (const nome of (await readdir(dir)).filter((s) => s.endsWith('.sql')).sort()) await db.exec(await readFile(new URL(nome, dir), 'utf8'));
  const ids = { marketing: randomUUID(), estoque: randomUUID(), atendimento: randomUUID() };
  await db.query("INSERT INTO sports.admins (subject_id, role) VALUES ($1, 'marketing'), ($2, 'estoque'), ($3, 'atendimento')", [ids.marketing, ids.estoque, ids.atendimento]);
  const as = (who) => async (sql, args = []) => {
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [who]);
    await db.exec('set role authenticated');
    try { return (await db.query(sql, args)).rows[0].r; } finally { await db.exec('reset role'); }
  };
  const mk = (who = ids.marketing) => (acao, dados = {}) => as(who)('select public.sc_marketing($1, $2::jsonb) r', [acao, JSON.stringify(dados)]);
  return { db, ids, as, mk };
}

test('utm: parse, normalize, cookie round-trip; no attribution without source and campaign', () => {
  assert.equal(parseUtm({ utm_source: 'meta' }), null);
  assert.deepEqual(parseUtm({ utm_source: ' Meta ', utm_medium: 'CPC', utm_campaign: 'Black-Friday', utm_content: 'Vídeo 1 {{x}}', utm_term: '' }),
    { source: 'meta', medium: 'cpc', campaign: 'black-friday', content: 'Vídeo 1 {{x}}', term: '' });
  const u = parseUtm({ utm_source: 'tiktok', utm_campaign: 'lancamento', utm_content: 'a|b' });
  assert.deepEqual(decodeUtm(encodeUtm(u)), u, 'pipe inside a value survives');
  assert.equal(decodeUtm('lixo'), null);
  assert.equal(parseUtm({ utm_source: 'x'.repeat(300), utm_campaign: 'c' }).source.length, 100);
});

test('utm cookie is set on landing and the order gets the campaign', async (t) => {
  const { db } = await setup(t);
  const app = express().use(captureUtm).get('/', (_q, r) => r.send('ok'));
  const server = app.listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const semUtm = await fetch(base + '/');
  assert.equal(semUtm.headers.get('set-cookie'), null);
  const res = await fetch(base + '/?utm_source=meta&utm_medium=cpc&utm_campaign=black-friday&utm_content=video-1');
  const cookie = res.headers.get('set-cookie');
  assert.match(cookie, new RegExp(`^${UTM_COOKIE}=`));
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Max-Age=2592000/);

  const { rows: [o] } = await db.query("INSERT INTO sports.orders (status, subtotal_cents, shipping_cents) VALUES ('awaiting_payment', 19990, 0) RETURNING id");
  const record = attributionRecorder(db, { log: () => {} });
  const req = { headers: { cookie: cookie.split(';')[0] } };
  assert.equal(await record(o.id, req), true);
  assert.equal(await record(o.id, { headers: {} }), false, 'no campaign, nothing recorded');
  const { rows: [a] } = await db.query('SELECT utm_source, utm_medium, utm_campaign, utm_content, utm_term FROM sports.order_attribution WHERE order_id = $1', [o.id]);
  assert.deepEqual(a, { utm_source: 'meta', utm_medium: 'cpc', utm_campaign: 'black-friday', utm_content: 'video-1', utm_term: null });
});

test('ad click: ad id and click ids are kept with the click time and recorded with the order (migration 050)', async (t) => {
  const { db } = await setup(t);
  assert.equal(parseClick({}), null);
  assert.deepEqual(parseClick({ ttclid: 'E.C.P.abc', utm_id: '1790001', fbclid: 'bad id!' }, 5), { t: 5, ad: '1790001', tt: 'E.C.P.abc' });
  assert.deepEqual(parseClick({ utm_source: 'tiktok', utm_campaign: 'x', utm_id: '__CID__' }, 7), { t: 7 }, 'unfilled macro is ignored');
  assert.deepEqual(decodeClick(encodeClick({ t: 9, ad: '12', g: 'Cj0K' })), { t: 9, ad: '12', g: 'Cj0K' });
  assert.equal(decodeClick('ad=1'), null);

  const app = express().use(captureUtm).get('/', (_q, r) => r.send('ok'));
  const server = app.listen(0);
  t.after(() => server.close());
  const res = await fetch(`http://127.0.0.1:${server.address().port}/?utm_source=tiktok&utm_campaign=lancamento&utm_content=Video%201&utm_id=1790001&ttclid=E.C.P.abc`);
  const cookies = res.headers.getSetCookie();
  assert.equal(cookies.length, 2);
  assert.ok(cookies[1].startsWith(CLICK_COOKIE + '=') && /HttpOnly/.test(cookies[1]));
  const { rows: [o] } = await db.query("INSERT INTO sports.orders (status, subtotal_cents, shipping_cents) VALUES ('awaiting_payment', 19990, 0) RETURNING id");
  const record = attributionRecorder(db, { log: () => {} });
  assert.equal(await record(o.id, { headers: { cookie: cookies.map((c) => c.split(';')[0]).join('; ') } }), true);
  const { rows: [a] } = await db.query('SELECT utm_content, ad_id, ttclid, fbclid, clicked_at FROM sports.order_attribution WHERE order_id = $1', [o.id]);
  assert.deepEqual([a.utm_content, a.ad_id, a.ttclid, a.fbclid], ['Video 1', '1790001', 'E.C.P.abc', null]);
  assert.ok(Math.abs(new Date(a.clicked_at).getTime() - Date.now()) < 60_000);
});

test('campaigns: create with validation, visits and paid revenue per campaign, unregistered campaigns, roles', async (t) => {
  const { db, ids, mk } = await setup(t);
  const marketing = mk();
  await assert.rejects(mk(ids.estoque)('campanhas'), { code: '42501' });
  await assert.rejects(marketing('criar', { nome: 'X', plataforma: 'meta', utm_campaign: 'x', origem: 'meta', meio: 'cpc' }), /2 a 120/);
  await assert.rejects(marketing('criar', { nome: 'Black', plataforma: 'orkut', utm_campaign: 'black', origem: 'meta', meio: 'cpc' }), /plataforma/);
  await assert.rejects(marketing('criar', { nome: 'Black', plataforma: 'meta', utm_campaign: 'Black Friday', origem: 'meta', meio: 'cpc' }), /Identificador/);
  await assert.rejects(marketing('criar', { nome: 'Black', plataforma: 'meta', utm_campaign: 'black', origem: 'meta', meio: 'cpc', destino: 'https://evil.example' }), /destino/);
  await assert.rejects(marketing('criar', { nome: 'Black', plataforma: 'meta', utm_campaign: 'black', origem: 'meta', meio: 'cpc', destino: '//evil.example' }), /destino/);
  const { id } = await marketing('criar', { nome: 'Black Friday', plataforma: 'meta', utm_campaign: 'black-friday', origem: 'meta', meio: 'cpc', destino: '/colecao/premium' });
  await assert.rejects(marketing('criar', { nome: 'Outra', plataforma: 'tiktok', utm_campaign: 'black-friday', origem: 'tiktok', meio: 'cpc' }), /Já existe/);
  await marketing('criar', { nome: 'TikTok lançamento', plataforma: 'tiktok', utm_campaign: 'lancamento', origem: 'tiktok', meio: 'cpc' });

  // Visitas: duas pessoas chegam pela Black Friday, uma volta (mesmo dia = 1 visita); outra chega por campanha não cadastrada.
  const funnel = createFunnel({ db, log: () => {} });
  const a = { ip: '10.0.0.1', ua: 'Mozilla A' }, b = { ip: '10.0.0.2', ua: 'Mozilla B' };
  for (const [ev, who] of [[{ e: 'page_view', us: 'meta', uc: 'black-friday' }, a], [{ e: 'page_view', us: 'meta', uc: 'black-friday' }, a],
    [{ e: 'page_view', us: 'meta', uc: 'black-friday' }, b], [{ e: 'page_view', us: 'google', uc: 'pesquisa-marca' }, b], [{ e: 'page_view' }, b]]) {
    await funnel.record(parseFunnelEvent(ev), who);
  }
  // Pedidos: um pago e um pendente pela Black Friday; um pago por campanha não cadastrada; um pago sem campanha.
  const order = async (cents, paid, campaign) => {
    const { rows: [o] } = await db.query('INSERT INTO sports.orders (status, subtotal_cents, shipping_cents) VALUES ($1, $2, 0) RETURNING id', [paid ? 'confirmed' : 'awaiting_payment', cents]);
    if (paid) await db.query("INSERT INTO sports.payments (order_id, provider, provider_charge_id, idempotency_key, amount_cents, status, expires_at, paid_at) VALUES ($1, 'teste', $2, $3, $4, 'paid', now() + interval '1 hour', now())", [o.id, randomUUID(), randomUUID(), cents]);
    if (campaign) await db.query("INSERT INTO sports.order_attribution (order_id, utm_source, utm_campaign) VALUES ($1, 'meta', $2)", [o.id, campaign]);
  };
  await order(30000, true, 'black-friday');
  await order(15000, false, 'black-friday');
  await order(9000, true, 'pesquisa-marca');
  await order(50000, true, null);

  const r = await marketing('campanhas', { dias: 30 });
  const bf = r.campanhas.find((c) => c.utm_campaign === 'black-friday');
  assert.equal(bf.visitas, 2);
  assert.equal(bf.pedidos, 2);
  assert.equal(bf.pagos, 1);
  assert.equal(Number(bf.receita_centavos), 30000, 'only paid orders count as revenue');
  assert.equal(bf.destino, '/colecao/premium');
  const tt = r.campanhas.find((c) => c.utm_campaign === 'lancamento');
  assert.deepEqual([tt.visitas, tt.pagos, Number(tt.receita_centavos)], [0, 0, 0]);
  assert.deepEqual(r.outras.map((o) => [o.utm_campaign, o.visitas, o.pagos, Number(o.receita_centavos)]), [['pesquisa-marca', 1, 1, 9000]]);

  await marketing('arquivar', { id });
  assert.equal((await marketing('campanhas')).campanhas.find((c) => c.id === id).ativa, false);
  await assert.rejects(marketing('arquivar', { id: 999999 }), /não encontrada/);
});

test('pixels: saved in the panel with format checks; env always wins; status never carries secrets', async (t) => {
  const { db, ids, mk } = await setup(t);
  const marketing = mk();
  await assert.rejects(mk(ids.atendimento)('salvar_pixels', { meta: '123456789' }), { code: '42501' });
  await assert.rejects(marketing('salvar_pixels', { meta: 'abc' }), /Meta/);
  await assert.rejects(marketing('salvar_pixels', { tiktok: 'c4-x' }), /TikTok/);
  await assert.rejects(marketing('salvar_pixels', { ga4: 'UA-1' }), /G-/);
  await marketing('salvar_pixels', { meta: ' 1234567890 ', tiktok: 'c4abcdef12345678', ga4: '' });
  const i = await marketing('integracoes');
  assert.deepEqual(i.pixels, { meta: '1234567890', tiktok: 'C4ABCDEF12345678', ga4: '' });

  const before = { ...analytics };
  t.after(() => applyPanelPixels({}));
  applyPanelPixels({ meta: '1234567890', tiktok: 'C4ABCDEF12345678', ga4: 'nada' });
  assert.equal(analytics.metaPixel, before.metaPixel || '1234567890');
  assert.equal(analytics.ga4, before.ga4 || '', 'invalid id is ignored');

  const env = { PRODUCT_MEDIA_BASE_URL: 'https://x.supabase.co/storage/v1/object/public/produtos/' };
  const status = integrationStatus({ env, checkout: { gateways: { omegapay: {} } }, stripe: { publishableKey: 'pk_live_abc', webhookSecret: 'whsec_segredo' } });
  const texto = JSON.stringify(status);
  assert.doesNotMatch(texto, /whsec_segredo|pk_live_abc|sk_/, 'no keys in the status');
  assert.equal(status.itens.find((x) => x.id === 'pix').estado, 'ligado');
  assert.match(integrationStatus({ checkout: { gateways: { omegapay: {}, vizzionpay: {} } } }).itens.find((x) => x.id === 'pix').detalhe,
    /^Gateway principal: VizzionPay \(reserva: OmegaPay \(até R\$ 200\)\)/, 'VizzionPay is shown as the primary gateway');
  assert.match(status.itens.find((x) => x.id === 'cartao').detalhe, /produção/);
  assert.equal(integrationStatus({ checkout: { error: 'faltam OMEGAPAY_SECRET_KEY' } }).itens.find((x) => x.id === 'cartao').estado, 'desligado');
  assert.equal(await reportIntegrations(db, status), true);
  const j = await marketing('integracoes');
  assert.ok(j.reportado);
  assert.equal(j.status.itens.length, status.itens.length);
});

test('product base for the visual picker: photos and prices, admins only', async (t) => {
  const { db, ids, as } = await setup(t);
  await db.exec(`INSERT INTO sports.categories (slug, name) VALUES ('campo-x', 'Campo X');
    INSERT INTO sports.products (category_id, name, slug, published_at) SELECT id, 'Modelo A', 'modelo-a', now() FROM sports.categories WHERE slug = 'campo-x';
    INSERT INTO sports.products (category_id, name, slug) SELECT id, 'Modelo B', 'modelo-b' FROM sports.categories WHERE slug = 'campo-x';
    INSERT INTO sports.variants (product_id, sku, size_label, color_label, price_cents, active, unlimited_stock) SELECT id, 'A-40', '40', 'Preta', 25000, true, true FROM sports.products WHERE slug = 'modelo-a';
    INSERT INTO sports.product_images (product_id, storage_key, alt_text, position) SELECT id, 'modelo-a.webp', 'A', 0 FROM sports.products WHERE slug = 'modelo-a';`);
  const r = await as(ids.estoque)('select public.sc_base_produtos() r');
  const a = r.find((p) => p.slug === 'modelo-a'), b = r.find((p) => p.slug === 'modelo-b');
  assert.deepEqual([a.nome, a.capa, a.preco, a.publicado, a.categoria_slug], ['Modelo A', 'modelo-a.webp', 25000, true, 'campo-x']);
  assert.equal(b.publicado, false);
  assert.ok(r.indexOf(a) < r.indexOf(b), 'published first');
  await assert.rejects(as(randomUUID())('select public.sc_base_produtos() r'), { code: '42501' });
});

test('store uses the pixel saved in the panel: meta tag, consent banner and CSP allow the pixel scripts', async (t) => {
  const { db, mk } = await setup(t);
  const { createStorefront } = await import('../server/storefront.mjs');
  t.after(() => applyPanelPixels({}));
  await mk()('salvar_pixels', { meta: '1234567890', tiktok: 'C4ABCDEF12345678' });
  const server = express().use(createStorefront({ db, productMediaBaseUrl: 'https://midia.example.test/produtos/' })).listen(0);
  t.after(() => server.close());
  const res = await fetch(`http://127.0.0.1:${server.address().port}/?utm_source=meta&utm_campaign=teste`);
  const html = await res.text(), csp = res.headers.get('content-security-policy');
  assert.match(res.headers.get('set-cookie') ?? '', /sc_utm=/);
  if (!process.env.META_PIXEL_ID) assert.match(html, /name="sports-analytics" content="[^"]*meta=1234567890/);
  assert.match(html, /data-consent/, 'pixels only after consent');
  assert.match(csp, /script-src [^;]*https:\/\/connect\.facebook\.net/);
  assert.match(csp, /script-src [^;]*https:\/\/analytics\.tiktok\.com/);
  assert.match(csp, /connect-src [^;]*https:\/\/www\.facebook\.com/);
});
