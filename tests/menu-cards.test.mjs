import test from 'node:test';
import assert from 'node:assert/strict';
import { siteHeader, mediaBase } from '../server/store-markup.mjs';

const menu = (base) => ({
  ready: true, mediaBase: base, collections: [],
  departments: [
    { key: 'chuteiras', name: 'Chuteiras', href: '/catalogo?departamento=chuteiras', count: 2, image: 'fotos/campo/01.webp', categories: [
      { slug: 'campo', name: 'Chuteiras Campo', short: 'Campo', href: '/catalogo?categoria=campo', count: 1, image: 'fotos/campo/01.webp' },
      { slug: 'futsal', name: 'Chuteiras Futsal', short: 'Futsal', href: '/catalogo?categoria=futsal', count: 1, image: '' },
    ] },
    { key: 'acessorios', name: 'Acessórios', href: '/catalogo?departamento=acessorios', count: 1, image: 'banners/luvas.webp', categories: [
      { slug: 'acessorios', name: 'Acessórios', short: null, href: '/catalogo?categoria=acessorios', count: 1, image: 'banners/luvas.webp' },
    ] },
  ],
});

test('Menu: categoria com foto vira card (desktop e celular); sem foto continua link de texto', () => {
  const html = siteHeader({ menu: menu(mediaBase('https://fotos.example.test/loja/')) });
  const cards = [...html.matchAll(/<a class="menu-card" href="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(cards, ['/catalogo?categoria=campo', '/catalogo?departamento=acessorios', '/catalogo?categoria=campo', '/catalogo?departamento=acessorios']);
  assert.match(html, /class="mega-cards mega-cards--1"/);
  assert.match(html, /class="mnav-cards mnav-cards--1"/);
  assert.match(html, /<li><a href="\/catalogo\?categoria=futsal">Futsal<\/a><\/li>/, 'sem foto: link de texto');
  assert.doesNotMatch(html, /style="/, 'sem estilo inline (a política de segurança da loja bloqueia)');
});

test('Menu: sem base de imagens (prévia sem fotos) não mostra cards', () => {
  const html = siteHeader({ menu: menu(null) });
  assert.doesNotMatch(html, /menu-card/);
  assert.match(html, />Campo</);
});

test('Menu: aba Marcas com logo do painel ou nome da marca', async () => {
  const { normalizeHome } = await import('../server/vitrine-data.mjs');
  const cfg = normalizeHome({ brands: [{ key: 'Nike', name: 'Nike', image_key: 'banners/logo-nike.png' }, { key: 'x', image_key: '../fora.png' }] });
  assert.deepEqual(cfg.brands, [{ key: 'nike', name: 'Nike', image_key: 'banners/logo-nike.png' }], 'chave normalizada; caminho estranho descartado');
  const m = { ...menu(mediaBase('https://fotos.example.test/loja/')), brands: [
    { slug: 'nike', name: 'Nike', href: '/catalogo?marca=nike', count: 9, image: 'banners/logo-nike.png' },
    { slug: 'joma', name: 'Joma', href: '/catalogo?marca=joma', count: 3, image: '' },
  ] };
  const html = siteHeader({ menu: m });
  assert.match(html, /<a class="nav-top" href="\/catalogo" aria-haspopup="true">Marcas/);
  assert.match(html, /<a class="brand-tile" href="\/catalogo\?marca=nike"><span class="brand-tile-logo"><img[^>]+alt="Nike"/);
  assert.match(html, /<a class="brand-tile" href="\/catalogo\?marca=joma"><span class="brand-tile-name">Joma<\/span>/);
  assert.equal((html.match(/brand-tile"/g) ?? []).length, 4, 'desktop e celular');
  assert.doesNotMatch(siteHeader({ menu: { ...m, brands: m.brands.slice(0, 1) } }), /brand-tile/, 'uma marca só não vira aba');
});
