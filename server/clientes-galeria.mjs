/**
 * Galeria "Quem comprou, recebeu" (migração 033): fotos e vídeos curtos de clientes, publicados pelo painel.
 * A loja lê só a view sports.clientes_galeria_publica (primeiro nome, cidade, UF, mês/ano, legenda, mídia e produtos).
 * Sem a migração tudo fica vazio e nenhum bloco aparece.
 *
 * Desempenho: fotos pela rota /img (WebP reduzido, cache de CDN) com srcset e caixa de proporção fixa (sem pulo de
 * layout); vídeos com preload="none", sem som, tocando só enquanto aparecem na tela (ui.js). Lightbox próprio, sem
 * biblioteca: <dialog> com faixa de rolagem com encaixe (arrastar com o dedo) e botões.
 */
import { esc, icon, imageFor } from './store-markup.mjs';
import { site } from './store-config.mjs';

const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
const KEY = /^clientes\/[A-Za-z0-9][A-Za-z0-9_.-]{0,120}$/;

/** "nov/2026" a partir da data do mês (Date ou 'YYYY-MM-DD'). */
export function mesAno(value) {
  const d = value instanceof Date ? value : new Date(String(value).slice(0, 10) + 'T12:00:00Z');
  return Number.isNaN(d.getTime()) ? '' : `${MESES[d.getUTCMonth()]}/${d.getUTCFullYear()}`;
}
/** Texto alternativo automático: "Cliente de Recife/PE com Nike Phantom GX Elite". */
export const customerAlt = (item) => `Cliente de ${item.cidade}/${item.uf} com ${item.produtos?.[0]?.name ?? `sua compra da ${site.name}`}`;
export const customerLine = (item) => `${item.nome} · ${item.cidade}/${item.uf} · ${mesAno(item.mes)}`;

export function customersRepository(db, { log = console.error, ttl = 60_000 } = {}) {
  let cache = { at: 0, items: null };
  let delivered = { at: 0, n: 0 };
  async function all() {
    if (cache.items && Date.now() - cache.at < ttl) return cache.items;
    let items = [];
    try {
      const { rows: [ok] } = await db.query("SELECT to_regclass('sports.clientes_galeria_publica') IS NOT NULL AS ok");
      if (ok?.ok) {
        ({ rows: items } = await db.query(`SELECT id, nome, cidade, uf, mes, tipo, arquivo, poster, largura, altura, legenda, destaque, produtos
          FROM sports.clientes_galeria_publica ORDER BY destaque DESC, posicao, criado_em DESC LIMIT 500`));
        items = items.filter((i) => KEY.test(i.arquivo) && (i.tipo === 'foto' || KEY.test(i.poster ?? '')));
      }
    } catch (error) { log('clientes.galeria', /^[A-Z0-9_]{1,40}$/.test(error?.code ?? '') ? error.code : 'SEM_CODIGO'); }
    cache = { at: Date.now(), items };
    return items;
  }
  return {
    all,
    /** Destaques primeiro (home). */
    async featured(limit = 12) { return (await all()).slice(0, limit); },
    /** Itens do produto; sem nenhum, da mesma modalidade (categoria). { items, exact } */
    async forProduct(slug, category, limit = 8) {
      const list = await all();
      const exact = list.filter((i) => i.produtos.some((p) => p.slug === slug));
      if (exact.length) return { items: exact.slice(0, limit), exact: true };
      return { items: category ? list.filter((i) => i.produtos.some((p) => p.category === category)).slice(0, limit) : [], exact: false };
    },
    /** Pedidos entregues de verdade (status "entregue" no painel). */
    async deliveredCount() {
      if (Date.now() - delivered.at < ttl * 5) return delivered.n;
      try { const { rows: [r] } = await db.query("SELECT count(*)::int AS n FROM sports.orders WHERE status = 'delivered'"); delivered = { at: Date.now(), n: r.n }; }
      catch { delivered = { at: Date.now(), n: 0 }; }
      return delivered.n;
    },
  };
}

/** Endereço público do vídeo (direto do Storage: a função da Vercel não serve arquivos grandes). */
const videoUrl = (key, base) => new URL(key.split('/').map(encodeURIComponent).join('/'), base).href;

/** Mídia de um item: foto pela rota /img ou vídeo leve (sem som, sem pré-carregar). */
export function customerMedia(item, base, { sizes = '(min-width: 900px) 25vw, 50vw', controls = false, eager = false, videoBase = null } = {}) {
  const alt = customerAlt(item);
  if (item.tipo === 'video' && base) {
    const poster = imageFor({ storage_key: item.poster, alt_text: '' }, base, { sizes }).match(/src="([^"]+)"/)?.[1] ?? '';
    return `<video ${controls ? 'controls ' : 'data-cv-auto '}muted playsinline loop preload="none" poster="${esc(poster)}" src="${esc(videoUrl(item.arquivo, videoBase ?? base))}" aria-label="${esc(alt)}" width="${item.largura}" height="${item.altura}"></video>`;
  }
  return imageFor({ storage_key: item.arquivo, alt_text: alt }, base, { sizes, eager }).replace('<img ', `<img width="${item.largura}" height="${item.altura}" `);
}

/** Card da galeria (abre o lightbox; sem JavaScript, a figura continua visível). */
export function customerTile(item, base, index, { sizes, videoBase } = {}) {
  return `<figure class="cv-tile" data-cv-item="${index}"><div class="cv-media">${customerMedia(item, base, { sizes, videoBase })}` +
    (item.tipo === 'video' ? `<span class="cv-play" aria-hidden="true">${icon('play', 18)}</span>` : '') +
    `<button type="button" class="cv-open" data-cv-open="${index}" aria-label="Ampliar: ${esc(customerLine(item))}"></button></div>` +
    `<figcaption><b>${esc(item.nome)}</b> · ${esc(item.cidade)}/${esc(item.uf)} · ${esc(mesAno(item.mes))}</figcaption></figure>`;
}

/** Lightbox (um por página), com os mesmos itens em tamanho grande. */
export function customerLightbox(items, base, { videoBase } = {}) {
  if (!items.length) return '';
  return `<dialog class="cv-lightbox" data-cv-lightbox aria-label="Fotos e vídeos de clientes">` +
    `<button type="button" class="cv-x" data-cv-close aria-label="Fechar">${icon('close', 26)}</button>` +
    `<div class="cv-track" data-cv-track>` + items.map((i, n) =>
      `<figure class="cv-slide" data-cv-slide="${n}"><div class="cv-slide-media">${customerMedia(i, base, { sizes: '100vw', controls: true, videoBase }).replace('loading="lazy"', 'loading="lazy" data-cv-lazy')}</div>` +
      `<figcaption><b>${esc(customerLine(i))}</b>${i.legenda ? `<span>${esc(i.legenda)}</span>` : ''}` +
      (i.produtos[0] ? `<a href="/produto/${esc(i.produtos[0].slug)}">${esc(i.produtos[0].name)} ${icon('arrow', 16)}</a>` : '') + '</figcaption></figure>').join('') +
    '</div>' + (items.length > 1 ? `<button type="button" class="cv-nav cv-prev" data-cv-step="-1" aria-label="Anterior">${icon('back', 22)}</button><button type="button" class="cv-nav cv-next" data-cv-step="1" aria-label="Próxima">${icon('arrow', 22)}</button>` : '') +
    '</dialog>';
}

/** Faixa horizontal (home e produto). */
export function customerStrip(items, base, { id, kicker = '', title, lede = '', href = '/clientes', linkText = 'Ver todos', className = '', videoBase = null }) {
  if (!items.length) return '';
  return `<section class="wrap section cv-strip ${className}" aria-labelledby="${id}" data-cv-gallery><div class="sec-head"><div>${kicker ? `<p class="kicker">${esc(kicker)}</p>` : ''}<h2 id="${id}" class="cv-title">${esc(title)}</h2>${lede ? `<p class="cv-lede">${esc(lede)}</p>` : ''}</div>` +
    `<a class="link-arrow" href="${href}">${esc(linkText)} ${icon('arrow', 18)}</a></div>` +
    `<div class="cv-row">${items.map((i, n) => customerTile(i, base, n, { sizes: '(min-width: 900px) 220px, 42vw', videoBase })).join('')}</div>` + customerLightbox(items, base, { videoBase }) + '</section>';
}

/** Linha curta do carrinho/finalização: 3 miniaturas + pedidos entregues de verdade. */
export function customerProof(items, delivered, base, custom = '') {
  const thumbs = items.slice(0, 3);
  if (!thumbs.length) return '';
  // "Mais de X" só com número real e arredondado para baixo (47 → "Mais de 40").
  const n = delivered > 10 ? Math.floor((delivered - 1) / 10) * 10 : 0;
  const text = custom ? custom : n >= 10 ? `Mais de ${n.toLocaleString('pt-BR')} pedidos entregues em todo o Brasil` : 'Veja clientes que já receberam em todo o Brasil';
  return `<a class="cv-proof" href="/clientes" target="_blank" rel="noopener"><span class="cv-proof-thumbs" aria-hidden="true">` +
    thumbs.map((i) => imageFor({ storage_key: i.tipo === 'video' ? i.poster : i.arquivo, alt_text: '' }, base, { sizes: '40px' }).replace('<img ', '<img width="40" height="40" ')).join('') +
    `</span><span>${esc(text)} ${icon('arrow', 14)}</span></a>`;
}

/** Página /clientes: grade com filtro por modalidade e produto (funciona sem JavaScript: filtros por link/formulário). */
/** Textos padrão da galeria (o painel troca em Página inicial → Textos das seções → Quem comprou, recebeu). */
export const CUSTOMER_TEXTS = { kicker: `Clientes ${site.name}`, title: 'Quem comprou, recebeu 📦', text: 'Fotos e vídeos enviados por clientes com a compra em mãos, de vários cantos do Brasil.' };

export function customersPage(all, base, { modalidade = '', produto = '', videoBase = null, texts = {} } = {}) {
  const t = { ...CUSTOMER_TEXTS, ...Object.fromEntries(Object.entries(texts).filter(([, v]) => v)) };
  const cats = new Map(); const prods = new Map();
  for (const i of all) for (const p of i.produtos) { if (p.category) cats.set(p.category, p.category_name ?? p.category); prods.set(p.slug, p.name); }
  const items = all.filter((i) => (!modalidade || i.produtos.some((p) => p.category === modalidade)) && (!produto || i.produtos.some((p) => p.slug === produto)));
  const chip = (value, label) => `<a class="chip" href="/clientes${value ? '?modalidade=' + encodeURIComponent(value) : ''}"${value === modalidade ? ' aria-current="true"' : ''}>${esc(label)}</a>`;
  return '<section class="wrap block cv-page" data-cv-gallery>' +
    `<header class="cv-hero"><p class="kicker">${esc(t.kicker)}</p><h1 class="page-title">${esc(t.title)}</h1>` +
    `<p class="lede">${esc(t.text)}</p></header>` +
    (all.length ? '<form class="cv-filters" method="get" action="/clientes" role="search">' +
      (cats.size ? `<nav class="chips" aria-label="Modalidade">${chip('', 'Todas')}${[...cats].sort((a, b) => a[1].localeCompare(b[1])).map(([k, v]) => chip(k, v)).join('')}</nav>` : '') +
      (prods.size > 1 ? `<label class="cv-product-filter"><span class="sr-only">Produto</span>${modalidade ? `<input type="hidden" name="modalidade" value="${esc(modalidade)}">` : ''}<select name="produto" data-autosubmit><option value="">Todos os produtos</option>` +
        [...prods].sort((a, b) => a[1].localeCompare(b[1])).map(([k, v]) => `<option value="${esc(k)}"${k === produto ? ' selected' : ''}>${esc(v)}</option>`).join('') + `</select></label><noscript><button class="button button--ghost">Filtrar</button></noscript>` : '') +
      '</form>' : '') +
    (items.length
      ? `<div class="cv-grid">${items.map((i, n) => customerTile(i, base, n, { videoBase })).join('')}</div>` + customerLightbox(items, base, { videoBase })
      : `<div class="empty"><h2>${all.length ? 'Nenhum envio com esse filtro' : 'Em breve, fotos de quem já recebeu'}</h2><p>${all.length ? '<a href="/clientes">Ver todos</a>' : 'Comprou com a gente? Mande sua foto pelo WhatsApp do atendimento.'}</p></div>`) +
    `<p class="cv-cta"><a class="button button--primary button--lg" href="/catalogo">Escolher a minha chuteira ${icon('arrow')}</a></p></section>`;
}
