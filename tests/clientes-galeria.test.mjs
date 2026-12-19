// Galeria "Quem comprou, recebeu" (migração 033): painel, dados públicos mínimos e blocos da loja.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';
import { createStorefront } from '../server/storefront.mjs';
import { customerProof, mesAno, customerAlt } from '../server/clientes-galeria.mjs';

const mig = new URL('../db/migrations/', import.meta.url);

async function setup(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec("create role anon; create role authenticated; create schema auth; create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;");
  const files = (await readdir(mig)).filter((s) => s.endsWith('.sql')).sort();
  for (const n of files) await db.exec(await readFile(new URL(n, mig), 'utf8'));
  await db.exec(await readFile(new URL(files.find((f) => f.startsWith('033_')), mig), 'utf8')); // pode repetir
  await db.exec("INSERT INTO sports.categories (slug, name) VALUES ('campo', 'Campo'), ('society', 'Society') ON CONFLICT (slug) DO NOTHING");
  for (const [cat, slug, name] of [['campo', 'phantom', 'Nike Phantom GX'], ['campo', 'predator', 'Adidas Predator'], ['society', 'tiempo-society', 'Nike Tiempo Society']]) {
    await db.query('INSERT INTO sports.products (category_id, slug, name, published_at) SELECT id, $2, $3, now() FROM sports.categories WHERE slug = $1', [cat, slug, name]);
    await db.query("INSERT INTO sports.variants (product_id, sku, size_label, color_label, price_cents, unlimited_stock) SELECT id, $2, '40', 'Preta', 29990, true FROM sports.products WHERE slug = $1", [slug, 'SKU-' + slug]);
  }
  const admin = randomUUID(); const estoque = randomUUID();
  await db.query("INSERT INTO sports.admins (subject_id, role) VALUES ($1, 'marketing'), ($2, 'estoque')", [admin, estoque]);
  const rpc = async (acao, dados = {}, who = admin) => {
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [who]);
    await db.exec('set role authenticated');
    try { return (await db.query('select public.sc_clientes($1, $2::jsonb) r', [acao, JSON.stringify(dados)])).rows[0].r; } finally { await db.exec('reset role'); }
  };
  return { db, rpc, estoque };
}

const foto = (extra = {}) => ({ nome: 'Lucas Andrade', cidade: 'Recife', uf: 'PE', mes: '2026-11', tipo: 'foto', arquivo: 'clientes/2026-11-20-abc.webp', largura: 1200, altura: 1500, ...extra });

test('painel: perfis, validação, só primeiro nome, produtos, ordem, destaque e exclusão devolve os arquivos', async (t) => {
  const { db, rpc, estoque } = await setup(t);
  await assert.rejects(rpc('listar', {}, estoque), { code: '42501' });
  await assert.rejects(rpc('salvar', foto({ nome: ' ' })), /primeiro nome/);
  await assert.rejects(rpc('salvar', foto({ mes: '2099-01' })), /futuro/);
  await assert.rejects(rpc('salvar', foto({ uf: 'XX' })));
  await assert.rejects(rpc('salvar', foto({ arquivo: 'banners/x.webp' })));
  await assert.rejects(rpc('salvar', foto({ tipo: 'video' })), 'vídeo exige capa');
  await assert.rejects(rpc('salvar', foto({ pedido: '999' })), /Pedido não encontrado/);
  const { id: a } = await rpc('salvar', foto({ produtos: ['phantom', 'nao-existe'], status: 'publicado', legenda: 'Chegou rápido!' }));
  const { id: b } = await rpc('salvar', foto({ nome: 'Ana', cidade: 'Curitiba', uf: 'PR', tipo: 'video', arquivo: 'clientes/v.mp4', poster: 'clientes/v.webp', duracao: 12.4, produtos: ['tiempo-society'], status: 'publicado' }));
  const { id: c } = await rpc('salvar', foto({ nome: 'Rascunho', produtos: ['phantom'] }));
  let lista = await rpc('listar');
  assert.deepEqual(lista.map((i) => [i.id, i.nome, i.status]), [[a, 'Lucas', 'publicado'], [b, 'Ana', 'publicado'], [c, 'Rascunho', 'rascunho']]);
  assert.deepEqual(lista[0].produtos.map((p) => p.slug), ['phantom'], 'produto inexistente é ignorado');

  await rpc('destaque', { id: b, destaque: true });
  await rpc('ordenar', { ids: [c, a, b] });
  lista = await rpc('listar');
  assert.deepEqual(lista.map((i) => i.id), [b, c, a], 'destaque primeiro, depois a ordem manual');
  await rpc('salvar', { id: a, nome: 'Lucas', cidade: 'Olinda', uf: 'PE', mes: '2026-10', produtos: [] });
  assert.equal((await rpc('listar')).find((i) => i.id === a).cidade, 'Olinda');

  // A loja só enxerga publicados e campos públicos.
  const { rows: cols } = await db.query("SELECT column_name FROM information_schema.columns WHERE table_schema = 'sports' AND table_name = 'clientes_galeria_publica'");
  assert.ok(!cols.some((r) => /pedido|status/.test(r.column_name)), 'sem pedido nem situação na view pública');
  assert.equal((await db.query('SELECT count(*)::int n FROM sports.clientes_galeria_publica')).rows[0].n, 2);

  assert.deepEqual(await rpc('excluir', { id: b }), { arquivos: ['clientes/v.mp4', 'clientes/v.webp'] });
  assert.deepEqual(await rpc('excluir', { id: a }), { arquivos: ['clientes/2026-11-20-abc.webp'] });
  await assert.rejects(rpc('excluir', { id: a }), /não encontrado/);
});

test('loja: /clientes, faixa da home, bloco do produto (com reserva por modalidade) e vídeo leve', async (t) => {
  const { db, rpc } = await setup(t);
  const app = express();
  app.use(createStorefront({ db, productMediaBaseUrl: 'https://media.example.test/storage/v1/object/public/produtos/' }));
  const server = app.listen(0); t.after(() => server.close());
  const get = async (p) => { const r = await fetch(`http://127.0.0.1:${server.address().port}${p}`); return { html: await r.text(), csp: r.headers.get('content-security-policy'), status: r.status }; };

  // Sem envios publicados: nada aparece (e a página não quebra).
  assert.doesNotMatch((await get('/')).html, /cv-home-title/);
  assert.doesNotMatch((await get('/produto/phantom')).html, /cv-pdp-title/);
  assert.match((await get('/clientes')).html, /Em breve, fotos de quem já recebeu/);

  await rpc('salvar', foto({ produtos: ['phantom'], status: 'publicado' }));
  await rpc('salvar', foto({ nome: 'Ana', cidade: 'Curitiba', uf: 'PR', tipo: 'video', arquivo: 'clientes/v.mp4', poster: 'clientes/v.webp', produtos: ['tiempo-society'], status: 'publicado' }));
  await rpc('salvar', foto({ nome: 'Oculto', produtos: ['predator'] })); // rascunho
  await new Promise((r) => setTimeout(r, 5));

  const app2 = express(); // cache novo (a loja guarda a galeria por 1 minuto)
  app2.use(createStorefront({ db, productMediaBaseUrl: 'https://media.example.test/storage/v1/object/public/produtos/' }));
  const s2 = app2.listen(0); t.after(() => s2.close());
  const get2 = async (p) => { const r = await fetch(`http://127.0.0.1:${s2.address().port}${p}`); return { html: await r.text(), csp: r.headers.get('content-security-policy') }; };

  const page = await get2('/clientes');
  assert.match(page.html, /<title>Quem comprou, recebeu: fotos de clientes/);
  assert.match(page.html, /<meta name="description" content="Fotos e vídeos reais de clientes/);
  assert.match(page.html, /<b>Lucas<\/b> · Recife\/PE · nov\/2026/);
  assert.match(page.html, /alt="Cliente de Recife\/PE com Nike Phantom GX"/);
  assert.match(page.html, /srcset="\/img\/240\/clientes\/2026-11-20-abc\.webp 240w/);
  assert.match(page.html, /width="1200" height="1500"/);
  assert.doesNotMatch(page.html, /Oculto|Andrade/, 'rascunho e sobrenome nunca aparecem');
  assert.match(page.html, /<video data-cv-auto muted playsinline loop preload="none" poster="\/img\/720\/clientes\/v\.webp" src="https:\/\/media\.example\.test\/storage\/v1\/object\/public\/produtos\/clientes\/v\.mp4"/);
  assert.match(page.csp, /media-src https:\/\/media\.example\.test/);
  assert.match(page.html, /data-cv-lightbox/);
  assert.match(page.html, /href="\/clientes\?modalidade=society"/);
  const filtered = await get2('/clientes?modalidade=society');
  assert.match(filtered.html, /Curitiba/);
  assert.doesNotMatch(filtered.html, /Recife\/PE · nov/);
  assert.match((await get2('/clientes?produto=%3Cx%3E')).html, /Recife/, 'filtro inválido é ignorado');

  const home = (await get2('/')).html;
  assert.match(home, /Quem comprou, recebeu 📦/);
  assert.match(home, /href="\/clientes"[^>]*>Ver todos/);
  assert.match(home, /href="\/clientes">Quem recebeu|href="\/clientes">Quem comprou, recebeu/, 'link no menu/rodapé');

  const pdp = (await get2('/produto/phantom')).html;
  assert.match(pdp, /Clientes com este modelo/);
  assert.ok(pdp.indexOf('cv-pdp-title') < pdp.indexOf('<summary>Descrição'), 'acima da descrição');
  const fallback = (await get2('/produto/predator')).html;
  assert.match(fallback, /Clientes que compraram campo/, 'mesma modalidade quando o modelo não tem envio');
  assert.doesNotMatch(fallback, /Oculto/);
});

test('carrinho: prova social com número real arredondado para baixo', () => {
  const item = { tipo: 'foto', arquivo: 'clientes/a.webp', produtos: [] };
  const base = new URL('https://media.example.test/produtos/');
  assert.match(customerProof([item, item, item, item], 47, base), /Mais de 40 pedidos entregues em todo o Brasil/);
  assert.equal((customerProof([item, item, item, item], 47, base).match(/<img /g) ?? []).length, 3);
  assert.match(customerProof([item], 10, base), /Veja clientes que já receberam/);
  assert.match(customerProof([item], 1234, base), /Mais de 1\.230 pedidos/);
  assert.equal(customerProof([], 500, base), '');
  assert.match(customerProof([item], 47, base), /href="\/clientes" target="_blank" rel="noopener"/);
  assert.equal(mesAno('2026-03-01'), 'mar/2026');
  assert.equal(customerAlt({ cidade: 'Natal', uf: 'RN', produtos: [] }), 'Cliente de Natal/RN com sua compra da Kit Pronto');
});

test('textos da galeria vêm do painel: seção da home, página /clientes e frase do carrinho', async (t) => {
  const { db, rpc } = await setup(t);
  await rpc('salvar', foto({ produtos: ['phantom'], status: 'publicado' }));
  const { normalizeHome } = await import('../server/vitrine-data.mjs');
  const h = normalizeHome({ sections: [
    { id: 'destaques', active: true },
    { id: 'clientes', active: true, kicker: 'Entregas reais', title: 'Chegou, jogou', text: 'Clientes de todo o Brasil.', checkout: 'Veja quem já recebeu a sua' },
  ] });
  assert.equal(h.sections.find((s) => s.id === 'clientes').checkout, 'Veja quem já recebeu a sua');
  assert.equal(normalizeHome({ sections: [{ id: 'destaques', active: true, checkout: 'x' }] }).sections.find((s) => s.id === 'destaques').checkout, undefined);
  await db.query('update sports.home_settings set published = $1::jsonb', [JSON.stringify(h)]);
  const app = express().use(createStorefront({ db, productMediaBaseUrl: 'https://media.example.test/produtos/' }));
  const server = app.listen(0); t.after(() => server.close());
  const get = async (p) => (await fetch(`http://127.0.0.1:${server.address().port}${p}`)).text();
  const home = await get('/');
  assert.match(home, /<p class="kicker">Entregas reais<\/p><h2 id="cv-home-title" class="cv-title">Chegou, jogou<\/h2><p class="cv-lede">Clientes de todo o Brasil\.<\/p>/);
  const page = await get('/clientes');
  assert.match(page, /<title>Chegou, jogou: fotos de clientes/);
  assert.match(page, /<p class="kicker">Entregas reais<\/p><h1 class="page-title">Chegou, jogou<\/h1><p class="lede">Clientes de todo o Brasil\.<\/p>/);
  const base = new URL('https://media.example.test/produtos/');
  assert.match(customerProof([{ tipo: 'foto', arquivo: 'clientes/a.webp', produtos: [] }], 47, base, 'Veja quem já recebeu a sua'), /Veja quem já recebeu a sua/);

  // Seção desligada no painel: a faixa some da home.
  h.sections.find((s) => s.id === 'clientes').active = false;
  await db.query('update sports.home_settings set published = $1::jsonb', [JSON.stringify(h)]);
  const app2 = express().use(createStorefront({ db, productMediaBaseUrl: 'https://media.example.test/produtos/' }));
  const s2 = app2.listen(0); t.after(() => s2.close());
  assert.doesNotMatch(await (await fetch(`http://127.0.0.1:${s2.address().port}/`)).text(), /cv-home-title/);
});

test('painel: a CSP deixa abrir o vídeo escolhido (blob:) para tirar capa e duração', async () => {
  const html = await readFile(new URL('../admin-web/index.html', import.meta.url), 'utf8');
  const meta = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
  const header = JSON.parse(await readFile(new URL('../admin-web/vercel.json', import.meta.url), 'utf8'))
    .headers.flatMap((h) => h.headers).find((h) => h.key === 'Content-Security-Policy').value;
  for (const csp of [meta, header]) assert.match(csp, /media-src 'self' blob:/);
});
