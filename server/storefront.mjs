import { nomeVariacao, compareVariacao, isSerie, ordenarVariacoes } from './series.mjs';
import express from 'express';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { eventIdFrom } from './meta-conversoes.mjs';
import { rateLimit } from 'express-rate-limit';
import { limitar } from './limite-banco.mjs';
import { catalogRepository, maxPage, pageSize, parseCatalogQuery, slugPattern, COLOR_FILTERS } from './catalog-data.mjs';
import { experienceRepository, lowStockText } from './experiencia.mjs';
import { paymentBadges } from './pagamento-icones.mjs';
import { createInstallments, maxInstallments, installmentText } from './parcelas.mjs';
import {
  brl, esc, icon, imageFor, mediaBase, pageLayout, productCard, emptyState, favicon, guideBody, stars, discountPercent, savings,
  categoryGuide, categoryLink, categoryStory, route, categorySample, inlineScriptHashes, trustGrid, benefitsBar, topBar, shortcutGuide,
  withSeo, siteJsonLd, productJsonLd, robotsTxt, sitemapXml, staticSitemapPaths,
  brandKey,
  aplicarCanal, brandSvg } from './store-markup.mjs';
import { shippingCalcBox } from './frete.mjs';
import { shippingOptions, site, needsConsent, hasAnalytics, analytics, applyPanelPixels, rastrocode, whatsappLink, publicOrigin, cardPayments, payMethodsText } from './store-config.mjs';
import { captureUtm } from './atribuicao.mjs';
import { registerStorePages, storePageSlugs } from './store-pages.mjs';
import { cartItemCount } from './loja-checkout.mjs';
import { createPublicTracking } from './rastreio-publico.mjs';
import { createImageProxy, imagePath } from './imagens.mjs';
import { vitrineRepository, parseReviewForm, parsePedidoAvaliacao, isLive } from './vitrine-data.mjs';
import { createFunnel } from './funil.mjs';
import { createLeads } from './leads.mjs';
import { createDescadastro } from './recuperacao-email.mjs';
import { customersRepository, customerStrip, customerProof, customersPage, CUSTOMER_TEXTS } from './clientes-galeria.mjs';
import { ofertaBody, parseQuiz, quizTarget, quizSizes, QUIZ_CATEGORIES } from './oferta.mjs';
import { merchRepository, DEPARTMENTS, departmentLink, collectionLink, campaignLabel, campaignBadge, fecharFrase } from './catalogo-comercial.mjs';

const css = readFileSync(new URL('./assets/store.css', import.meta.url), 'utf8');
const storeJs = readFileSync(new URL('./assets/store.js', import.meta.url), 'utf8');
const uiJs = readFileSync(new URL('./assets/ui.js', import.meta.url), 'utf8');
// Versão de cada arquivo estático: muda quando o arquivo muda, então o cache do navegador nunca serve versão velha.
const assetVersion = Object.fromEntries([['store.css', css], ['store.js', storeJs], ['ui.js', uiJs]]
  .map(([name, body]) => [name, createHash('sha256').update(body).digest('hex').slice(0, 10)]));
const versioned = (html) => html.replace(/(["'])\/assets\/(store\.css|store\.js|ui\.js)\1/g,
  (_, q, name) => `${q}/assets/${name}?v=${assetVersion[name]}${q}`);

// Função (não constante): os IDs de pixel podem ser trocados no painel sem reiniciar a loja.
const baseScripts = () => [...((needsConsent || hasAnalytics) ? ['/assets/store.js'] : []), '/assets/ui.js'];
const layout = ({ scripts = [], cart = null, ...options }) => pageLayout({ scripts: [...baseScripts(), ...scripts], ...options, cart, preview: false });
const layoutBase = layout;

/** Origens externas liberadas na CSP apenas quando configuradas. */
// Scripts dos pixels (carregados por store.js só depois do consentimento), envios de eventos e imagens de medição.
const analyticsOrigins = () => ({
  script: [analytics.ga4 && 'https://www.googletagmanager.com', analytics.metaPixel && 'https://connect.facebook.net',
    analytics.tiktokPixel && 'https://analytics.tiktok.com'].filter(Boolean).join(' '),
  connect: [analytics.ga4 && 'https://*.google-analytics.com https://*.analytics.google.com https://www.googletagmanager.com',
    analytics.metaPixel && 'https://www.facebook.com https://connect.facebook.net', analytics.tiktokPixel && 'https://analytics.tiktok.com'].filter(Boolean).join(' '),
  img: [analytics.ga4 && 'https://*.google-analytics.com https://www.googletagmanager.com', analytics.metaPixel && 'https://www.facebook.com',
    analytics.tiktokPixel && 'https://analytics.tiktok.com'].filter(Boolean).join(' '),
});

const labelSort = [['relevancia', 'Relevância'], ['mais-vendidos', 'Mais vendidos'], ['recentes', 'Mais recentes'], ['menor-preco', 'Menor preço'], ['maior-preco', 'Maior preço'], ['melhor-avaliados', 'Melhor avaliados']];
const val = (n) => n == null ? '' : (n / 100).toFixed(2);
const slugify = (value) => String(value ?? '').toLowerCase().replaceAll(' ', '-');
const freeShipping = shippingOptions.find((o) => o.cents === 0);
const priceRanges = [['', '100', 'Até R$ 100'], ['100', '150', 'R$ 100 a R$ 150'], ['150', '200', 'R$ 150 a R$ 200'], ['200', '', 'Acima de R$ 200']];

/** Imagem de banner enviada pelo painel (pasta banners/ do bucket), com versões desktop e mobile. */
function bannerPicture(b, base, eager) {
  if (!base || !b.image_desktop) return '';
  const srcset = (key) => [720, 1000].map((w) => `${imagePath(key, w)} ${w}w`).join(', ');
  return `<picture class="hero-photo">${b.image_mobile ? `<source media="(max-width: 699px)" srcset="${esc(srcset(b.image_mobile))}" sizes="100vw">` : ''}` +
    `<img src="${esc(imagePath(b.image_desktop, 1000))}" srcset="${esc(srcset(b.image_desktop))}" sizes="100vw" alt="" ${eager ? 'fetchpriority="high"' : 'loading="lazy"'} decoding="async"></picture>`;
}

/** Hero cinematográfico: até 4 banners administráveis. Sem foto de campanha, usa a foto real do produto num palco de luz. */
function hero(banners, products, base) {
  // Só banners ativos e dentro do período agendado no painel.
  const active = banners.filter((b) => b.active && isLive(b));
  // Nenhum banner ativo (desligados no painel): a página inicial começa direto nas seções.
  if (!active.length) return '';
  const slides = active.map((b, i) => {
    const product = products.find((p) => p.slug === b.product_slug) ?? products[i % Math.max(products.length, 1)];
    const photo = bannerPicture(b, base, i === 0);
    // Arte com o texto já na imagem: o texto fica só para leitores de tela e o banner inteiro vira link.
    const imageOnly = Boolean(photo) && b.text_visible === false;
    const words = b.title.split(' ');
    const title = words.length > 2 ? words.slice(0, -2).map(esc).join(' ') + ' <span>' + words.slice(-2).map(esc).join(' ') + '</span>' : '<span>' + esc(b.title) + '</span>';
    return `<article class="hero-slide${photo ? ' has-photo' : ''}${imageOnly ? ' is-image-only' : ''}" id="banner-${i + 1}" aria-roledescription="slide" aria-label="${i + 1} de ${active.length || 1}">` +
      photo +
      (imageOnly ? `<a class="hero-link" href="${esc(b.cta1.href)}" aria-label="${esc(b.cta1.label || b.title)}"></a>` : '<div class="hero-bg" aria-hidden="true"><span class="hero-lines"></span><span class="hero-glow"></span></div>') +
      `<div class="wrap hero-inner"><div class="hero-copy${imageOnly ? ' visually-hidden' : ''}">${b.eyebrow ? `<p class="kicker">${esc(b.eyebrow)}</p>` : ''}` +
      `<${i === 0 ? 'h1' : 'h2'} class="hero-title">${title}</${i === 0 ? 'h1' : 'h2'}>` +
      (b.subtitle ? `<p class="hero-lede">${esc(b.subtitle)}</p>` : '') +
      (imageOnly ? '' : '<div class="hero-actions">' +
      (b.cta1.label ? `<a class="button button--primary button--lg" href="${esc(b.cta1.href)}">${esc(b.cta1.label)} ${icon('arrow')}</a>` : '') +
      (b.cta2.label ? `<a class="button button--outline-light button--lg" href="${esc(b.cta2.href)}">${esc(b.cta2.label)}</a>` : '') +
      '</div>') + '</div>' +
      (!photo && product ? `<a class="hero-stage" href="${route(product.slug)}" aria-label="Ver ${esc(product.product_name)}">` +
        `<span class="hero-word" aria-hidden="true">${esc((product.brand_name || 'SPORTS').toUpperCase())}</span>` +
        `<span class="hero-disc">${imageFor(product, base, { eager: i === 0, sizes: '(min-width: 900px) 46vw, 92vw' })}</span>` +
        `<span class="hero-tag"><small>${esc([product.category_name, product.brand_name].filter(Boolean).join(' · '))}</small><b>${esc(product.product_name)}</b><em>${esc(brl(product.price))}</em></span></a>` : '') +
      '</div></article>';
  });
  return `<section class="hero" aria-label="Destaques" data-hero><div class="hero-track" data-hero-track>${slides.join('')}</div>` +
    (slides.length > 1 ? `<div class="hero-dots" role="tablist" aria-label="Escolher banner">${slides.map((_, i) => `<a href="#banner-${i + 1}" role="tab" aria-label="Banner ${i + 1}"${i === 0 ? ' aria-selected="true"' : ''} data-hero-dot="${i}"></a>`).join('')}</div>` : '') +
    '</section>';
}

/** Título grande digitado no painel: as duas últimas palavras ganham o destaque de cor, como nos títulos padrão. */
function displayTitle(text) {
  const words = String(text).split(' ');
  return words.length > 2 ? words.slice(0, -2).map(esc).join(' ') + ' <span>' + words.slice(-2).map(esc).join(' ') + '</span>' : esc(text);
}

/**
 * Cards de "Escolha seu campo": as 4 modalidades + atalhos (Premium, Bolas, Bolsas, Garrafas, Acessórios).
 * Atalho só aparece quando o menu real tem produto naquele departamento/coleção (nunca leva a página vazia).
 * shortcuts: { slug: { href, product } } montado no servidor com dados reais.
 */
function categoryTiles(products, base, settings, shortcuts = {}) {
  const config = new Map((settings?.categories ?? []).map((c) => [c.slug, c]));
  // Ordem e texto do card definidos no painel (Página inicial → Cards de categorias).
  const guide = new Map([...categoryGuide.map((g) => [g[0], g]), ...shortcutGuide.filter(([slug]) => shortcuts[slug]).map((g) => [g[0], g])]);
  const order = [...(settings?.categories ?? []).map((c) => c.slug).filter((s) => guide.has(s)), ...guide.keys()];
  return [...new Set(order)].map((s) => guide.get(s)).filter(([slug]) => config.get(slug)?.active !== false).map(([slug, name, guideDetail, kind], i) => {
    const c = config.get(slug) ?? {};
    const detail = c.text || guideDetail;
    const extra = shortcuts[slug];
    const sample = products.find((p) => p.slug === c.product_slug) ?? (extra ? extra.product : products.find((p) => p.slug === categorySample[slug]) ?? products.find((p) => slugify(p.category_name) === slug));
    const image = c.image_key && base
      ? imageFor({ storage_key: c.image_key, alt_text: '' }, base, { sizes: '(min-width: 900px) 25vw, 50vw', className: 'cat-photo' })
      : sample ? imageFor({ ...sample, alt_text: '' }, base, { sizes: '(min-width: 900px) 25vw, 50vw' }) : `<span class="placeholder">${icon('field')}</span>`;
    const cta = kind === 'collection' ? 'Ver coleção' : kind === 'department' ? 'Ver produtos' : 'Ver chuteiras';
    return `<a class="cat cat--${esc(slug)}${kind ? ' cat--shortcut' : ''}" href="${esc(extra?.href ?? categoryLink(slug))}">` +
      `<span class="cat-num" aria-hidden="true">${String(i + 1).padStart(2, '0')}</span>` +
      `<span class="cat-media">${image}</span>` +
      `<span class="cat-body"><small>${esc(detail)}</small><b>${esc(name)}</b><span class="cat-cta">${cta} ${icon('arrow', 18)}</span></span></a>`;
  }).join('');
}

/** Contador de campanha (configurado no painel; some sozinho no término). */
function countdownBlock(cd, variant = 'band') {
  if (!cd) return '';
  const ends = new Date(cd.ends_at);
  const inner = `<span class="cd-copy"><b>${esc(cd.title)}</b>${cd.text ? `<small>${esc(cd.text)}</small>` : ''}</span>` +
    `<span class="cd-time" data-countdown-box>${icon('clock', 18)} Termina em <b data-countdown>${esc(ends.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' }))}</b></span>` +
    (cd.href && variant !== 'inline' ? `<span class="cd-cta">Aproveitar ${icon('arrow', 16)}</span>` : '');
  const tag = cd.href && variant !== 'inline' ? 'a' : 'div';
  return `<${tag} class="countdown countdown--${variant}" data-ends="${esc(ends.toISOString())}"${tag === 'a' ? ` href="${esc(cd.href)}"` : ''}><span class="wrap countdown-inner">${inner}</span></${tag}>`;
}

const shelf = ({ id, kicker, title, lede = '', href, linkText = 'Ver todas', products, base, ratings = {}, promos = {}, tags = {}, className = '' }) => products.length
  ? `<section class="wrap section shelf${className ? ' ' + className : ''}" aria-labelledby="${id}"><div class="sec-head"><div><p class="kicker">${esc(kicker)}</p><h2 id="${id}">${esc(title)}</h2>${lede ? `<p class="sec-lede">${esc(lede)}</p>` : ''}</div>` +
    (href ? `<a class="link-arrow" href="${esc(href)}">${esc(linkText)} ${icon('arrow', 18)}</a>` : '') + '</div>' +
    `<div class="products products--rail">${products.map((p) => productCard(p, base, { rating: ratings[p.slug], promo: promos[p.slug], tags: tags[p.slug] })).join('')}</div></section>`
  : '';

/** Vitrine Premium da home: faixa escura, sofisticada, só com produtos escolhidos no painel. */
function premiumShelf(products, base, extra, c = {}) {
  if (!products.length) return '';
  return '<section class="premium-band" aria-labelledby="premium-title"><div class="wrap">' +
    `<div class="sec-head"><div><p class="kicker">${esc(c.kicker || 'Coleção')}</p><h2 id="premium-title" class="display">${c.title ? displayTitle(c.title) : 'CHUTEIRAS <span>PREMIUM.</span>'}</h2>` +
    `<p class="premium-lede">${esc(c.text || `Seleção de alto desempenho escolhida pela ${site.name}. Cada modelo mantém sua modalidade, numeração e estoque reais.`)}</p></div>` +
    `<a class="link-arrow" href="${collectionLink('premium')}">Ver coleção ${icon('arrow', 18)}</a></div>` +
    `<div class="products products--rail">${products.map((p) => productCard(p, base, { rating: extra.ratings?.[p.slug], promo: extra.promos?.[p.slug], tags: extra.tags?.[p.slug] })).join('')}</div></div></section>`;
}

/** Link da página onde a campanha vale (departamento, categoria, coleção ou produto). */
function campaignHref(c, firstProduct) {
  if (c.scope === 'department') return departmentLink(c.scope_value);
  if (c.scope === 'category') return categoryLink(c.scope_value);
  if (c.scope === 'collection') return collectionLink(c.scope_value);
  if (c.scope === 'products' && firstProduct) return route(firstProduct);
  return '/catalogo';
}

const promoDate = (d) => new Date(d).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
/** Letra miúda da promoção: validade, estoque do brinde e como entra no carrinho (o mesmo texto em toda a loja). */
const promoFine = (c) => `Válido até ${promoDate(c.ends_at)}` + (c.benefit === 'gift' ? ', enquanto durar o estoque do brinde. O brinde entra sozinho no carrinho, por R$ 0,00.' : '. O desconto aparece no carrinho.');

/**
 * Promoção principal (migração 043): a regra do painel, em destaque logo abaixo do banner da home.
 * O texto é o mesmo da página do produto e do carrinho (admin-web/regra-promocao.mjs).
 */
function promoMain(c, base) {
  if (!c) return '';
  return `<section class="wrap promo-main" aria-label="Promoção em vigor"><a class="promo-main-card" href="${esc(campaignHref(c, c.first_product))}">` +
    (c.benefit === 'gift' && c.gift_image && base ? `<span class="promo-main-art">${imageFor({ storage_key: c.gift_image, alt_text: '' }, base, { sizes: '120px' })}</span>` : `<span class="promo-main-art promo-main-art--icon" aria-hidden="true">${icon(c.benefit === 'gift' ? 'gift' : 'tag', 30)}</span>`) +
    `<span class="promo-main-copy"><small>${c.benefit === 'gift' ? 'Promoção automática · brinde' : 'Promoção automática'}</small><b>${esc(fecharFrase(campaignLabel(c, brl)))}</b><span>${esc(promoFine(c))}</span></span>` +
    `<em>Ver produtos participantes ${icon('arrow', 16)}</em></a></section>`;
}

/**
 * Promessas de pagamento que o checkout cumpre: textos do painel com parcelas ("6x sem juros") viram o
 * parcelamento real do Mercado Pago; brinde fica a cargo da promoção (nunca uma promessa solta).
 */
const INSTALLMENT_CLAIM = /\b\d{1,2}\s*x\b|parcel|sem\s+juros/i;
export function truthfulPerk(text, q) {
  if (/brinde/i.test(text)) return null;
  if (!INSTALLMENT_CLAIM.test(text)) return text;
  if (!cardPayments) return null;
  if (q?.maxInterestFree > 1) return `Em até ${q.maxInterestFree}x sem juros no cartão`;
  if (q?.last?.n > 1) return `Parcele em até ${q.last.n}x no cartão`;
  return 'Cartão de crédito à vista ou parcelado';
}

/** "Promoções especiais": campanhas vigentes de brinde ou desconto, com a condição real e a data de fim. */
function campaignCards(campaigns, base, c = {}) {
  campaigns = campaigns.filter((c) => !c.featured);
  if (!campaigns.length) return '';
  return `<section class="wrap section campaigns" aria-labelledby="camp-title"><div class="sec-head"><div><p class="kicker">${esc(c.kicker || 'Promoções especiais')}</p>` +
    `<h2 id="camp-title">${esc(c.title || 'Vantagens em vigor')}</h2>${c.text ? `<p class="sec-lede">${esc(c.text)}</p>` : ''}</div></div><div class="campaign-cards">` +
    campaigns.map((c) => `<a class="campaign-card campaign-card--${c.benefit === 'gift' ? 'gift' : 'off'}" href="${esc(campaignHref(c, c.first_product))}">` +
      (c.benefit === 'gift' && c.gift_image && base ? `<span class="campaign-art">${imageFor({ storage_key: c.gift_image, alt_text: '' }, base, { sizes: '160px' })}</span>` : `<span class="campaign-art campaign-art--icon" aria-hidden="true">${icon(c.benefit === 'gift' ? 'box' : 'tag', 36)}</span>`) +
      `<span class="campaign-copy"><small>${c.benefit === 'gift' ? 'Brinde' : 'Desconto no carrinho'}</small><b>${esc(c.headline || c.name)}</b>` +
      `<span>${esc(fecharFrase(campaignLabel(c, brl)))} ${esc(promoFine(c))}</span>` +
      `<em>Ver produtos ${icon('arrow', 16)}</em></span></a>`).join('') + '</div></section>';
}

function editorial(products, base, c = {}) {
  // Só categorias com texto editorial cadastrado (categoryStory); sem nenhum, a seção não aparece.
  if (!categoryGuide.some(([slug]) => categoryStory[slug])) return '';
  return '<section class="editorial" aria-labelledby="editorial-title"><div class="wrap">' +
    `<div class="editorial-head"><p class="kicker">${esc(c.kicker || 'Guia rápido')}</p><h2 id="editorial-title" class="display">${c.title ? displayTitle(c.title) : 'PARA CADA JOGO,<br><span>UMA ESCOLHA.</span>'}</h2>` +
    `<p>${esc(c.text || 'O piso define a chuteira. Usar o modelo certo melhora a aderência, o conforto e reduz o risco de lesão.')}</p></div>` +
    '<div class="surfaces">' + categoryGuide.filter(([slug]) => categoryStory[slug]).map(([slug], i) => {
      const s = categoryStory[slug];
      const sample = products.find((p) => p.slug === categorySample[slug]) ?? products.find((p) => slugify(p.category_name) === slug);
      return `<article class="surface surface--${esc(slug)}"><div class="surface-art" aria-hidden="true">${sample ? imageFor({ ...sample, alt_text: '' }, base, { sizes: '(min-width: 900px) 22vw, 45vw' }) : ''}</div>` +
        `<p class="surface-n">0${i + 1} · ${esc(s.surface)}</p><h3>${esc(s.title)}</h3><p>${esc(s.text)}</p><a class="link-arrow" href="${categoryLink(slug)}">Ver ${esc(s.title.toLowerCase())} ${icon('arrow', 16)}</a></article>`;
    }).join('') + '</div></div></section>';
}

function reviewsSection(data, c = {}) {
  if (!data?.count) {
    return '<section class="wrap section social-proof social-proof--invite" aria-labelledby="reviews-title"><div class="invite">' +
      `<div class="invite-stars" aria-hidden="true">${stars(5, { size: 22, label: false })}</div>` +
      `<p class="kicker">${esc(c.kicker || 'Avaliações de clientes')}</p><h2 id="reviews-title" class="display">${c.title ? displayTitle(c.title) : 'SUA OPINIÃO<br><span>ENTRA EM CAMPO.</span>'}</h2>` +
      `<p>${esc(c.text || `Estamos começando a reunir as avaliações de quem já joga com uma chuteira da ${site.name}. Comprou com a gente? Avalie na página do produto: compras conferidas pelo número do pedido recebem o selo de compra verificada.`)}</p>` +
      '<a class="button button--primary" href="/catalogo">Encontrar meu modelo ' + icon('arrow') + '</a></div></section>';
  }
  const date = (d) => new Date(d).toLocaleDateString('pt-BR', { timeZone: 'UTC' });
  return `<section class="wrap section social-proof" aria-labelledby="reviews-title"><div class="sec-head"><div><p class="kicker">${esc(c.kicker || 'Quem comprou, aprova')}</p>` +
    `<h2 id="reviews-title">${esc(c.title || 'Avaliações de clientes')}</h2></div><p class="score"><b>${esc(String(data.avg).replace('.', ','))}</b>${stars(data.avg, { size: 18 })}<span>${data.count} ${data.count === 1 ? 'avaliação' : 'avaliações'}</span></p></div>` +
    '<div class="review-cards">' + data.items.map((r) => `<figure class="review-card">${stars(r.rating, { size: 14 })}` +
      (r.title ? `<h3>${esc(r.title)}</h3>` : '') + `<blockquote>${esc(r.comment.length > 260 ? r.comment.slice(0, 257) + '…' : r.comment)}</blockquote>` +
      `<figcaption><b>${esc(r.public_name)}</b>${r.verified_purchase ? `<span class="verified">${icon('check', 14)} Compra verificada</span>` : ''}<small>${esc(date(r.reviewed_at))} · <a href="${route(r.slug)}#avaliacoes">${esc(r.product_name)}</a></small></figcaption></figure>`).join('') +
    '</div></section>';
}

/** Último passo da home: levar direto à escolha (categorias) ou ao catálogo completo. */
function finalCall(c = {}) {
  return '<section class="final-call" aria-labelledby="final-title"><div class="wrap final-call-inner"><div>' +
    `<p class="kicker">${esc(c.kicker || 'Pronto para jogar?')}</p><h2 id="final-title" class="display">${c.title ? displayTitle(c.title) : 'ESCOLHA A SUA<br><span>E ENTRE EM CAMPO.</span>'}</h2>` +
    `<p>${esc(c.text || `${site.slogan} Numeração do 32 ao 46, pagamento via ${payMethodsText} e 7 dias para arrependimento.`)}</p></div>` +
    '<nav class="final-links" aria-label="Comprar por modalidade">' + categoryGuide.map(([slug, name]) => `<a href="${categoryLink(slug)}">${esc(name)} ${icon('arrow', 18)}</a>`).join('') +
    `<a class="button button--primary button--lg" href="/catalogo">Ver todas as chuteiras ${icon('arrow')}</a></nav></div></section>`;
}

function promoBanners(items, base) {
  const list = items.filter((p) => p.active && isLive(p));
  if (!list.length) return '';
  return `<section class="wrap section promos promos--${list.length}">` + list.map((p) =>
    `<a class="promo" href="${esc(p.href)}">${p.image_key && base ? imageFor({ storage_key: p.image_key, alt_text: '' }, base, { sizes: '(min-width: 900px) 50vw, 100vw', className: 'promo-photo' }) : '<span class="promo-art" aria-hidden="true"></span>'}` +
    `<span class="promo-copy"><b>${esc(p.title)}</b>${p.text ? `<span>${esc(p.text)}</span>` : ''}<em>${esc(p.label)} ${icon('arrow', 18)}</em></span></a>`).join('') + '</section>';
}

/** Seções da home com a faixa "Quem comprou, recebeu" logo depois da primeira prateleira de produtos que aparece. */
const SHELVES = ['destaques', 'premium', 'mais-vendidos', 'novidades', 'ofertas'];
function homeSections(rendered, strip) {
  if (!strip) return rendered.map(([, html]) => html).join('');
  const at = rendered.findIndex(([id, html]) => SHELVES.includes(id) && html);
  if (at < 0) rendered.push(['clientes', strip]); else rendered.splice(at + 1, 0, ['clientes', strip]);
  return rendered.map(([, html]) => html).join('');
}

function home({ settings, recent, bestSellers, offers, featured, heroPool = [], picks, reviews, ratings, promos, tags = {}, premium = [], gear = [], gearDepts = [], campaigns = [], shortcuts = {}, conversion = {}, customersStrip = () => '' }, base, ui = {}, { preview = false } = {}) {
  const heroProducts = [...heroPool, ...featured, ...recent.products];
  const extra = { ratings, promos, tags };
  const hasCollection = (slug) => (ui.menu?.collections ?? []).some((c) => c.slug === slug);
  // Textos de cada seção editáveis no painel (vazio = texto padrão abaixo).
  const copy = (id) => settings.sections.find((s) => s.id === id) ?? {};
  const txt = (id, d) => ({ kicker: copy(id).kicker || d.kicker, title: copy(id).title || d.title, lede: copy(id).text || '' });
  const blocks = {
    beneficios: () => benefitsBar(),
    categorias: () => `<section class="wrap section cats-section" aria-labelledby="cats-title"><div class="sec-head"><div><p class="kicker">${esc(copy('categorias').kicker || 'Compre por modalidade')}</p>` +
      `<h2 id="cats-title" class="display">${copy('categorias').title ? displayTitle(copy('categorias').title) : 'ESCOLHA <span>SEU CAMPO.</span>'}</h2>${copy('categorias').text ? `<p class="sec-lede">${esc(copy('categorias').text)}</p>` : ''}</div><a class="link-arrow" href="/guia">Qual é o meu piso? ` + icon('arrow', 18) + '</a></div>' +
      `<div class="rail" data-rail><button type="button" class="rail-btn rail-btn--prev" data-rail-step="-1" aria-label="Categorias anteriores" hidden>${icon('back', 20)}</button>` +
      `<div class="categories categories--circles categories--${Object.keys(shortcuts).length ? 'many' : 'four'}" data-rail-track>${categoryTiles(picks, base, settings, shortcuts)}</div>` +
      `<button type="button" class="rail-btn rail-btn--next" data-rail-step="1" aria-label="Próximas categorias" hidden>${icon('arrow', 20)}</button></div></section>`,
    destaques: () => shelf({ id: 'sel-title', ...txt('destaques', { kicker: 'Chuteiras em destaque', title: 'Chuteiras que merecem entrar em campo' }), href: departmentLink('chuteiras'), products: (featured.length ? featured : recent.products).slice(0, 8), base, ...extra }),
    premium: () => premiumShelf(premium, base, extra, copy('premium')),
    clientes: () => customersStrip(copy('clientes')),
    'mais-vendidos': () => shelf({ id: 'mv-title', ...txt('mais-vendidos', { kicker: 'Os preferidos', title: 'Mais vendidos' }), href: hasCollection('mais-vendidos') ? collectionLink('mais-vendidos') : '/catalogo?ordem=mais-vendidos', products: bestSellers, base, ...extra }),
    novidades: () => shelf({ id: 'new-title', ...txt('novidades', { kicker: 'Acabaram de chegar', title: 'Novidades' }), href: hasCollection('novidades') ? collectionLink('novidades') : '/catalogo?ordem=recentes', products: recent.products.slice(0, 8), base, ...extra }),
    ofertas: () => shelf({ id: 'off-title', ...txt('ofertas', { kicker: 'Preço especial', title: 'Ofertas' }), href: '/catalogo?promocao=1', linkText: 'Ver ofertas', products: offers, base, ...extra }),
    // Título e link seguem os departamentos que têm produto (nunca levam a uma página vazia).
    'bolas-acessorios': () => shelf({ id: 'gear-title', ...txt('bolas-acessorios', { kicker: 'Complete seu jogo', title: gearDepts.length === 1 ? gearDepts[0].name : 'Bolas e acessórios' }), href: gearDepts[0]?.href ?? '/catalogo', linkText: 'Ver ' + String(gearDepts[0]?.name ?? 'produtos').toLowerCase(), products: gear, base, ...extra, className: 'shelf--gear' }),
    'promocoes-especiais': () => campaignCards(campaigns, base, copy('promocoes-especiais')),
    promo: () => promoBanners(settings.promo_banners, base),
    editorial: () => editorial(picks, base, copy('editorial')),
    avaliacoes: () => reviewsSection(reviews, copy('avaliacoes')),
    confianca: () => trustGrid(copy('confianca')),
    chamada: () => finalCall(copy('chamada')),
  };
  return layout({ cart: ui.cart, topbar: settings.topbar, menu: ui.menu,
    title: 'Chuteiras de campo, society, futsal e trava mista',
    description: `${site.slogan} Chuteiras de campo, society, futsal e trava mista com numeração do 32 ao 46.`,
    jsonLd: preview ? null : siteJsonLd(publicOrigin),
    robots: preview ? 'noindex,nofollow' : null,
    whatsappContext: `Olá! Vim pelo site da ${site.name} e gostaria de tirar uma dúvida.`,
    bodyClass: 'page-home',
    body: (preview ? '<p class="preview-flag">Pré-visualização do rascunho · não publicado</p>' : '') +
      (hero(settings.banners, heroProducts, base) || `<h1 class="visually-hidden">${esc(site.name)}: chuteiras de campo, society, futsal e trava mista</h1>`) + '<!--lembrete-carrinho-->' +
      promoMain(settings.promo, base) +
      (conversion.countdown?.places.includes('home') ? countdownBlock(conversion.countdown) : '') +
      homeSections(settings.sections.filter((s) => s.active).map((s) => [s.id, blocks[s.id]?.() ?? ''])),
  });
}

/* ------------------------------------------------------------------ CATÁLOGO */
/** Link de uma página da listagem. Em /colecao/<slug> o caminho já define a coleção (não repete no endereço). */
function pageHref(f, p, extra = {}) {
  const g = { ...f, ...extra };
  const own = !g.basePath;
  return (g.basePath ?? '/catalogo') + '?' + new URLSearchParams(Object.entries({
    q: g.q, departamento: own ? g.department : '', categoria: g.category, marca: g.brand, numero: g.size, campo: g.pitch, cor: g.color, min: val(g.min), max: val(g.max),
    modelo: g.model, disponivel: g.available ? '1' : '', promocao: own && g.sale ? '1' : '', ordem: g.order === (g.defaultOrder ?? 'relevancia') ? '' : g.order, pagina: p > 1 ? String(p) : '',
  }).filter(([, v]) => v)).toString();
}

function filtersForm(f, meta, view) {
  const cats = new Map(view.tabs.filter(([slug]) => slug).map(([slug, name]) => [slug, name]));
  meta.categories.forEach((x) => { if (!cats.has(x.slug)) cats.set(x.slug, x.name); });
  const radio = (name, value, label, checked) => `<label class="opt"><input type="radio" name="${name}" value="${esc(value)}"${checked ? ' checked' : ''}><span>${esc(label)}</span></label>`;
  const range = priceRanges.find(([a, b]) => val(f.min) === (a ? Number(a).toFixed(2) : '') && val(f.max) === (b ? Number(b).toFixed(2) : ''));
  const sizes = ordenarVariacoes(meta.sizes.filter((x) => x !== 'Único'));
  const sizeLabel = view.footwear ? 'Numeração' : nomeVariacao(sizes);
  return `<form class="filters" id="filtros" action="${esc(f.basePath ?? '/catalogo')}" method="get" data-filters>
  <div class="filters-head"><h2>Filtrar</h2><button class="icon-btn" type="button" data-close-filters aria-label="Fechar filtros">${icon('close', 22)}</button></div>
  <div class="filters-body">
  ${f.department && !f.basePath ? `<input type="hidden" name="departamento" value="${esc(f.department)}">` : ''}
  ${f.model ? `<input type="hidden" name="modelo" value="${esc(f.model)}">` : ''}
  <label class="filter-search"><span class="visually-hidden">Buscar no catálogo</span>${icon('search', 18)}<input id="busca-catalogo" type="search" name="q" maxlength="100" placeholder="Modelo, marca ou cor" value="${esc(f.q)}"></label>
  <fieldset><legend>Categoria</legend><div class="opts">${radio('categoria', '', 'Todos', !f.category)}${[...cats].map(([k, n]) => radio('categoria', k, n, f.category === k)).join('')}</div></fieldset>
  ${meta.brands.length ? `<fieldset><legend>Marca</legend><div class="opts">${radio('marca', '', 'Todas', !f.brand)}${meta.brands.map((x) => radio('marca', x.slug, x.name, f.brand === x.slug)).join('')}</div></fieldset>` : ''}
  ${sizes.length ? `<fieldset><legend>${sizeLabel}</legend><div class="size-filter">${radio('numero', '', 'Todas', !f.size)}${sizes.map((x) => radio('numero', x, x, f.size === x)).join('')}</div></fieldset>` : ''}
  ${meta.colors?.length > 1 || f.color ? `<fieldset><legend>Cor</legend><div class="color-filter">${radio('cor', '', 'Todas', !f.color)}${(meta.colors ?? []).map((x) => `<label class="opt opt--color"><input type="radio" name="cor" value="${esc(x.key)}"${f.color === x.key ? ' checked' : ''}><span><i class="swatch swatch--${esc(x.key)}" aria-hidden="true"></i>${esc(x.name)}</span></label>`).join('')}</div></fieldset>` : ''}
  ${meta.pitches.length && view.footwear ? `<fieldset><legend>Tipo de piso</legend><div class="opts">${radio('campo', '', 'Todas', !f.pitch)}${meta.pitches.map((x) => radio('campo', x, x, f.pitch === x)).join('')}</div></fieldset>` : ''}
  <fieldset><legend>Preço</legend><div class="opts opts--stack">${priceRanges.map(([a, b, label]) => `<a class="opt-link${range && range[2] === label ? ' is-on' : ''}" href="${esc(pageHref(f, 1, { min: a ? Number(a) * 100 : null, max: b ? Number(b) * 100 : null }))}">${esc(label)}</a>`).join('')}</div>
    <div class="price-row"><label>Mín. (R$)<input name="min" value="${val(f.min)}" inputmode="decimal" placeholder="0" maxlength="10"></label><label>Máx. (R$)<input name="max" value="${val(f.max)}" inputmode="decimal" placeholder="Sem limite" maxlength="10"></label></div></fieldset>
  <fieldset><legend>Disponibilidade</legend>
    <label class="switch"><input type="checkbox" name="disponivel" value="1"${f.available ? ' checked' : ''}><span>Somente com estoque</span></label>
    ${f.basePath ? '' : `<label class="switch"><input type="checkbox" name="promocao" value="1"${f.sale ? ' checked' : ''}><span>Somente ofertas</span></label>`}</fieldset>
  ${f.order !== (f.defaultOrder ?? 'relevancia') ? `<input type="hidden" name="ordem" value="${esc(f.order)}">` : ''}
  </div>
  <div class="filters-foot"><a class="button button--ghost" href="${esc(f.basePath ?? (f.department ? departmentLink(f.department) : '/catalogo'))}">Limpar</a><button class="button button--primary" type="submit">Ver resultados</button></div></form>`;
}

/**
 * Título, abas e textos da listagem conforme o contexto: categoria, departamento, coleção ou catálogo todo.
 * Tudo vem do menu real (categorias sem produto não aparecem).
 */
function catalogView(f, menu, collection) {
  const depts = menu?.departments ?? [];
  const deptOf = (slug) => depts.find((d) => d.categories.some((c) => c.slug === slug));
  const dept = f.department ? depts.find((d) => d.key === f.department) : f.category ? deptOf(f.category) : null;
  const deptKey = dept?.key ?? (f.department || (f.category && !deptOf(f.category) && categoryGuide.some(([s]) => s === f.category) ? 'kits' : ''));
  const footwear = deptKey === 'chuteiras';
  const kits = !deptKey || deptKey === 'kits';
  const catName = f.category ? (dept?.categories.find((c) => c.slug === f.category)?.name ?? categoryGuide.find(([s]) => s === f.category)?.[1] ?? 'Catálogo') : '';
  const deptName = dept?.name ?? DEPARTMENTS.find(([k]) => k === deptKey)?.[1] ?? '';
  const onlyBoots = depts.length <= 1;
  const story = categoryStory[f.category];
  const title = collection ? collection.name : catName || (f.department ? deptName : f.sale ? 'Ofertas' : onlyBoots ? 'Todos os kits' : 'Todos os produtos');
  const tabsSource = dept ?? (kits ? depts.find((d) => d.key === 'kits') : null);
  const tabs = tabsSource
    ? [['', 'Todas'], ...tabsSource.categories.map((c) => [c.slug, c.short ?? c.name])]
    : kits && categoryGuide.length > 1 ? [['', 'Todas'], ...categoryGuide.map(([slug, name]) => [slug, name])] : [];
  const lede = collection?.description || (story ? story.text
    : catName ? `${catName}: escolha o kit e a série, pague via ${payMethodsText} e receba em casa.`
      : f.department && !kits ? `${deptName} com estoque real por item e pagamento via ${payMethodsText}.`
        : 'Kits de material escolar para Educação Infantil, 1º ao 5º ano e 6º ao 9º ano.');
  const seoTitle = collection ? collection.name
    : f.category ? (footwear && story ? `Chuteiras de ${catName.toLowerCase()}` : catName)
      : f.department ? (footwear ? 'Chuteiras de futebol' : deptName) : f.sale ? 'Ofertas' : onlyBoots ? 'Kits de material escolar' : 'Catálogo';
  return { dept, deptKey, footwear, title, tabs, lede, story, seoTitle, deptName };
}

function catalog(f, data, meta, base, ui = {}, { ratings = {}, promos = {}, tags = {}, topbar = null, collection = null } = {}) {
  const view = catalogView(f, ui.menu, collection);
  const totalPages = Math.min(maxPage, Math.ceil(data.total / pageSize));
  const invalidRange = f.min !== null && f.max !== null && f.min > f.max;
  const { title, story } = view;
  const brandName = meta.brands.find((b) => b.slug === f.brand)?.name;
  const unit = view.footwear ? ['chuteira', 'chuteiras'] : ['produto', 'produtos'];
  const premium = collection?.slug === 'premium';
  const chips = [
    f.q && ['q', `“${f.q}”`], f.category && ['category', title], f.brand && ['brand', brandName ?? f.brand], f.size && ['size', (view.footwear ? 'Nº ' : isSerie(f.size) ? '' : 'Tam. ') + f.size],
    f.pitch && ['pitch', f.pitch], f.color && ['color', 'Cor: ' + (COLOR_FILTERS.find(([k]) => k === f.color)?.[1] ?? f.color)], f.min != null && ['min', 'A partir de ' + brl(f.min)], f.max != null && ['max', 'Até ' + brl(f.max)],
    f.available && ['available', 'Com estoque'], f.sale && !f.basePath && ['sale', 'Ofertas'],
    f.model && ['model', 'Todas as cores' + (data.products[0] ? ': ' + data.products[0].product_name : '')],
  ].filter(Boolean);
  const activeCount = chips.filter(([k]) => k !== 'category').length;
  const pages = () => {
    const nums = [...new Set([1, f.page - 1, f.page, f.page + 1, totalPages])].filter((n) => n >= 1 && n <= totalPages).sort((a, b) => a - b);
    let last = 0;
    return nums.map((n) => { const gap = n - last > 1 ? '<span class="gap">…</span>' : ''; last = n;
      return gap + (n === f.page ? `<span aria-current="page">${n}</span>` : `<a href="${esc(pageHref(f, n))}">${n}</a>`); }).join('');
  };
  const crumbs = '<nav class="crumb" aria-label="Você está em"><a href="/">Início</a><span>/</span>' +
    (collection ? `<span>Coleções</span><span>/</span><span>${esc(collection.name)}</span>`
      : f.category ? `<a href="${esc(view.dept?.href ?? '/catalogo')}">${esc(view.deptName || 'Kits escolares')}</a><span>/</span><span>${esc(title)}</span>`
        : `<span>${esc(view.deptName || title)}</span>`) + '</nav>';
  const activeNav = collection ? 'colecao-' + collection.slug : f.category || (f.department ? (view.dept?.categories.length > 1 ? f.department : f.department) : f.sale ? 'ofertas' : '');
  return layout({ cart: ui.cart, topbar, menu: ui.menu,
    title: view.seoTitle,
    description: collection ? `${collection.name}: ${collection.description || `seleção da ${site.name}`}`.slice(0, 160)
      : story ? `Chuteiras de ${story.title.toLowerCase()} para ${story.surface.toLowerCase()}. ${story.text}` : view.footwear ? 'Chuteiras de campo, society, futsal e trava mista com filtros por marca, numeração e preço.' : `${title} na ${site.name}, com estoque real e pagamento via ${payMethodsText}.`,
    active: activeNav,
    bodyClass: 'page-catalog' + (premium ? ' page-premium' : ''),
    analyticsEvent: f.q ? { name: 'search', payload: { search_term: f.q, results: data.total } } : null,
    body: '<!--lembrete-carrinho-->' + `<section class="catalog-hero${f.category ? ' catalog-hero--' + esc(f.category) : ''}${premium ? ' catalog-hero--premium' : ''}"><div class="wrap">` +
      crumbs +
      (premium ? '<p class="kicker">Coleção exclusiva</p>' : '') +
      `<h1 class="display">${premium ? 'CHUTEIRAS <span>PREMIUM.</span>' : esc(title.toUpperCase())}</h1>` +
      `<p class="lede">${esc(view.lede)}</p>` +
      (premium && data.total ? `<ul class="premium-facts"><li><b>${data.total}</b> ${data.total === 1 ? 'modelo selecionado' : 'modelos selecionados'}</li>${meta.brands.length ? `<li><b>${meta.brands.length}</b> ${meta.brands.length === 1 ? 'marca' : 'marcas'}: ${esc(meta.brands.map((b) => b.name).join(', '))}</li>` : ''}<li>Mesmas numerações, estoque e preço da categoria de cada modelo</li></ul>` : '') +
      (ui.collectionCampaigns?.length ? `<ul class="premium-perks">${ui.collectionCampaigns.map((c) => `<li>${icon(c.benefit === 'gift' ? 'box' : 'tag', 16)} ${esc(campaignLabel(c, brl))}</li>`).join('')}</ul>` : '') +
      (view.tabs.length > 1 ? '<nav class="catalog-tabs" aria-label="Categorias">' +
        view.tabs.map(([slug, name]) => `<a href="${esc(pageHref({ ...f, category: slug }, 1))}"${f.category === slug ? ' aria-current="page"' : ''}>${esc(name)}</a>`).join('') + '</nav>' : '') +
      '</div></section>' +
      '<section class="wrap catalog-wrap"><div class="catalog-layout">' +
      `<details class="filter-panel" open data-collapse-mobile data-active-filters="${activeCount ? 1 : 0}"><summary class="button button--ghost filter-toggle">${icon('filter', 18)} Filtrar${activeCount ? ` <b class="count">${activeCount}</b>` : ''}</summary>` + filtersForm(f, meta, view) + '</details>' +
      '<div class="catalog-results">' +
      `<div class="toolbar"><p class="results" aria-live="polite"><b>${data.total}</b> ${data.total === 1 ? unit[0] : unit[1]}</p>` +
      `<label class="sort">Ordenar por <select name="ordem" form="filtros" data-autosubmit>${labelSort.map(([v, t]) => `<option value="${v}"${f.order === v ? ' selected' : ''}>${t}</option>`).join('')}</select></label>` +
      '<noscript><button class="button button--ghost" form="filtros">Ordenar</button></noscript></div>' +
      (chips.length ? `<div class="chips">${chips.map(([key, label]) => `<a class="filter-chip" href="${esc(pageHref({ ...f, [key]: key === 'available' || key === 'sale' ? false : key === 'min' || key === 'max' ? null : '' }, 1))}" aria-label="Remover filtro ${esc(label)}">${esc(label)} ${icon('close', 14)}</a>`).join('')}<a class="chips-clear" href="${esc(f.basePath ?? (f.department ? departmentLink(f.department) : '/catalogo'))}">Limpar tudo</a></div>` : '') +
      (data.products.length
        ? `<div class="grid" data-grid>${data.products.map((p, i) => productCard(p, base, { eager: i < 2, rating: ratings[p.slug], promo: promos[p.slug], tags: tags[p.slug] })).join('')}</div>`
        : invalidRange
          ? emptyState('Confira a faixa de preço', 'O valor mínimo não pode ser maior que o máximo.')
          : emptyState('Nenhum produto encontrado', 'Tente remover algum filtro ou buscar por outro termo.') + `<p class="empty-actions"><a class="button button--primary" href="${esc(departmentLink('chuteiras'))}">Ver todas as chuteiras</a></p>`) +
      (totalPages > 1
        ? `<nav class="pagination" aria-label="Paginação">${f.page > 1 ? `<a class="pg-step" href="${esc(pageHref(f, f.page - 1))}" aria-label="Página anterior">${icon('back', 18)}</a>` : ''}${pages()}${f.page < totalPages ? `<a class="pg-step" href="${esc(pageHref(f, f.page + 1))}" aria-label="Próxima página">${icon('arrow', 18)}</a>` : ''}</nav>`
        : '') +
      '</div></div></section>',
  });
}

/* ------------------------------------------------------------------ PRODUTO */
/**
 * Janela "Tabela de medidas": tabela da marca (Painel → Página inicial → Tabelas de medidas) e como medir.
 * Sem tabela cadastrada para a marca, mostra só o passo a passo e o atendimento (nunca uma tabela inventada).
 */
function sizeChartDialog(p, chart, availableSizes = []) {
  const brand = chart?.name || p.brand_name || '';
  const help = whatsappLink() ? whatsappLink(`Olá! Quero ajuda com a numeração do produto ${p.product_name}.`) : '/contato';
  const table = chart?.rows?.length
    ? `<p class="muted">Medidas ${esc(brand ? 'da ' + brand : '')}. Entre dois números, escolha o maior.</p><div class="size-table-wrap"><table class="size-table">` +
      `<thead><tr><th scope="col">Tamanho${brand ? ' ' + esc(brand) : ''} BR</th><th scope="col">EUR/FR</th><th scope="col">US</th><th scope="col">CM</th></tr></thead><tbody>` +
      chart.rows.map(([br, eur, us, cm]) => `<tr data-chart-size="${esc(br)}"${availableSizes.includes(br) ? '' : ' class="is-off"'}><th scope="row">${esc(br)}</th><td>${esc(eur)}</td><td>${esc(us)}</td><td>${esc(cm)}</td></tr>`).join('') +
      '</tbody></table></div>'
    : `<p class="notice">Ainda não temos a tabela de medidas${brand ? ' da ' + esc(brand) : ''}. Meça a palmilha (passo 1) e <a href="${esc(help)}"${whatsappLink() ? ' target="_blank" rel="noopener"' : ''}>fale com o atendimento</a>: indicamos a numeração certa.</p>`;
  return `<dialog class="size-chart" data-size-chart aria-labelledby="size-chart-title"><div class="size-chart-head"><h2 id="size-chart-title">Tabela de medidas</h2>` +
    `<form method="dialog"><button class="icon-btn" aria-label="Fechar">${icon('close', 22)}</button></form></div><div class="size-chart-body">${table}` +
    '<h3 class="size-chart-how">Como medir</h3><ol class="size-steps">' +
    `<li><span class="size-step-ico">${icon('ruler', 22)}</span><div><b>Meça a palmilha</b><p>Tire a palmilha de uma chuteira ou tênis que fica confortável e meça com uma régua do calcanhar à ponta. Compare os centímetros com a coluna CM.</p></div></li>` +
    `<li><span class="size-step-ico">${icon('tag', 22)}</span><div><b>Confira a etiqueta</b><p>A etiqueta dentro da lingueta de um calçado seu mostra os tamanhos BR, US, EUR e os centímetros (CM). Use como referência.</p></div></li>` +
    `<li><span class="size-step-ico">${icon('check', 22)}</span><div><b>Ou meça o pé</b><p>Com a meia de jogo, apoie o calcanhar na parede, marque a ponta do dedo mais comprido e meça até a parede. Use o pé maior.</p></div></li>` +
    `</ol><p class="size-chart-help">O ajuste varia por modelo. Em dúvida, <a href="${esc(help)}"${whatsappLink() ? ' target="_blank" rel="noopener"' : ''}>pergunte ao atendimento</a> antes de comprar.</p></div></dialog>`;
}

/** Caixa de compra: botões de numeração (esgotadas desativadas), quantidade, carrinho ou compra direta.
 * O preço exibido é só informativo: o servidor recalcula tudo no carrinho e na finalização. */
function buyForm(p, variants, ui) {
  const options = variants.filter((v) => v.available);
  if (!options.length) return '<p class="notice">Todas as opções estão sem estoque no momento. <a href="/contato">Fale com o atendimento</a> para saber de reposição.</p>';
  const manyColors = new Set(variants.map((v) => v.color)).size > 1;
  const payload = { content_ids: [p.slug], content_type: 'product', currency: 'BRL', value: (options[0].sale ?? options[0].price) / 100 };
  const only = options.length === 1 ? options[0] : null;
  const footwear = ui.footwear === true;
  const serie = nomeVariacao(variants.map((v) => v.size)) === 'Série';
  const word = footwear ? 'numeração' : serie ? 'série' : 'tamanho';
  const kind = footwear ? 'Numeração' : serie ? 'Série' : 'Tamanho';
  return '<form class="buy-box" id="comprar" method="post" action="/carrinho/adicionar" data-track-add-to-cart data-track-payload="' + esc(JSON.stringify(payload)) + '">' +
    `<input type="hidden" name="slug" value="${esc(p.slug)}">` +
    (ui.sizeError ? `<p class="notice notice--error" role="alert">Escolha ${word === 'tamanho' ? 'um' : 'uma'} ${word} disponível para continuar.</p>` : '') +
    `<fieldset class="size-picker" data-kind="${esc(kind)}" data-word="${esc(word)}"><legend><span>${footwear ? 'Numeração <small>(BR)</small>' : kind}</span>` +
    // Sem JavaScript o link leva ao guia; com JavaScript abre a janela "Tabela de medidas" (ui.js).
    (footwear ? `<a class="link size-chart-open" href="/guia#tamanhos" data-size-chart-open>${icon('ruler', 16)} Tabela de medidas</a>` : '') + '</legend>' +
    '<div class="size-options">' +
    variants.map((v) => {
      const cents = v.sale ?? v.price;
      const label = esc(v.size) + (manyColors ? `<small>${esc(v.color)}</small>` : '');
      // "Últimas unidades" só com o saldo real desta numeração/cor (estoque ilimitado nunca entra).
      const low = v.available ? lowStockText(ui.lowStock, ui.stock?.[`${v.size}|${v.color}`]) : null;
      return `<label class="size-option${v.available ? '' : ' is-out'}${low ? ' is-low' : ''}"><input type="radio" name="variante" value="${esc(v.size + '|' + v.color)}"` +
        (v.available ? ` data-cents="${cents}"${low ? ` data-low="${esc(low)}"` : ''}${v === options[0] ? ' required' : ''}${only === v ? ' checked' : ''}` : ' disabled') +
        `><span>${label}</span>${v.available ? '' : '<span class="sr-only"> Sem estoque</span>'}</label>`;
    }).join('') + '</div>' +
    `<p class="size-price" data-size-price aria-live="polite">${only ? `${kind} ${esc(only.size)} ${kind === 'Tamanho' ? 'selecionado' : 'selecionada'}.` : `Selecione ${footwear ? 'sua numeração' : serie ? 'a série' : 'o tamanho'} para continuar.`}</p>` +
    (() => { const t = only ? lowStockText(ui.lowStock, ui.stock?.[`${only.size}|${only.color}`]) : null;
      return ui.lowStock ? `<p class="low-stock" data-low-stock aria-live="polite"${t ? '' : ' hidden'}>${icon('bolt', 16)} <span>${esc(t ?? '')}</span></p>` : ''; })() +
    '</fieldset>' +
    `<div class="qty-row"><label class="qty-field"><span>Quantidade</span><span class="stepper"><button type="button" class="icon-btn" data-step="-1" aria-label="Diminuir quantidade">${icon('minus', 18)}</button><input type="number" name="quantidade" min="1" max="10" value="1" inputmode="numeric"><button type="button" class="icon-btn" data-step="1" aria-label="Aumentar quantidade">${icon('plus', 18)}</button></span></label>` +
    `<p class="stock-note">${icon('check', 16)} ${options.length === variants.length ? (footwear ? 'Todas as numerações disponíveis' : serie ? 'Todas as séries disponíveis' : 'Disponível') : `Disponível: ${esc([...new Set(options.map((v) => v.size))].join(', '))}`}</p></div>` +
    `<div class="buy-actions"><button class="button button--buy button--lg" name="destino" value="finalizar">Comprar agora ${icon('arrow')}</button>` +
    `<button class="button button--dark button--lg" name="destino" value="carrinho">${icon('bag')} Adicionar ao carrinho</button></div>` +
    (whatsappLink() ? `<a class="button button--whats button--lg" href="${esc(whatsappLink(`Olá! Quero comprar o produto ${p.product_name}.`))}" target="_blank" rel="noopener" data-whats-buy data-whats-product="${esc(p.product_name)}" data-whats-link="${esc(route(p.slug))}">${icon('whatsapp')} Comprar pelo WhatsApp</a>` : '') +
    `<button type="button" class="link-button compare-toggle" data-compare="${esc(p.slug)}" data-compare-name="${esc(p.product_name)}" aria-pressed="false" hidden>${icon('swap', 16)} <span>Comparar com outros modelos</span></button></form>`;
}

/** Tudo o que o cliente precisa saber antes de comprar, na própria página (só informações reais e configuradas). */
function deliveryBox() {
  // O cálculo de entrega por CEP fica logo abaixo do botão Comprar (shippingCalcBox, server/frete.mjs).
  return '<section class="pdp-facts" aria-labelledby="facts-title"><h2 id="facts-title" class="visually-hidden">Entrega, pagamento e trocas</h2><ul class="pdp-perks">' +
    shippingOptions.map((o) => `<li>${icon(o.cents ? 'bolt' : 'truck')}<span><b>${/frete/i.test(o.name) ? '' : 'Frete: '}${esc(o.name)}${o.cents ? ' · ' + esc(brl(o.cents)) : ''}</b>Prazo estimado: ${esc(o.prazo)} após a confirmação do pagamento, para todo o Brasil</span></li>`).join('') +
    (cardPayments
      ? `<li>${icon('card')}<span><b>Formas de pagamento: Pix ou cartão de crédito</b>Confirmação automática; o pedido segue para separação. <a href="/termos">Como funciona</a></span></li>`
      : `<li>${icon('pix')}<span><b>Forma de pagamento: Pix</b>Aprovação automática pelo banco; o pedido segue para separação. <a href="/termos">Como funciona</a></span></li>`) +
    `<li>${icon('swap')}<span><b>Trocas e devoluções</b>7 dias de arrependimento após o recebimento (CDC). <a href="/trocas-e-devolucoes">Ver política</a></span></li>` +
    `<li>${icon('chat')}<span><b>Atendimento</b>${site.support.hours ? esc(site.support.hours) + '. ' : ''}<a href="/contato">Falar com a loja</a></span></li></ul></section>`;
}

// De onde veio a avaliação (migração 052). Transparência para quem lê: depoimentos trazidos de outros canais aparecem assim.
const CANAIS = { whatsapp: 'enviada pelo WhatsApp', instagram: 'enviada pelo Instagram', marketplace: 'feita em marketplace', email: 'enviada por e-mail', loja: 'feita na loja física' };

/** Página /avaliar/<token>: o cliente avalia os produtos do pedido entregue (sem login; o link é o comprovante). */
function avaliarPedidoPage(d, { errors = [], draft = {}, pronto = null } = {}) {
  const head = `<p class="kicker">Pedido Nº ${esc(String(d.numero))}</p><h1>${d.nome ? esc(d.nome) + ', como' : 'Como'} foi a sua chuteira?</h1>`;
  if (pronto || d.respondido) {
    const cupom = pronto?.cupom ?? d.cupom;
    return `<section class="wrap block narrow avaliar-pedido">${head}<p class="notice notice--ok" role="status">${icon('check')} Obrigado! ${pronto ? 'Sua avaliação foi recebida e' : 'Recebemos sua avaliação. Ela'} aparece na loja depois da moderação.</p>` +
      (cupom ? `<div class="cupom-presente"><p>Seu cupom de agradecimento:</p><p class="cupom-codigo">${esc(cupom)}</p><p class="muted">Use no carrinho da próxima compra. Vale nas regras do cupom.</p></div>` : '') +
      '<p><a class="button button--primary" href="/">Voltar para a loja</a></p></section>';
  }
  const pendentes = d.produtos.filter((p) => !p.avaliado);
  return `<section class="wrap block narrow avaliar-pedido">${head}<p class="muted">Sua opinião ajuda outros jogadores a escolher. Avalie um ou mais produtos; a avaliação recebe o selo de compra verificada.</p>` +
    (errors.length ? `<div class="notice notice--error" role="alert"><ul>${errors.map((e) => `<li>${esc(e)}</li>`).join('')}</ul></div>` : '') +
    '<form method="post" class="stack-form">' +
    pendentes.map((p) => `<fieldset class="avaliar-item"><legend>${esc(p.nome)}${p.tamanho ? ` <small class="muted">· numeração ${esc(p.tamanho)}</small>` : ''}</legend>` +
      '<fieldset class="rate-input"><legend>Sua nota</legend>' + [5, 4, 3, 2, 1].map((n) => `<input type="radio" id="nota-${esc(p.slug)}-${n}" name="nota_${esc(p.slug)}" value="${n}"${Number(draft['nota_' + p.slug]) === n ? ' checked' : ''}><label for="nota-${esc(p.slug)}-${n}" title="${n} de 5">${icon('star', 26)}<span class="sr-only">${n} ${n === 1 ? 'estrela' : 'estrelas'}</span></label>`).join('') + '</fieldset>' +
      `<label>Título (opcional)<input name="titulo_${esc(p.slug)}" maxlength="120" value="${esc(draft['titulo_' + p.slug] ?? '')}"></label>` +
      `<label>Sua avaliação<textarea name="comentario_${esc(p.slug)}" rows="4" maxlength="2000" placeholder="Conforto, numeração, aderência no piso…">${esc(draft['comentario_' + p.slug] ?? '')}</textarea></label></fieldset>`).join('') +
    (d.produtos.length > pendentes.length ? `<p class="muted">${d.produtos.length - pendentes.length} produto(s) deste pedido já avaliado(s).</p>` : '') +
    `<label>Como seu nome deve aparecer<input name="nome" maxlength="60" required placeholder="Ex.: Rafael S." value="${esc(draft.nome ?? d.nome ?? '')}"></label>` +
    `<label class="check"><input type="checkbox" name="aceite" required><span>Autorizo a ${site.name} a publicar meu nome público e minha avaliação após moderação.</span></label>` +
    '<button class="button button--primary button--lg">Enviar avaliação</button></form></section>';
}

function reviewsBlock(p, reviews, ui) {
  const rf = { avaliacoes: ui.reviewOrder || 'recentes', nota: ui.reviewStars || '', verificadas: ui.reviewVerified ? '1' : '' };
  const rhref = (patch) => {
    const q = new URLSearchParams(Object.entries({ ...rf, ...patch }).filter(([k, v]) => v && !(k === 'avaliacoes' && v === 'recentes')));
    return route(p.slug) + (q.size ? '?' + q : '') + '#avaliacoes';
  };
  const sortLink = (key, label) => `<a href="${esc(rhref({ avaliacoes: key }))}"${rf.avaliacoes === key ? ' aria-current="true"' : ''}>${label}</a>`;
  const date = (d) => new Date(d).toLocaleDateString('pt-BR', { timeZone: 'UTC' });
  const form = '<details class="review-form"' + (ui.reviewErrors?.length || ui.reviewPedido ? ' open' : '') + `><summary class="button button--ghost">${icon('star', 18)} Escrever uma avaliação</summary>` +
    `<form method="post" action="${route(p.slug)}/avaliar" class="stack-form">` +
    (ui.reviewErrors?.length ? `<div class="notice notice--error" role="alert"><ul>${ui.reviewErrors.map((e) => `<li>${esc(e)}</li>`).join('')}</ul></div>` : '') +
    '<fieldset class="rate-input"><legend>Sua nota</legend>' + [5, 4, 3, 2, 1].map((n) => `<input type="radio" id="nota-${n}" name="nota" value="${n}" required${Number(ui.reviewDraft?.nota) === n ? ' checked' : ''}><label for="nota-${n}" title="${n} de 5">${icon('star', 26)}<span class="sr-only">${n} ${n === 1 ? 'estrela' : 'estrelas'}</span></label>`).join('') + '</fieldset>' +
    `<label>Como seu nome deve aparecer<input name="nome" maxlength="60" required placeholder="Ex.: Rafael S." value="${esc(ui.reviewDraft?.nome ?? '')}"></label>` +
    `<label>Título (opcional)<input name="titulo" maxlength="120" value="${esc(ui.reviewDraft?.titulo ?? '')}"></label>` +
    `<label>Sua avaliação<textarea name="comentario" rows="4" minlength="10" maxlength="2000" required placeholder="Conforto, numeração, aderência no piso…">${esc(ui.reviewDraft?.comentario ?? '')}</textarea></label>` +
    '<div class="two"><label>Número do pedido (opcional)<input name="pedido" inputmode="numeric" maxlength="12" value="' + esc(ui.reviewDraft?.pedido ?? ui.reviewPedido ?? '') + '"></label><label>E-mail da compra (opcional)<input name="email" type="email" maxlength="160"></label></div>' +
    '<p class="muted">Com o número do pedido e o e-mail da compra, conferimos o pedido e a avaliação recebe o selo de compra verificada. Esses dados não são publicados.</p>' +
    `<label class="check"><input type="checkbox" name="aceite" required><span>Autorizo a ${site.name} a publicar meu nome público e minha avaliação após moderação.</span></label>` +
    '<button class="button button--primary">Enviar avaliação</button></form></details>';
  const sent = ui.reviewSent ? `<p class="notice notice--ok" role="status">${icon('check')} Obrigado! Sua avaliação foi recebida e aparece aqui depois da moderação${ui.reviewSent === 'verificada' ? ', com o selo de compra verificada' : ''}.</p>` : '';
  if (!reviews?.count) {
    return `<section class="wrap section pdp-reviews" id="avaliacoes" aria-labelledby="rev-title"><div class="reviews-empty"><div><p class="kicker">Avaliações</p><h2 id="rev-title">Seja o primeiro a avaliar</h2>` +
      '<p class="muted">Este modelo ainda não tem avaliações publicadas. Sua experiência ajuda outros jogadores a escolher.</p></div>' + sent + form + '</div></section>';
  }
  return `<section class="wrap section pdp-reviews" id="avaliacoes" aria-labelledby="rev-title"><div class="sec-head"><div><p class="kicker">Avaliações</p><h2 id="rev-title">O que dizem os clientes</h2></div></div>` +
    '<div class="reviews-layout"><aside class="reviews-summary">' +
    `<p class="score"><b>${esc(String(reviews.avg).replace('.', ','))}</b><span>${stars(reviews.avg, { size: 18 })}<small>${reviews.count} ${reviews.count === 1 ? 'avaliação' : 'avaliações'}</small></span></p>` +
    // Cada barra filtra pela nota; números calculados só com avaliações aprovadas.
    '<ul class="dist">' + reviews.dist.map((n, i) => { const star = String(5 - i); const on = rf.nota === star;
      return `<li><a href="${esc(rhref({ nota: on ? '' : star }))}"${on ? ' aria-current="true"' : ''}${n ? '' : ' tabindex="-1"'} aria-label="${on ? 'Remover filtro de' : 'Ver avaliações com'} ${star} ${star === '1' ? 'estrela' : 'estrelas'} (${n})"><span>${star} ${icon('star', 12)}</span><progress max="${reviews.count}" value="${n}">${n}</progress><span>${n}</span></a></li>`; }).join('') + '</ul>' +
    `<p class="review-facts">${reviews.recommend != null ? `<span><b>${reviews.recommend}%</b> deram 4 ou 5 estrelas</span>` : ''}${reviews.verified ? `<span>${icon('check', 14)} <b>${reviews.verified}</b> de compra verificada</span>` : ''}</p>` +
    sent + form + '</aside><div class="reviews-list">' +
    '<div class="review-tools">' +
    `<nav class="review-sort" aria-label="Ordenar avaliações">Ordenar: ${sortLink('recentes', 'Mais recentes')}${sortLink('maior', 'Maior nota')}${sortLink('menor', 'Menor nota')}</nav>` +
    `<nav class="review-filter" aria-label="Filtrar avaliações">${reviews.verified ? `<a class="filter-chip${rf.verificadas ? ' is-on' : ''}" href="${esc(rhref({ verificadas: rf.verificadas ? '' : '1' }))}" aria-pressed="${rf.verificadas ? 'true' : 'false'}">${icon('check', 14)} Só compras verificadas</a>` : ''}` +
    `${rf.nota ? `<a class="filter-chip is-on" href="${esc(rhref({ nota: '' }))}" aria-label="Remover filtro de ${rf.nota} estrelas">${rf.nota} ${icon('star', 12)} ${icon('close', 14)}</a>` : ''}</nav></div>` +
    (reviews.items.length !== reviews.count ? `<p class="muted review-count" role="status">Mostrando ${reviews.items.length} de ${reviews.count} avaliações.</p>` : '') +
    (reviews.items.length ? reviews.items.map((r) => `<article class="review${r.destaque ? ' is-featured' : ''}">${stars(r.rating, { size: 14 })}${r.title ? `<h3>${esc(r.title)}</h3>` : ''}<p>${esc(r.comment)}</p>` +
      `<footer><b>${esc(r.public_name)}</b>${r.verified_purchase ? `<span class="verified">${icon('check', 14)} Compra verificada</span>` : ''}<small>${esc(date(r.reviewed_at))}${CANAIS[r.canal] ? ' · ' + CANAIS[r.canal] : ''}</small></footer>` +
      (r.incentivada ? '<p class="review-note">Recebeu um cupom por avaliar, com qualquer nota.</p>' : '') +
      (r.resposta_loja ? `<div class="review-reply"><b>Resposta da ${site.name}</b><p>${esc(r.resposta_loja)}</p></div>` : '') + '</article>').join('')
      : `<p class="notice">Nenhuma avaliação com esse filtro. <a href="${esc(rhref({ nota: '', verificadas: '' }))}">Ver todas</a></p>`) +
    '</div></div></section>';
}

/**
 * Melhor desconto para n unidades deste produto, com as mesmas regras do carrinho (sports.campaign_eval):
 * vale a maior campanha de desconto que o pedido atinge (quantidade e valor mínimos); nunca soma campanhas.
 */
export function volumeTotal(rules, n, unit) {
  const total = n * unit;
  let d = 0;
  for (const r of rules) {
    if (n < r.q || total < r.s) continue;
    const x = r.b === 'percent' ? Math.floor((total * r.v) / 100) : Math.min(r.v, total);
    if (x > d) d = x;
  }
  return total - Math.min(d, Math.max(total - 1, 0));
}

/**
 * Promoções do produto, no formato compacto: card de brinde, "Leve mais, pague menos" clicável (escolhe a
 * quantidade) e as demais campanhas em lista curta. Valores calculados com as campanhas reais do painel.
 */
function campaignBlock(campaigns, unit = null, footwear = true) {
  if (!campaigns.length) return '';
  const gifts = campaigns.filter((c) => c.benefit === 'gift').sort((a, b) => Number(b.featured) - Number(a.featured)).slice(0, 2);
  const discounts = campaigns.filter((c) => c.benefit !== 'gift' && !c.combo_label);
  const volume = discounts.filter((c) => c.min_quantity >= 2);
  const others = campaigns.filter((c) => !gifts.includes(c) && !volume.includes(c));
  const giftCards = gifts.map((c) => {
    const always = c.scope === 'all' && c.min_quantity <= 1 && !c.min_subtotal_cents && !c.combo_label;
    // A regra é sempre o texto gerado dos campos da campanha (o mesmo da home e do carrinho), nunca um texto livre.
    return `<div class="offer-card offer-card--gift${c.featured ? ' offer-card--main' : ''}">${icon('gift', 26)}<div><p class="offer-title">${c.featured ? 'Promoção automática' : always ? 'Brinde em toda compra' : 'Ganhe um brinde'}</p>` +
      `<p>${esc(fecharFrase(campaignLabel(c, brl)))}</p><small>${esc(promoFine(c))}</small></div></div>`;
  }).join('');
  let tiers = '';
  if (volume.length && unit) {
    const rules = discounts.map((c) => ({ q: c.min_quantity, s: c.min_subtotal_cents || 0, b: c.benefit, v: c.value }));
    const ns = [1, ...new Set(volume.map((c) => c.min_quantity).sort((a, b) => a - b))].filter((n) => n <= 10).slice(0, 4);
    const word = (n) => (footwear ? (n === 1 ? 'par' : 'pares') : (n === 1 ? 'unidade' : 'unidades'));
    const allScope = volume.every((c) => c.scope === 'all');
    tiers = `<div class="offer-card offer-card--volume" data-volume="${esc(JSON.stringify(rules))}"><p class="offer-title">${icon('tag', 20)} Leve mais, pague menos</p>` +
      `<div class="vol-options vol-options--${ns.length}" role="group" aria-label="Escolha a quantidade">` +
      ns.map((n) => { const t = volumeTotal(rules, n, unit); const saves = t < n * unit;
        return `<button type="button" class="vol-option" data-vol-qty="${n}" aria-pressed="${n === 1}"><span class="vol-q">${n} ${word(n)}</span>` +
          `<b data-vol-total>${esc(brl(t))}</b><small data-vol-each>${n > 1 && saves ? esc(brl(Math.floor(t / n))) + ' cada' : ''}</small></button>`; }).join('') +
      `</div><p class="vol-note">${allScope ? 'Vale para qualquer combinação de modelos, cores e tamanhos.' : 'Vale para os produtos participantes da promoção, em qualquer combinação de cores e tamanhos.'} O desconto aparece no carrinho.</p></div>`;
  }
  const date = (d) => new Date(d).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  const list = others.length ? '<ul class="offer-list">' + others.map((c) => `<li>${icon('tag', 16)}<span><b>${esc(campaignLabel(c, brl))}</b> <small>até ${esc(date(c.ends_at))}, no carrinho</small></span></li>`).join('') + '</ul>' : '';
  return `<section class="pdp-offers" aria-label="Promoções deste produto">${giftCards}${tiers}${list}</section>`;
}

/**
 * Outras cores do mesmo modelo (migração 025): miniaturas que levam à página de cada cor.
 * Mostra até 12; com mais cores, o último quadro leva ao catálogo com todas as cores do modelo.
 */
const SWATCH_MAX = 12;
function colorSwatches(colors, current, base) {
  if (!colors?.items?.length || colors.total < 2) return '';
  const rest = colors.total - SWATCH_MAX;
  const shown = colors.items.slice(0, rest > 0 ? SWATCH_MAX - 1 : SWATCH_MAX);
  const label = (c) => c.color || c.product_name;
  return `<div class="pdp-colors"><p class="pdp-colors-title"><b>${colors.total} cores disponíveis</b></p><ul class="color-swatches">` +
    shown.map((c) => `<li><a class="color-swatch${c.slug === current ? ' is-on' : ''}${c.available ? '' : ' is-out'}" href="${esc(route(c.slug))}"` +
      `${c.slug === current ? ' aria-current="page"' : ''} title="${esc(label(c) + (c.available ? '' : ' (esgotada)'))}">` +
      imageFor({ storage_key: c.storage_key, alt_text: '' }, base, { sizes: '72px' }) +
      `<span class="visually-hidden">${esc(label(c))}${c.slug === current ? ' (cor atual)' : ''}${c.available ? '' : ' (esgotada)'}</span></a></li>`).join('') +
    (rest > 0 ? `<li><a class="color-swatch color-swatch--more" href="${esc('/catalogo?modelo=' + encodeURIComponent(colors.model))}">+${colors.total - shown.length}<span class="visually-hidden"> cores: ver todas</span></a></li>` : '') +
    '</ul></div>';
}

/** Vantagens da loja (Painel → Página inicial → Vantagens), logo abaixo da compra. */
function perksList(perks = []) {
  if (!perks.length) return '';
  return `<ul class="pdp-trust" aria-label="Vantagens da ${site.name}">` + perks.map((k) => `<li>${icon(k.icon, 20)}<span>${k.href ? `<a href="${esc(k.href)}">${esc(k.text)}</a>` : esc(k.text)}</span></li>`).join('') + '</ul>';
}

function product(p, base, ui = {}, related = [], { perks = [], reviews = null, promo = null, ratings = {}, promos = {}, tags = {}, topbar = null, campaigns = [], premium = false, attributes = [], conversion = { countdown: null, lowStock: null, message: null }, colors = null, customersBlock = '', installments = null } = {}) {
  const footwear = ui.footwear === true;
  const variants = [...p.variants].sort((a, b) => compareVariacao(a.size, b.size));
  const prices = variants.map((x) => x.sale ?? x.price);
  const lowest = prices.length ? Math.min(...prices) : null;
  const onSale = variants.filter((v) => v.sale != null && v.sale === lowest);
  const list = onSale.length ? Math.min(...onSale.map((v) => v.price)) : null;
  const off = list ? discountPercent(list, lowest) : 0;
  const availableSizes = variants.filter((v) => v.available).map((v) => v.size);
  const gallery = p.images.filter((i) => base && i.storage_key);
  const specs = [...attributes, ['Tipo de piso', p.pitch || categoryStory[p.category_slug]?.surface], ['Material', p.material], ['Fabricação', p.manufacturing_details], ['Categoria', p.category_name], ['Marca', p.brand_name]].filter(([, v]) => v);
  const desc = p.description?.trim() ?? '';
  const category = categoryGuide.find(([slug, name]) => slug === p.category_slug || name.toLowerCase() === p.category_name?.toLowerCase()) ?? (p.category_slug ? [p.category_slug, p.category_name] : null);
  const story = categoryStory[category?.[0]];
  const color = [...new Set(variants.map((v) => v.color))];
  const cover = gallery[0] && base ? new URL(gallery[0].storage_key.split('/').map(encodeURIComponent).join('/'), base).href : null;
  const ends = promo?.show_countdown && promo.ends_at ? new Date(promo.ends_at) : null;
  // Ancoragem honesta: preço original real do cadastro, preço atual, economia em reais e % arredondado para baixo.
  const priceBlock = `<div class="pdp-price${off ? ' is-sale' : ''}">${off ? `<p class="was"><span>De <del>${esc(brl(list))}</del></span><span class="badge badge--sale">−${off}%</span></p>` : ''}` +
    `<div class="price-hero"><span class="price-flag">${off ? 'Oferta' : 'Melhor preço'}</span>` +
    `<p class="big-price">${lowest == null ? '' : (off ? '<small>por </small>' : prices.every((x) => x === prices[0]) ? '' : '<small>a partir de </small>') + esc(brl(lowest))}</p>` +
    `<span class="price-hero-note">${!cardPayments ? 'à vista no Pix' : installments?.maxInterestFree > 1 ? `no Pix ou em até ${installments.maxInterestFree}x sem juros` : 'no Pix ou à vista no cartão'}</span></div>` +
    // Parcelamento real do Mercado Pago (valor da parcela com os juros da conta; "sem juros" só com taxa zero).
    (cardPayments && installmentText(installments, brl) ? `<p class="installments-line">${icon('card', 16)} ou <b>${esc(installmentText(installments, brl))}</b> no cartão` +
      (installments.last.interestFree ? '' : ` <small>(total ${esc(brl(installments.last.totalCents))} com juros${installments.maxInterestFree > 1 ? ` · até ${installments.maxInterestFree}x sem juros` : ' · sem juros só à vista'})</small>`) + '</p>' : '') +
    (off ? `<p class="save-line">${icon('tag', 16)} Você economiza <b>${esc(brl(savings(list, lowest)))}</b> (${off}% de desconto)</p>` : '') +
    `<p class="pay-line">${icon('pix', 16)} ${cardPayments ? `Pix ou ${icon('card', 16)} cartão de crédito, com confirmação automática` : 'Pagamento via Pix, com confirmação automática'}</p>${paymentBadges({ className: 'pay-badges--sm' })}` +
    (ends ? `<p class="promo-ends" data-ends="${esc(ends.toISOString())}">${icon('clock', 16)} ${esc(promo.name)}: termina em <b data-countdown>${esc(ends.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' }))}</b></p>`
      : conversion.countdown?.places.includes('produto') ? countdownBlock(conversion.countdown, 'inline') : '') +
    (conversion.message ? `<p class="urgency-note">${icon('bolt', 16)} ${esc(conversion.message.text)}</p>` : '') + '</div>';
  const thumbs = gallery.length > 1 ? `<div class="thumbs" role="list">${gallery.map((photo, i) => `<button type="button" role="listitem" class="thumb${i === 0 ? ' is-on' : ''}" data-thumb="${i}" aria-label="Ver foto ${i + 1}">${imageFor({ ...photo, alt_text: '' }, base, { sizes: '96px' })}</button>`).join('')}</div>` : '';
  return layout({ cart: ui.cart, topbar, menu: ui.menu,
    title: p.product_name,
    description: desc.slice(0, 155) || (footwear ? `${p.product_name}${p.brand_name ? ' ' + p.brand_name : ''} — chuteira de ${(p.category_name ?? '').toLowerCase()} na ${site.name}. Numeração 32 ao 46.` : `${p.product_name}${p.brand_name ? ' ' + p.brand_name : ''} — ${(p.category_name ?? '').toLowerCase()} na ${site.name}.`),
    active: category?.[0] ?? '',
    bodyClass: 'page-product',
    whatsappContext: `Olá! Tenho uma dúvida sobre o produto ${p.product_name}.`,
    analyticsEvent: { name: 'view_item', payload: { content_ids: [p.slug], content_type: 'product', currency: 'BRL', value: lowest == null ? undefined : lowest / 100, ...(ui.eventId ? { event_id: ui.eventId } : {}) } },
    image: cover,
    jsonLd: productJsonLd(p, { origin: publicOrigin, price: lowest, inStock: availableSizes.length > 0, image: cover, rating: reviews?.count ? reviews : null }),
    body: '<section class="wrap pdp">' +
      `<nav class="crumb" aria-label="Você está em"><a href="/">Início</a><span>/</span><a href="${category ? categoryLink(category[0]) : '/catalogo'}">${esc(p.category_name || 'Chuteiras')}</a><span>/</span><span aria-current="page">${esc(p.product_name)}</span></nav>` +
      '<div class="product"><div class="gallery" data-gallery>' +
      `<div class="primary-photo" data-zoom>${gallery.length ? gallery.map((photo, i) => `<figure class="slide${i === 0 ? ' is-on' : ''}" data-slide="${i}">${imageFor(photo, base, { eager: i === 0, sizes: '(min-width: 900px) 56vw, 100vw' })}</figure>`).join('') : imageFor(null, base)}` +
      (off ? `<span class="badge badge--sale photo-flag">−${off}%</span>` : '') +
      (gallery.length ? `<button type="button" class="zoom-btn" data-zoom-open aria-label="Ampliar foto">${icon('expand', 18)}</button>` : '') + '</div>' +
      thumbs + '</div>' +
      '<div class="product-info">' +
      `<div class="pdp-head"><p class="eyebrow">${premium ? `<a class="badge badge--premium" href="${collectionLink('premium')}">Premium</a> ` : ''}${esc([p.brand_name, p.category_name].filter(Boolean).join(' · '))}</p>` +
      `<button type="button" class="pdp-fav" data-fav="${esc(p.slug)}" data-fav-name="${esc(p.product_name)}" aria-pressed="false" hidden>${icon('heart', 18)}<span>Salvar nos favoritos</span></button></div><h1 class="pdp-title">${esc(p.product_name)}</h1>` +
      (reviews?.count ? `<a class="pdp-rating" href="#avaliacoes">${stars(reviews.avg, { size: 16 })}<span>${esc(String(reviews.avg).replace('.', ','))} · ${reviews.count} ${reviews.count === 1 ? 'avaliação' : 'avaliações'}</span></a>` : '<a class="pdp-rating pdp-rating--none" href="#avaliacoes">Ainda sem avaliações · avaliar</a>') +
      (color.length === 1 && color[0] !== 'Única' ? `<p class="product-color">Cor: <strong>${esc(color[0])}</strong></p>` : '') +
      colorSwatches(colors, p.slug, base) +
      priceBlock +
      campaignBlock(campaigns, lowest, footwear) +
      (ui.buy ? buyForm(p, variants, ui) + (availableSizes.length ? shippingCalcBox({ origem: 'produto' }) : '')
        : `<p class="product-color">${availableSizes.length ? `${footwear ? 'Numerações' : 'Opções'} disponíveis: <strong>${esc(availableSizes.join(', '))}</strong>` + (availableSizes.length < variants.length ? ` · Sem estoque: ${esc(variants.filter((v) => !v.available).map((v) => v.size).join(', '))}` : '') : 'Sem estoque no momento.'}</p>` +
          (whatsappLink() ? `<p class="notice">A compra online deste modelo ainda não está disponível. <a href="${esc(whatsappLink(`Olá! Tenho interesse no produto ${p.product_name}.`))}" target="_blank" rel="noopener">Fale com o atendimento</a> para consultar.</p>` : '<p class="notice">A compra online deste modelo ainda não está disponível.</p>')) +
      perksList(perks.map((k) => ({ ...k, text: truthfulPerk(k.text, installments) })).filter((k) => k.text)) + customersBlock + deliveryBox() +
      '<div class="pdp-details">' +
      `<details open><summary>Descrição</summary><div class="description">${desc ? `<p>${esc(desc)}</p>` : (footwear ? `<p>${esc(p.product_name)}${p.brand_name ? ' da ' + esc(p.brand_name) : ''}, chuteira de ${esc((p.category_name ?? 'futebol').toLowerCase())}${story ? ' indicada para ' + esc(story.surface.toLowerCase()) : ''}. Fotos reais do modelo e numeração do 32 ao 46 conforme o estoque.</p>` : `<p>${esc(p.product_name)}${p.brand_name ? ' da ' + esc(p.brand_name) : ''}. Fotos reais do produto; tamanhos e estoque conforme a disponibilidade mostrada acima.</p>`)}${story ? `<p>${esc(story.text)}</p>` : ''}</div></details>` +
      (specs.length ? `<details><summary>Características</summary><dl class="specs">${specs.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl></details>` : '') +
      (footwear ? `<details><summary>Numerações</summary><div class="description"><p>Disponíveis agora: <strong>${esc(availableSizes.join(', ') || 'nenhuma')}</strong>.</p><p>O ajuste varia por modelo. Meça o pé com a meia de jogo e confira o <a href="/guia#tamanhos">guia de tamanhos</a>.</p></div></details>`
        : variants.every((v) => v.size === 'Único') ? ''
        : `<details><summary>${nomeVariacao(variants.map((v) => v.size)) === 'Série' ? 'Séries' : 'Tamanhos'}</summary><div class="description"><p>Disponíveis agora: <strong>${esc(availableSizes.join(', ') || 'nenhuma')}</strong>.</p></div></details>`) +
      `<details><summary>Entrega e trocas</summary><div class="description"><p>${shippingOptions.map((o) => `${esc(o.name)}: ${esc(o.prazo)}${o.cents ? ' (' + esc(brl(o.cents)) + ')' : ''}`).join(' · ')}, contados após a confirmação do pagamento.</p><p>Você pode desistir da compra em até 7 dias após o recebimento. Veja <a href="/trocas-e-devolucoes">Trocas e devoluções</a> e <a href="/entrega">Entrega e envio</a>.</p></div></details>` +
      '</div></div></div></section>' +
      (ui.buy && availableSizes.length ? `<div class="buybar" data-buybar hidden><div class="wrap"><span><small>${esc(p.product_name)}</small><b>${lowest == null ? '' : esc(brl(lowest))}</b></span><a class="button button--primary" href="#comprar" data-buybar-go>${footwear ? 'Escolher numeração' : 'Comprar'}</a></div></div>` : '') +
      reviewsBlock(p, reviews, ui) +
      (related.length ? shelf({ id: 'related-title', kicker: 'Veja também', title: 'Você também pode gostar', href: category ? categoryLink(category[0]) : '/catalogo', linkText: 'Ver todos', products: related, base, ratings, promos, tags }) : '') +
      (footwear ? sizeChartDialog(p, ui.sizeChart, availableSizes) : '') +
      (gallery.length ? `<dialog class="zoom-dialog" data-zoom-dialog aria-label="Foto ampliada"><form method="dialog"><button class="icon-btn" aria-label="Fechar">${icon('close', 22)}</button></form><div class="zoom-stage">${imageFor({ ...gallery[0], alt_text: gallery[0].alt_text }, base, { sizes: '100vw' })}</div></dialog>` : ''),
  });
}

/* ------------------------------------------------------------------ COMPARAR */
/** Preço exibido de um produto (mesma regra da página do produto). */
function priceInfo(variants) {
  const prices = variants.map((x) => x.sale ?? x.price);
  const lowest = prices.length ? Math.min(...prices) : null;
  const onSale = variants.filter((v) => v.sale != null && v.sale === lowest);
  const list = onSale.length ? Math.min(...onSale.map((v) => v.price)) : null;
  return { lowest, list, off: list ? discountPercent(list, lowest) : 0, varies: !prices.every((x) => x === prices[0]) };
}

export const MAX_COMPARE = 3;
/** Lê ?p=slug1,slug2 (até 3 modelos válidos, sem repetir). */
export const parseCompare = (value) => [...new Set(String(value ?? '').split(',').map((x) => x.trim()).filter((x) => x.length <= 100 && slugPattern.test(x)))].slice(0, MAX_COMPARE);

function compare(items, base, ui, ratings) {
  const layout = (o) => layoutBase({ ...o, menu: ui.menu });
  const href = (slugs) => slugs.length ? '/comparar?p=' + slugs.map(encodeURIComponent).join(',') : '/comparar';
  const slugs = items.map((p) => p.slug);
  const cell = (fn) => items.map((p) => `<td>${fn(p)}</td>`).join('');
  const sizes = (p, ok) => [...new Set(p.variants.filter((v) => v.available === ok).map((v) => v.size))].join(', ');
  const rows = [
    ['Preço', (p) => { const x = priceInfo(p.variants); if (x.lowest == null) return '—';
      return (x.off ? `<del>${esc(brl(x.list))}</del> <span class="badge badge--sale">−${x.off}%</span><br>` : '') + `<b class="cmp-price">${x.varies && !x.off ? '<small>a partir de </small>' : ''}${esc(brl(x.lowest))}</b>` +
        (x.off ? `<br><span class="card-save">Economize ${esc(brl(savings(x.list, x.lowest)))}</span>` : ''); }],
    ['Avaliação', (p) => ratings[p.slug]?.count ? `${stars(ratings[p.slug].avg, { size: 13 })} ${esc(String(ratings[p.slug].avg).replace('.', ','))} (${ratings[p.slug].count})` : '<span class="muted">Sem avaliações</span>'],
    ['Categoria', (p) => esc(p.category_name || '—')],
    ['Tipo de piso', (p) => esc(p.pitch || categoryStory[p.category_slug]?.surface || '—')],
    ['Marca', (p) => esc(p.brand_name || '—')],
    ['Material', (p) => esc(p.material || '—')],
    ['Cor', (p) => esc([...new Set(p.variants.map((v) => v.color).filter(Boolean))].join(' · ') || '—')],
    ['Numerações disponíveis', (p) => sizes(p, true) ? `<b>${esc(sizes(p, true))}</b>` : '<span class="muted">Sem estoque no momento</span>'],
    ['Sem estoque', (p) => esc(sizes(p, false) || '—')],
  ];
  const freight = shippingOptions.map((o) => `${o.name}${o.cents ? ' (' + brl(o.cents) + ')' : ''}: ${o.prazo}`).join(' · ');
  return layout({ cart: ui.cart, robots: 'noindex,follow', title: 'Comparar chuteiras', description: 'Compare preço, piso, material e numerações disponíveis lado a lado.', bodyClass: 'page-compare',
    body: '<section class="wrap block compare-page"><nav class="crumb" aria-label="Você está em"><a href="/">Início</a><span>/</span><a href="/catalogo">Chuteiras</a><span>/</span><span>Comparar</span></nav>' +
      `<h1 class="page-title">Comparar chuteiras</h1>` +
      (items.length
        ? `<p class="muted">Até ${MAX_COMPARE} modelos lado a lado. Para todos: ${esc(freight)}, pagamento via ${payMethodsText} e 7 dias para arrependimento.</p>` +
          '<div class="cmp-scroll"><table class="cmp"><thead><tr><th scope="col"><span class="visually-hidden">Característica</span></th>' +
          items.map((p) => `<th scope="col"><a class="cmp-photo" href="${route(p.slug)}">${imageFor(p.images.find((i) => i.storage_key) ?? null, base, { sizes: '240px' })}</a>` +
            `<a class="cmp-name" href="${route(p.slug)}">${esc(p.product_name)}</a>` +
            `<small class="cmp-color">${esc([...new Set(p.variants.map((v) => v.color).filter(Boolean))].join(' · '))}</small>` +
            `<a class="cmp-remove" href="${esc(href(slugs.filter((x) => x !== p.slug)))}" data-compare-remove="${esc(p.slug)}">${icon('close', 14)} Remover</a></th>`).join('') + '</tr></thead><tbody>' +
          rows.map(([label, fn]) => `<tr><th scope="row">${esc(label)}</th>${cell(fn)}</tr>`).join('') +
          `<tr><th scope="row"><span class="visually-hidden">Ação</span></th>${cell((p) => `<a class="button button--primary" href="${route(p.slug)}#comprar">Escolher numeração ${icon('arrow')}</a>`)}</tr>` +
          '</tbody></table></div>' +
          (items.length < MAX_COMPARE ? `<p><a class="link-arrow" href="/catalogo">Adicionar outro modelo ${icon('arrow', 18)}</a></p>` : '')
        : emptyState('Nenhum modelo para comparar', 'No catálogo ou na página do produto, toque em "Comparar" em até 3 chuteiras.') + '<p class="empty-actions"><a class="button button--primary" href="/catalogo">Ir para o catálogo</a></p>') +
      '</section>',
  });
}

/** Faixa "você deixou itens no carrinho" (o carrinho fica salvo por 30 dias neste navegador). */
const cartReminder = (count) => `<div class="cart-reminder"><div class="wrap"><p>${icon('bag', 18)} <span>Você tem <b>${count} ${count === 1 ? 'item' : 'itens'}</b> no carrinho.</span></p><a class="button button--buy" href="/carrinho">Finalizar compra ${icon('arrow')}</a></div></div>`;

export function createStorefront({ db, productMediaBaseUrl, videoBaseUrl = null, checkout = null, notify = null, conversions = null,
  installments = createInstallments({ publicKey: process.env.MERCADOPAGO_PUBLIC_KEY?.trim(), max: maxInstallments() }) }) {
  const router = express.Router();
  const repo = catalogRepository(db);
  const vitrine = vitrineRepository(db);
  const base = mediaBase(productMediaBaseUrl);
  // Galeria de clientes (migração 033). Vídeos vêm direto do Storage (videoBaseUrl só muda no ambiente local).
  const customers = customersRepository(db);
  const videoBase = videoBaseUrl ? new URL(videoBaseUrl) : base;
  router.use(createImageProxy({ base }));
  // Funil anônimo próprio (POST /e); sem a migração 019 não grava nada.
  router.use(createFunnel({ db }).router);
  // Cadastro de leads sem login (POST /leads); sem a migração 031 responde indisponível.
  router.use(createLeads({ db, notify }).router);
  // Campanha do link do anúncio (utm_*), guardada por 30 dias e gravada no pedido (migração 023).
  router.use(captureUtm);
  // IDs de pixel salvos no painel (migração 023). Cache de 1 minuto; a variável de ambiente sempre tem prioridade.
  let pixelsAt = 0;
  router.use(async (_req, _res, next) => {
    if (Date.now() - pixelsAt > 60_000) {
      pixelsAt = Date.now();
      try {
        const { rows: [s] } = await db.query("SELECT to_regclass('sports.store_settings') IS NOT NULL AS ok");
        if (s?.ok) {
          const { rows: [p] } = await db.query('SELECT meta_pixel AS meta, tiktok_pixel AS tiktok, ga4 FROM sports.store_settings WHERE singleton');
          applyPanelPixels(p ?? {});
        }
      } catch { /* mantém os IDs atuais */ }
    }
    next();
  });
  // checkout: fábrica opcional (server/loja-checkout.mjs). Sem ela, a loja mostra só o catálogo.
  const baseUi = checkout ? { cart: { href: '/carrinho', count: '' }, buy: true } : {};
  // Menu por departamento/coleção (migração 020), sem categorias vazias. Cache curto; sem a migração, menu fixo.
  const merch = merchRepository(db);
  const exp = experienceRepository(db);
  let menuNow = null;
  router.use(async (_req, _res, next) => {
    try { menuNow = withMenuCovers(await merch.menu(), await homeSettings().catch(() => null)); } catch { /* menu fixo */ }
    next();
  });
  /** Cards do menu: a capa enviada no painel (Página inicial → Cards de categorias) vale mais que a foto de produto. */
  const withMenuCovers = (menu, settings) => {
    if (!menu?.ready || !base) return menu;
    const covers = new Map((settings?.categories ?? []).filter((c) => c.image_key && c.active !== false).map((c) => [c.slug, c.image_key]));
    // Logos das marcas (Painel → Página inicial → Logos das marcas).
    const logos = new Map((settings?.brands ?? []).filter((b) => b.image_key).map((b) => [b.key, b.image_key]));
    return { ...menu, mediaBase: base,
      departments: menu.departments.map((d) => ({ ...d, image: covers.get(d.key) || d.image,
        categories: d.categories.map((c) => ({ ...c, image: covers.get(c.slug) || c.image })) })),
      collections: menu.collections.map((c) => ({ ...c, image: covers.get(c.slug) || '' })),
      brands: (menu.brands ?? []).map((b) => ({ ...b, image: logos.get(brandKey(b.name)) || logos.get(b.slug) || '' })) };
  };
  const uiNow = () => ({ ...baseUi, menu: menuNow });
  const page = (options) => layout({ cart: baseUi.cart, menu: menuNow, ...options });
  /** Departamento de uma categoria pelo menu real (sem migração: tudo é chuteira). */
  const footwearCategory = (slug) => {
    const dept = menuNow?.departments?.find((d) => d.categories.some((c) => c.slug === slug));
    return Boolean(dept) && dept.key === 'chuteiras';
  };

  /** Tabela de medidas da marca do produto (Painel → Página inicial → Tabelas de medidas). */
  const sizeChartFor = async (p) => {
    const charts = (await homeSettings().catch(() => null))?.size_charts ?? [];
    const key = brandKey(p.brand_name);
    return key ? charts.find((c) => c.key === key) ?? null : null;
  };
  // Configuração da home (barra superior etc.) com cache curto por instância.
  let homeCache = { at: 0, value: null };
  /**
   * Promoção principal na configuração da loja: a regra vira o primeiro aviso da barra do topo e os avisos
   * soltos de brinde (texto livre do painel) saem, para a loja nunca anunciar duas regras de brinde.
   * Avisos de parcelas seguem o parcelamento real (sem a cotação do valor, o máximo configurado).
   */
  const withPromo = (settings, promo) => {
    const parcelas = cardPayments ? `Parcele em até ${maxInstallments()}x no cartão` : null;
    const items = (settings.topbar?.items ?? []).map((i) => ({ ...i, text: INSTALLMENT_CLAIM.test(i.text) ? parcelas : i.text }))
      .filter((i) => i.text && !(promo && /brinde/i.test(i.text)));
    const head = promo ? [{ icon: promo.benefit === 'gift' ? 'gift' : 'tag', text: campaignLabel(promo, brl), href: campaignHref(promo, promo.first_product) }] : [];
    return { ...settings, promo, topbar: { ...settings.topbar, items: [...head, ...items].slice(0, 8) } };
  };
  const homeSettings = async () => {
    if (homeCache.value && Date.now() - homeCache.at < 30_000) return homeCache.value;
    const [settings, promo] = await Promise.all([vitrine.home(), merch.featuredCampaign()]);
    homeCache = { at: Date.now(), value: withPromo(settings, promo) };
    return homeCache.value;
  };
  // Promoções agendadas entram e saem sozinhas (no máximo 1 min de atraso por instância).
  router.use((_req, _res, next) => { vitrine.syncPromotions().finally(() => next()); });

  async function send(res, html, status = 200) {
    let body = versioned(withSeo(html, res.req, publicOrigin));
    if (!body.includes('class="topbar') && body.includes('data-site-head>')) {
      const top = topBar((await homeSettings()).topbar);
      if (top) body = body.replace('<header class="site-head" data-site-head>', top + '<header class="site-head" data-site-head>');
    }
    // Contador de campanha no topo de todas as páginas (painel → Contador e urgência).
    if (body.includes('</header>') && !body.includes('site-head--minimal')) {
      const conv = await exp.conversion();
      if (conv.countdown?.places.includes('topo')) body = body.replace('</header>', '</header>' + countdownBlock(conv.countdown, 'strip'));
    }
    // Contador do carrinho no cabeçalho (o cookie do carrinho é HttpOnly; contamos no servidor).
    const inCart = baseUi.cart ? cartItemCount(res.req) : 0;
    if (baseUi.cart) body = body.replace('data-cart-count></b>', `data-cart-count>${inCart || ''}</b>`);
    body = body.replace('<!--lembrete-carrinho-->', inCart > 0 ? cartReminder(inCart) : '');
    // Canal do WhatsApp (painel → Página inicial): rodapé, depois do cadastro e pedido pago. Sem link, nada aparece.
    if (body.includes('<!--canal-')) body = aplicarCanal(body, (await homeSettings().catch(() => null))?.whats_channel);
    const hashes = (await inlineScriptHashes(body)).join(' ');
    const trackerPage = body.includes('data-widget-src');
    const trackerOrigin = trackerPage ? new URL(rastrocode.widgetSrc ?? rastrocode.baseUrl).origin : null;
    // Formulário de cartão da Stripe (página do pedido): Stripe.js e seus iframes vêm só dos domínios da Stripe.
    const stripePage = body.includes('data-stripe-key=');
    // Card Payment Brick do Mercado Pago: SDK, campos seguros (iframes) e estilos injetados pelo próprio Brick.
    const mpPage = body.includes('data-mp-key=');
    const MP = 'https://*.mercadopago.com https://*.mercadolibre.com https://*.mercadolivre.com https://*.mlstatic.com';
    // Diretivas conforme docs.stripe.com/security/guide (Stripe.js + Link); *.js.stripe.com abre iframes
    // em outras origens (carteiras como Apple Pay/Google Pay e desempenho).
    const pixels = analyticsOrigins();
    const scriptSrc = ["'self'", hashes, trackerOrigin, pixels.script, stripePage && 'https://js.stripe.com https://*.js.stripe.com', mpPage && 'https://sdk.mercadopago.com ' + MP].filter(Boolean).join(' ');
    // Atenção (auditoria 06/12/2026): o widget da Rastrocode GERA a linha do tempo no navegador
    // (horários pseudoaleatórios e eventos calculados por prazo), não mostra movimentações reais.
    // Não liberar contornos para ele funcionar; ver docs/AUDITORIA.md.
    const connectSrc = ["'self'", pixels.connect, trackerOrigin, stripePage && 'https://api.stripe.com https://merchant-ui-api.stripe.com https://link.com https://*.link.com', mpPage && MP].filter(Boolean).join(' ');
    const frameSrc = [trackerOrigin, stripePage && 'https://js.stripe.com https://*.js.stripe.com https://hooks.stripe.com https://link.com https://*.link.com', mpPage && MP].filter(Boolean).join(' ');
    res.status(status).set({
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'same-origin',
      'X-Content-Type-Options': 'nosniff',
      // O widget da Rastrocode injeta estilos inline; só a página de rastreio abre
      // style-src para 'unsafe-inline'. Scripts continuam restritos à própria origem.
      'Content-Security-Policy': `default-src 'none'; style-src 'self'${trackerPage || mpPage ? " 'unsafe-inline'" : ''}; script-src ${scriptSrc}; img-src 'self'` + (body.includes('src="data:image/png;base64,') ? ' data:' : '') +
        (base ? ' ' + base.origin : '') + (trackerOrigin ? ' ' + trackerOrigin : '') + (pixels.img ? ' ' + pixels.img : '') + (stripePage ? ' https://*.stripe.com https://*.link.com' : '') + (mpPage ? ' data: ' + MP : '') +
        (mpPage ? '; font-src data: ' + MP : '') +
        (connectSrc ? '; connect-src ' + connectSrc : '') +
        (body.includes('<video') && videoBase ? '; media-src ' + videoBase.origin : '') +
        (frameSrc ? '; frame-src ' + frameSrc + '; child-src ' + frameSrc : '') +
        "; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; upgrade-insecure-requests",
    });
    res.type('html').send(body);
  }
  const notFound = (res) => send(res, page({
    title: 'Página não encontrada',
    description: 'Confira o endereço ou volte ao catálogo.',
    body: `<section class="wrap block">${emptyState('Página não encontrada', 'Confira o endereço ou volte ao catálogo.')}<p class="empty-actions"><a class="button button--primary" href="/catalogo">Ir para o catálogo</a></p></section>`,
  }), 404);

  const asset = (res, body, type) => res.type(type).set('Cache-Control', 'public, max-age=3600').send(body);
  router.get('/assets/store.css', (_, r) => asset(r, css, 'text/css'));
  router.get('/assets/store.js', (_, r) => asset(r, storeJs, 'application/javascript'));
  router.get('/assets/ui.js', (_, r) => asset(r, uiJs, 'application/javascript'));
  const ofertaJs = readFileSync(new URL('./assets/oferta.js', import.meta.url), 'utf8');
  router.get('/assets/oferta.js', (_, r) => asset(r, ofertaJs, 'application/javascript'));
  const stripeFormJs = readFileSync(new URL('./assets/stripe-form.js', import.meta.url), 'utf8');
  router.get('/assets/stripe-form.js', (_, r) => asset(r, stripeFormJs, 'application/javascript'));
  const mpCardJs = readFileSync(new URL('./assets/mercadopago-card.js', import.meta.url), 'utf8');
  router.get('/assets/mercadopago-card.js', (_, r) => asset(r, mpCardJs, 'application/javascript'));
  // Marca provisória (selo com as iniciais de STORE_NAME), gerada aqui até chegar o logo definitivo.
  const marcaSvg = brandSvg();
  router.get('/assets/marca.svg', (_, r) => r.type('image/svg+xml').set('Cache-Control', 'public, max-age=86400').send(marcaSvg));
  for (const [file, type] of [['correios.webp', 'image/webp']]) {
    const body = readFileSync(new URL('./assets/' + file, import.meta.url));
    router.get('/assets/' + file, (_, r) => r.type(type).set('Cache-Control', 'public, max-age=604800').send(body));
  }
  // Logos das formas de pagamento (Pix: Banco Central, domínio público; bandeiras: aaronfagan/svg-credit-card-payment-icons, Apache-2.0).
  for (const file of ['pix', 'visa', 'mastercard', 'elo', 'amex', 'hipercard', 'diners', 'discover', 'hiper']) {
    const body = readFileSync(new URL(`./assets/pagamento/${file}.svg`, import.meta.url));
    router.get(`/assets/pagamento/${file}.svg`, (_, r) => r.type('image/svg+xml')
      .set({ 'Cache-Control': 'public, max-age=604800', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" }).send(body));
  }
  router.get('/assets/favicon.svg', (_, r) => r.type('image/svg+xml').set('Cache-Control', 'public, max-age=86400').send(favicon));

  registerStorePages(router, { send, layout: page });
  router.use(createPublicTracking({ db, render: (res, options, status) => send(res, page(options), status) }));
  // Link "Não quero mais receber" dos e-mails de recuperação (migração 059).
  router.use(createDescadastro({ db, render: (res, options, status) => send(res, page(options), status) }));

  router.get('/robots.txt', (_, r) => r.type('text/plain').set('Cache-Control', 'public, max-age=3600').send(robotsTxt({ origin: publicOrigin, index: Boolean(publicOrigin) })));
  router.get('/sitemap.xml', async (_, r, next) => {
    if (!publicOrigin) return r.sendStatus(404);
    try {
      const paths = staticSitemapPaths(storePageSlugs);
      if ((await customers.all()).length) paths.push('/clientes');
      for (let page = 1; page <= maxPage; page += 1) {
        const data = await repo.list({ ...parseCatalogQuery({ pagina: String(page) }), ungrouped: true });  // todas as cores
        paths.push(...data.products.map((p) => route(p.slug)));
        if (page * pageSize >= data.total) break;
      }
      // Departamentos, categorias novas e coleções com produtos (o menu já vem sem as vazias).
      const menu = await merch.menu();
      if (menu.ready) {
        for (const d of menu.departments) paths.push(d.href, ...d.categories.map((c) => c.href));
        for (const c of menu.collections) paths.push(c.href);
      }
      r.type('application/xml').set('Cache-Control', 'public, max-age=3600').send(sitemapXml(publicOrigin, paths));
    } catch (error) { next(error); }
  });

  // Uma consulta por categoria: a vitrine "recentes" pode trazer só uma categoria e deixar as outras sem foto.
  const categoryPicks = async () => (await Promise.all(
    categoryGuide.map(([slug]) => repo.list(parseCatalogQuery({ categoria: slug }))),
  )).flatMap((d) => d.products);
  /** Dados extras dos cards: avaliações, promoção de preço e selos reais (Premium, campanha vigente). */
  const extras = async (products) => {
    const slugs = [...new Set(products.map((p) => p.slug))];
    const [ratings, promos, members, camps] = await Promise.all([vitrine.ratings(slugs), vitrine.promotions(slugs), merch.memberships(slugs), merch.productCampaigns(slugs)]);
    const tags = {};
    for (const s of slugs) {
      const list = [];
      if (members[s]?.includes('premium')) list.push({ label: 'Premium', tone: 'premium' });
      if (camps[s]?.length) list.push({ label: campaignBadge(camps[s][0]), tone: 'gift' });
      if (list.length) tags[s] = list;
    }
    return { ratings, promos, tags };
  };
  /** Sem a migração 020, filtros de departamento/coleção são ignorados (o SQL deles depende dela). */
  const scoped = (f) => (menuNow?.ready ? f : { ...f, department: '', collection: '', soldOnly: false, newest: false });

  // Galeria "Quem comprou, recebeu" (filtros por link: funciona sem JavaScript e é indexável).
  router.get('/clientes', async (q, r) => {
    const pick = (v) => (typeof v === 'string' && v.length <= 100 && slugPattern.test(v) ? v : '');
    const [all, settings] = await Promise.all([customers.all(), homeSettings()]);
    const texts = settings.sections.find((s) => s.id === 'clientes') ?? {};
    send(r, page({
      title: (texts.title || 'Quem comprou, recebeu').replace(/\s*\p{Extended_Pictographic}\s*/gu, ' ').trim() + ': fotos de clientes',
      description: `Fotos e vídeos reais de clientes da ${site.name} com a chuteira em mãos, enviados de todo o Brasil.`,
      active: 'clientes',
      body: customersPage(all, base, { modalidade: pick(q.query.modalidade), produto: pick(q.query.produto), videoBase, texts: { kicker: texts.kicker, title: texts.title, text: texts.text } }),
    }));
  });

  router.get('/guia', async (_, r) => {
    const [picks, settings] = await Promise.all([categoryPicks(), homeSettings()]);
    send(r, page({
      title: 'Guia de chuteiras e tamanhos',
      description: 'Entenda a diferença entre campo, society, futsal e trava mista e saiba como medir o pé.',
      active: 'guia',
      body: guideBody(categoryTiles(picks, base, settings)),
    }));
  });

  // Pré-página de oferta para anúncios (/oferta): quiz de piso e numeração → catálogo filtrado, com a promoção principal.
  router.get('/oferta', async (_, r) => {
    const [picks, settings, meta] = await Promise.all([categoryPicks(), homeSettings(), repo.facets(menuNow?.ready ? 'chuteiras' : '').catch(() => ({ sizes: [] }))]);
    const config = new Map((settings?.categories ?? []).map((c) => [c.slug, c]));
    const categories = categoryGuide.filter(([slug]) => QUIZ_CATEGORIES.includes(slug) && config.get(slug)?.active !== false).map(([slug, name, detail]) => {
      const c = config.get(slug) ?? {};
      const sample = picks.find((p) => p.slug === c.product_slug) ?? picks.find((p) => p.slug === categorySample[slug]) ?? picks.find((p) => slugify(p.category_name) === slug);
      const image = c.image_key && base ? imageFor({ storage_key: c.image_key, alt_text: '' }, base, { sizes: '(min-width: 900px) 220px, 45vw' })
        : sample ? imageFor({ ...sample, alt_text: '' }, base, { sizes: '(min-width: 900px) 220px, 45vw' }) : '';
      return { slug, name, detail, image };
    });
    const p = settings.promo;
    const promo = p ? { label: campaignLabel(p, brl), fine: promoFine(p), gift: p.benefit === 'gift',
      image: p.benefit === 'gift' && p.gift_image && base ? imageFor({ storage_key: p.gift_image, alt_text: '' }, base, { sizes: '96px' }) : '' } : null;
    send(r, page({
      title: 'Encontre a sua chuteira',
      description: 'Responda duas perguntas e veja as chuteiras do seu piso e da sua numeração, com estoque.',
      robots: 'noindex,follow', minimal: true, bodyClass: 'page-oferta', scripts: ['/assets/oferta.js'],
      body: ofertaBody({ categories, sizes: quizSizes(meta?.sizes), promo, texts: settings.offer_page }) + benefitsBar(),
    }));
  });
  // Resposta do quiz: catálogo filtrado. Sem estoque na numeração escolhida, mostra o piso inteiro (nunca uma lista vazia).
  router.get('/oferta/ir', async (q, r) => {
    const quiz = parseQuiz(q.query);
    if (quiz.categoria && quiz.numero) {
      try {
        const { total } = await repo.list(scoped(parseCatalogQuery({ categoria: quiz.categoria, numero: quiz.numero, disponivel: '1' })));
        if (!total) quiz.numero = '';
      } catch { /* sem banco: segue com o filtro escolhido */ }
    }
    r.set('Cache-Control', 'no-store').redirect(302, quizTarget(quiz));
  });

  async function renderHome(res, settings, options) {
    const [recent, picks, best, offers, featured, reviews] = await Promise.all([
      repo.list(parseCatalogQuery({ ordem: 'recentes' })), categoryPicks(),
      repo.list(parseCatalogQuery({ ordem: 'mais-vendidos', disponivel: '1' })),
      repo.list(parseCatalogQuery({ promocao: '1', disponivel: '1', ordem: 'recentes' })),
      repo.cards([...settings.featured, ...settings.banners.map((b) => b.product_slug).filter(Boolean)]),
      vitrine.storeReviews(),
    ]);
    // "Mais vendidos" só com vendas reais; sem vendas, a seção não aparece.
    const bestSellers = best.products.filter((p) => Number(p.sold) > 0).slice(0, 8);
    let selection = featured.filter((p) => settings.featured.includes(p.slug));
    // Sem seleção definida no painel: dois modelos disponíveis de cada modalidade (variedade, não repete "Novidades").
    if (!selection.length) {
      const per = await Promise.all(categoryGuide.map(([slug]) => repo.list(parseCatalogQuery({ categoria: slug, disponivel: '1', ordem: 'mais-vendidos' }))));
      const shown = new Set(recent.products.slice(0, 8).map((p) => p.slug));
      const lists = per.map((d) => d.products.filter((p) => !shown.has(p.slug)));
      for (let i = 0; i < 2; i++) for (const l of lists) if (l[i]) selection.push(l[i]);
    }
    // Migração 020: vitrine Premium (escolhida no painel), bolas/acessórios e campanhas vigentes.
    const on = (id) => settings.sections.some((s) => s.id === id && s.active);
    const depts = (menuNow?.ready ? menuNow.departments : []).filter((d) => d.key !== 'chuteiras');
    const [premium, gearLists, campaigns] = await Promise.all([
      on('premium') ? merch.collectionSlugs('premium', 8).then((s) => repo.cards(s)) : [],
      on('bolas-acessorios') ? Promise.all(depts.map((d) => repo.list(parseCatalogQuery({ departamento: d.key, disponivel: '1', ordem: 'recentes' })))) : [],
      on('promocoes-especiais') ? merch.activeCampaigns() : [],
    ]);
    // Bolas e acessórios: alterna entre departamentos para mostrar variedade (só produtos com estoque).
    const gear = [];
    const gearDepts = depts.filter((_, i) => gearLists[i]?.products?.length);
    for (let i = 0; gear.length < 8 && i < 8; i++) for (const l of gearLists) if (l.products[i] && gear.length < 8) gear.push(l.products[i]);
    // Campanha por lista de produtos: o card leva ao primeiro produto publicado da lista.
    for (const c of campaigns) if (c.scope === 'products') c.first_product = (await repo.cards(c.product_slugs ?? []).catch(() => []))[0]?.slug;
    // Atalhos da home: Premium e departamentos que têm produto publicado (foto real de um produto deles).
    const shortcuts = {};
    if (on('categorias') && menuNow?.ready) {
      const premiumCol = menuNow.collections.find((c) => c.slug === 'premium');
      if (premiumCol) { const [first] = premium.length ? premium : await repo.cards(await merch.collectionSlugs('premium', 1)); shortcuts.premium = { href: premiumCol.href, product: first }; }
      await Promise.all(shortcutGuide.filter(([, , , kind]) => kind === 'department').map(async ([key]) => {
        const d = menuNow.departments.find((x) => x.key === key);
        if (!d) return;
        const list = gearLists[depts.indexOf(d)]?.products ?? (await repo.list(parseCatalogQuery({ departamento: key, ordem: 'recentes' }))).products;
        shortcuts[key] = { href: d.href, product: list[0] };
      }));
    }
    const all = [...recent.products, ...bestSellers, ...offers.products, ...featured, ...selection, ...premium, ...gear];
    const featuredCustomers = await customers.featured(12);
    // Seção "clientes" da página inicial: textos do painel (vazio = padrão).
    const customersStrip = (c) => (featuredCustomers.length ? customerStrip(featuredCustomers, base, { id: 'cv-home-title', kicker: c.kicker || CUSTOMER_TEXTS.kicker, title: c.title || CUSTOMER_TEXTS.title, lede: c.text || '', linkText: 'Ver todos', videoBase }) : '');
    send(res, home({ customersStrip, settings, recent, bestSellers, offers: offers.products.slice(0, 8), featured: selection, heroPool: featured, picks, reviews, premium, gear, gearDepts, campaigns, shortcuts, conversion: await exp.conversion(), ...(await extras(all)) }, base, uiNow(), options));
  }
  router.get('/', async (_, r) => renderHome(r, await homeSettings(), {}));
  // Pré-visualização do rascunho do editor da home (link gerado no painel; vence em 2 h).
  router.get('/previa-home/:token', async (q, r) => {
    const draft = await vitrine.preview(q.params.token);
    if (!draft) return notFound(r);
    return renderHome(r, draft, { preview: true });
  });
  router.get('/catalogo', async (q, r) => {
    const f = scoped(parseCatalogQuery(q.query));
    f.collection = ''; f.soldOnly = false; f.newest = false;  // coleções têm endereço próprio (/colecao/…)
    // "/catalogo" sem categoria, busca, marca ou ofertas é a vitrine de chuteiras (os links "Ver chuteiras" levam
    // para cá): bolas e acessórios ficam nos departamentos deles e continuam aparecendo na busca e no menu.
    if (!f.department && !f.category && !f.q && !f.brand && !f.sale && !f.model
      && menuNow?.ready && menuNow.departments.length > 1 && menuNow.departments.some((d) => d.key === 'chuteiras')) f.department = 'chuteiras';
    const [data, meta, settings] = await Promise.all([repo.list(f), repo.facets(f.department), homeSettings()]);
    send(r, catalog(f, data, meta, base, uiNow(), { ...(await extras(data.products)), topbar: settings.topbar }));
  });
  // Coleções: Premium e Pronta entrega (produtos escolhidos no painel) e as calculadas com dados reais.
  router.get('/colecao/:slug', async (q, r) => {
    const collection = await merch.collection(q.params.slug);
    if (!collection) return notFound(r);
    const f = { ...parseCatalogQuery(q.query), department: '', basePath: collectionLink(collection.slug) };
    if (collection.mode === 'manual') f.collection = collection.slug;
    else if (collection.mode === 'ofertas') f.sale = true;
    else if (collection.mode === 'mais-vendidos') { f.soldOnly = true; f.defaultOrder = 'mais-vendidos'; if (!q.query.ordem) f.order = 'mais-vendidos'; }
    else if (collection.mode === 'novidades') { f.newest = true; f.defaultOrder = 'recentes'; if (!q.query.ordem) f.order = 'recentes'; }
    const [data, meta, settings, perks] = await Promise.all([repo.list(f), repo.facets('', f.collection), homeSettings(),
      collection.mode === 'manual' ? merch.activeCampaigns().then((l) => l.filter((c) => c.scope === 'collection' && c.scope_value === collection.slug)) : []]);
    send(r, catalog(f, data, meta, base, { ...uiNow(), collectionCampaigns: perks }, { ...(await extras(data.products)), topbar: settings.topbar, collection }));
  });
  // Favoritos: a lista fica no navegador (ui.js) e vem no endereço; a página mostra os produtos publicados.
  router.get('/favoritos', async (q, r) => {
    const slugs = [...new Set(String(q.query.p ?? '').split(',').map((x) => x.trim()).filter((x) => x.length <= 100 && slugPattern.test(x)))].slice(0, 24);
    const items = await repo.cards(slugs);
    const ex = await extras(items);
    send(r, page({ title: 'Meus favoritos', description: `Produtos que você salvou na ${site.name}.`, robots: 'noindex,follow', active: 'favoritos', bodyClass: 'page-favorites',
      body: '<section class="wrap block"><nav class="crumb" aria-label="Você está em"><a href="/">Início</a><span>/</span><span>Favoritos</span></nav>' +
        `<h1 class="page-title">Meus favoritos</h1>` +
        (items.length
          ? `<p class="muted">${items.length} ${items.length === 1 ? 'produto salvo' : 'produtos salvos'} neste navegador. Toque no coração para remover.</p><div class="grid grid--fav">${items.map((p) => productCard(p, base, { rating: ex.ratings[p.slug], promo: ex.promos[p.slug], tags: ex.tags[p.slug] })).join('')}</div>`
          : emptyState('Nenhum favorito ainda', 'Toque no coração dos produtos para salvar aqui e comparar depois. A lista fica guardada neste navegador.') + '<p class="empty-actions"><a class="button button--primary" href="/catalogo">Explorar produtos</a></p>') +
        '</section>',
    }));
  });
  router.get('/comparar', async (q, r) => {
    const slugs = parseCompare(q.query.p);
    const items = (await Promise.all(slugs.map((s) => repo.product(s)))).filter(Boolean);
    send(r, compare(items, base, uiNow(), (await extras(items)).ratings));
  });
  // Sugestões da busca do topo (até 6 modelos). JSON simples, sem dados pessoais.
  const suggestLimiter = rateLimit({ windowMs: 60_000, limit: 90, standardHeaders: 'draft-8', legacyHeaders: false });
  router.get('/catalogo/sugestoes', suggestLimiter, async (q, r, next) => {
    try {
      const term = String(q.query.q ?? '').replace(/\s+/g, ' ').trim().slice(0, 100);
      if (term.length < 2) return r.set('Cache-Control', 'no-store').json({ items: [] });
      const data = await repo.list(parseCatalogQuery({ q: term, ordem: 'relevancia' }));
      r.set('Cache-Control', 'public, max-age=60').json({
        total: data.total,
        items: data.products.slice(0, 6).map((p) => ({ name: p.product_name, href: route(p.slug), meta: [p.brand_name, p.category_name].filter(Boolean).join(' · '), price: brl(p.price), available: p.available !== false })),
      });
    } catch (error) { next(error); }
  });
  router.get('/produto/:slug', async (q, r) => {
    const { slug } = q.params;
    if (slug.length > 100 || !slugPattern.test(slug)) return notFound(r);
    const p = await repo.product(slug);
    if (!p) return notFound(r);
    const order = ['recentes', 'maior', 'menor'].includes(q.query.avaliacoes) ? q.query.avaliacoes : 'recentes';
    const reviewStars = /^[1-5]$/.test(q.query.nota ?? '') ? q.query.nota : '';
    const reviewVerified = q.query.verificadas === '1';
    // Outros modelos reais da mesma categoria, com estoque (sem "mais vendidos" inventado).
    const [related, reviews, promoMap, members, camps, attributes, stock, conversion, colors] = await Promise.all([
      p.category_slug ? repo.list(parseCatalogQuery({ categoria: p.category_slug, disponivel: '1', ordem: 'recentes' })).then((d) => d.products.filter((x) => x.slug !== p.slug).slice(0, 4)) : [],
      vitrine.reviews(p.slug, order, { stars: Number(reviewStars) || 0, verified: reviewVerified }),
      vitrine.promotions([p.slug]),
      merch.memberships([p.slug]),
      merch.productCampaigns([p.slug]),
      exp.attributes(p.slug), exp.stock(p.slug), exp.conversion(),
      repo.colors(p.slug),
    ]);
    const near = await customers.forProduct(p.slug, p.category_slug, 8);
    const lowestCents = p.variants.length ? Math.min(...p.variants.map((x) => x.sale ?? x.price)) : 0;
    const parcelas = cardPayments ? await installments.quote(lowestCents, { waitMs: 900 }) : null;
    const customersBlock = near.items.length ? customerStrip(near.items, base, { id: 'cv-pdp-title', className: 'cv-strip--pdp',
      title: near.exact ? 'Clientes com este modelo' : `Clientes que compraram ${String(p.category_name ?? 'chuteiras').toLowerCase()}`,
      href: near.exact ? '/clientes?produto=' + encodeURIComponent(p.slug) : (p.category_slug ? '/clientes?modalidade=' + encodeURIComponent(p.category_slug) : '/clientes'), videoBase }) : '';
    // Meta (servidor): "ViewContent" com o mesmo event_id do Pixel no navegador. Em segundo plano; sem consentimento, nada.
    const eventId = conversions ? eventIdFrom(null, 'ver') : '';
    if (conversions) conversions.pageEvent(q, { name: 'ViewContent', eventId, url: (publicOrigin ?? '') + route(p.slug),
      custom: { content_ids: [p.slug], content_type: 'product', content_name: p.product_name, currency: 'BRL', ...(p.variants.length ? { value: lowestCents / 100 } : {}) } });
    return send(r, product(p, base, { ...uiNow(), eventId, footwear: footwearCategory(p.category_slug), sizeChart: await sizeChartFor(p), sizeError: q.query.erro === 'numeracao', reviewOrder: order, reviewStars, reviewVerified, reviewSent: ['ok', 'verificada'].includes(q.query.avaliacao) ? q.query.avaliacao : '', stock, lowStock: conversion.lowStock,
      // Vindo da página de pós-venda: abre o formulário com o nº do pedido (o e-mail nunca vai na URL).
      reviewPedido: /^\d{1,12}$/.test(String(q.query.pedido ?? '')) ? String(q.query.pedido) : '' },
      related, { reviews, promo: promoMap[p.slug], ...(await extras(related)), premium: Boolean(members[p.slug]?.includes('premium')), campaigns: camps[p.slug] ?? [], attributes, conversion, colors, customersBlock, installments: parcelas, perks: (await homeSettings()).perks }));
  });

  // Avaliação enviada pelo cliente: entra como pendente e só aparece depois da moderação no painel.
  const reviewLimiter = limitar('avaliacao', { windowMs: 60 * 60_000, limit: 5, standardHeaders: 'draft-8', legacyHeaders: false,
    handler: (_req, res) => res.status(429).type('text').send('Muitas avaliações enviadas. Tente novamente mais tarde.') });
  const sameOrigin = (req, res, next) => {
    const expected = publicOrigin ?? `${req.protocol}://${req.get('host')}`;
    return req.get('origin') === expected ? next() : res.status(403).type('text').send('Envie o formulário pela loja.');
  };
  router.post('/produto/:slug/avaliar', reviewLimiter, sameOrigin, express.urlencoded({ extended: false, limit: '8kb', parameterLimit: 12 }), async (q, r, next) => {
    try {
      const { slug } = q.params;
      if (slug.length > 100 || !slugPattern.test(slug)) return notFound(r);
      const { review, errors } = parseReviewForm(q.body);
      const result = errors.length ? null : await vitrine.submitReview(slug, review);
      if (result?.ok && notify) { try { Promise.resolve(notify({ tipo: 'avaliacao', slug, nota: review.nota, verificada: Boolean(result.verified) })).catch(() => {}); } catch { /* aviso opcional */ } }
      if (result?.ok) return r.redirect(303, `${route(slug)}?avaliacao=${result.verified ? 'verificada' : 'ok'}#avaliacoes`);
      if (result?.error === 'pedido') errors.push('Não encontramos um pedido pago com esse número, e-mail e produto. Confira os dados ou envie sem eles.');
      else if (result?.error === 'duplicada') errors.push('Este pedido já tem uma avaliação para este produto.');
      else if (result?.error) errors.push('Não foi possível receber avaliações agora. Tente mais tarde.');
      const p = await repo.product(slug);
      if (!p) return notFound(r);
      const [reviews, promoMap] = await Promise.all([vitrine.reviews(slug), vitrine.promotions([slug])]);
      return send(r, product(p, base, { ...uiNow(), footwear: footwearCategory(p.category_slug), sizeChart: await sizeChartFor(p), reviewErrors: errors, reviewDraft: review }, [], { reviews, promo: promoMap[slug], perks: (await homeSettings()).perks }), 422);
    } catch (error) { next(error); }
  });

  // Pedido de avaliação após a entrega (migração 052): link único enviado pelo WhatsApp ou copiado no painel.
  const tokenOk = (t) => /^[0-9a-f-]{36}$/i.test(t);
  const paginaAvaliar = (r, d, opts = {}, status = 200) => send(r, page({ title: 'Avaliar meu pedido', description: `Conte como foi a sua compra na ${site.name}.`,
    robots: 'noindex,nofollow', bodyClass: 'page-avaliar', semPopup: true, body: avaliarPedidoPage(d, opts) }), status);
  router.get('/avaliar/:token', async (q, r, next) => {
    try {
      r.set('Referrer-Policy', 'no-referrer');
      const d = tokenOk(q.params.token) ? await vitrine.pedidoParaAvaliar(q.params.token) : null;
      if (!d) return send(r, page({ title: 'Link de avaliação', robots: 'noindex,nofollow', body: `<section class="wrap block">${emptyState('Link de avaliação inválido ou vencido', 'Os links valem por 90 dias depois da entrega. Você também pode avaliar direto na página do produto.')}</section>` }), 404);
      return paginaAvaliar(r, d);
    } catch (error) { next(error); }
  });
  router.post('/avaliar/:token', reviewLimiter, sameOrigin, express.urlencoded({ extended: false, limit: '32kb', parameterLimit: 80 }), async (q, r, next) => {
    try {
      r.set('Referrer-Policy', 'no-referrer');
      const d = tokenOk(q.params.token) ? await vitrine.pedidoParaAvaliar(q.params.token) : null;
      if (!d) return notFound(r);
      const { nome, itens, errors } = parsePedidoAvaliacao(q.body, d.produtos.filter((p) => !p.avaliado).map((p) => p.slug));
      const res = errors.length ? null : await vitrine.avaliarPedido(q.params.token, nome, itens);
      if (res?.ok) {
        if (notify) { try { Promise.resolve(notify({ tipo: 'avaliacao', slug: itens[0].slug, nota: itens[0].nota, verificada: true })).catch(() => {}); } catch { /* aviso opcional */ } }
        return paginaAvaliar(r, d, { pronto: res });
      }
      if (res?.error) errors.push(res.error === 'nada' ? 'Esses produtos já foram avaliados.' : 'Não foi possível receber a avaliação agora. Tente mais tarde.');
      return paginaAvaliar(r, d, { errors, draft: q.body }, 422);
    } catch (error) { next(error); }
  });

  if (checkout) router.use(checkout({ render: (res, options, status) => send(res, page(options), status), thumb: (row) => imageFor(row, base, { sizes: '120px' }),
    // Prova social do carrinho/finalização (migração 033): 3 miniaturas + pedidos entregues.
    proof: async () => customerProof(await customers.featured(3), await customers.deliveredCount(), base,
      (await homeSettings()).sections.find((s) => s.id === 'clientes')?.checkout || '') }).router);
  router.use((error, _req, res, next) => {
    if (res.headersSent) return next(error);
    console.error('Catálogo indisponível.', /^[A-Z0-9_]{1,40}$/.test(error.code ?? '') ? error.code : 'SEM_CODIGO');
    return send(res, page({
      title: 'Catálogo indisponível',
      body: `<section class="wrap block">${emptyState('Catálogo temporariamente indisponível', 'Tente novamente mais tarde.')}</section>`,
    }), 503);
  });
  return router;
}
