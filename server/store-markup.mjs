/**
 * Componentes visuais compartilhados pela vitrine publicada (server/storefront.mjs),
 * pelas páginas institucionais, pelo checkout e pela prévia local (previa/).
 * Identidade oficial: azul #086BFF · preto #101214 · branco (apoio: grafite, off-white e cinza).
 * Azul = marca e navegação. Verde #22C55E só nas ações de compra (.button--buy). O produto é o protagonista.
 */
import { isSerie } from './series.mjs';
import { site, whatsappLink, needsConsent, hasAnalytics, analytics, shippingOptions, publicOrigin, cardPayments, cardProviderName, payMethodsText } from './store-config.mjs';
import { IMAGE_WIDTHS, imagePath } from './imagens.mjs';
import { paymentBadges } from './pagamento-icones.mjs';

const brlFormat = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
export const brl = (cents) => brlFormat.format(Number(cents) / 100);
export const esc = (value = '') => String(value ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[c]);

export const siteName = site.name;
/** Categorias principais da loja: [slug, nome, detalhe]. Os kits são vendidos por série (server/series.mjs). */
export const categoryGuide = [
  ['kits-escolares', 'Kits escolares', 'Da Educação Infantil ao 9º ano'],
];
/**
 * Textos editoriais por categoria ({ title, surface, text }) e produto de exemplo da home ({ slug: produto }).
 * Vazios até a loja ter textos e fotos reais (sem promessa sobre o conteúdo dos kits).
 */
export const categoryStory = {};
export const categorySample = {};
/**
 * Atalhos extras da home (além das categorias principais): aparecem só quando o departamento/coleção tem produto.
 * [slug, nome, detalhe, tipo ('collection' | 'department')]
 */
export const shortcutGuide = [
  ['premium', 'Linha Premium', 'Alto desempenho', 'collection'],
  ['bolas', 'Bolas', 'Campo, society e futsal', 'department'],
  ['bolsas', 'Bolsas e mochilas', 'Leve tudo pro jogo', 'department'],
  ['garrafas', 'Garrafas', 'Hidratação', 'department'],
  ['acessorios', 'Acessórios', 'Caneleiras, meias e mais', 'department'],
];
export const categoryLink = (slug) => '/catalogo?categoria=' + encodeURIComponent(slug);
export const route = (slug) => '/produto/' + encodeURIComponent(slug);

const paths = {
  search: '<circle cx="10.5" cy="10.5" r="6.6"/><path d="m15.6 15.6 4.4 4.4"/>',
  bag: '<path d="M5 8h14l1.1 12.5a1 1 0 0 1-1 1.1H4.9a1 1 0 0 1-1-1.1L5 8Z"/><path d="M9 10V6.5a3 3 0 0 1 6 0V10"/>',
  arrow: '<path d="M4.5 12h14m-5.5-5.5L18.5 12 13 17.5"/>',
  back: '<path d="M19.5 12h-14m5.5-5.5L5.5 12l5.5 5.5"/>',
  chevron: '<path d="m9 5.5 6.5 6.5L9 18.5"/>',
  down: '<path d="m5.5 9 6.5 6.5L18.5 9"/>',
  box: '<path d="m3.5 7.5 8.5-4 8.5 4v9l-8.5 4-8.5-4v-9Zm0 0 8.5 4 8.5-4M12 11.5v9"/>',
  ruler: '<path d="m3 15.5 12.5-12.5 5.5 5.5L8.5 21 3 15.5Zm5-4.5 2 2m.5-5.5 2 2m.5-5.5 2 2"/>',
  field: '<rect x="2.5" y="5" width="19" height="14" rx="1.5"/><path d="M12 5v14M2.5 9.5h4v5h-4m19-5h-4v5h4"/><circle cx="12" cy="12" r="2.6"/>',
  truck: '<path d="M2.5 7h10v9h-10zM12.5 10.5H17l3 3V16h-7.5"/><circle cx="7" cy="18" r="1.8"/><circle cx="17" cy="18" r="1.8"/>',
  shield: '<path d="M12 3l7 2.5v6c0 4.2-3 7.4-7 9.5-4-2.1-7-5.3-7-9.5v-6L12 3Z"/><path d="m9 12 2.2 2.2L15.5 10"/>',
  tag: '<path d="M3.5 12.2V4.5a1 1 0 0 1 1-1h7.7a1 1 0 0 1 .7.3l8 8a1 1 0 0 1 0 1.4l-7.3 7.3a1 1 0 0 1-1.4 0l-8-8a1 1 0 0 1-.3-.7Z"/><circle cx="8" cy="8" r="1.3"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  play: '<path d="M8 5.5v13l10.5-6.5z" fill="currentColor"/>',
  menu: '<path d="M3.5 6.5h17M3.5 12h17M3.5 17.5h11"/>',
  filter: '<path d="M4 6h16M7 12h10m-7 6h4"/>',
  expand: '<path d="M9 3.5H3.5V9M15 20.5h5.5V15M3.5 3.5 10 10m10.5 10.5L14 14"/>',
  chat: '<path d="M20.5 11.5a8 8 0 0 1-8 8 8.6 8.6 0 0 1-3.5-.8L4 20l1.4-4.4A8 8 0 1 1 20.5 11.5Z"/><path d="M8.8 11.5h.01m3.2 0h.01m3.2 0h.01"/>',
  swap: '<path d="M4 8h13l-3.5-3.5M20 16H7l3.5 3.5"/>',
  lock: '<rect x="4.5" y="10.5" width="15" height="10" rx="2"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>',
  check: '<path d="m4.5 12.5 4.8 4.8L19.5 7"/>',
  pix: '<path d="m12 2.8 3.2 3.2-3.2 3.2-3.2-3.2L12 2.8Zm0 12 3.2 3.2-3.2 3.2-3.2-3.2 3.2-3.2ZM2.8 12 6 8.8 9.2 12 6 15.2 2.8 12Zm12 0L18 8.8l3.2 3.2-3.2 3.2-3.2-3.2Z"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  star: '<path d="m12 3.6 2.6 5.3 5.8.8-4.2 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.2-4.1 5.8-.8L12 3.6Z"/>',
  user: '<circle cx="12" cy="8.5" r="3.8"/><path d="M4.5 20.5a7.5 7.5 0 0 1 15 0"/>',
  minus: '<path d="M5 12h14"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  card: '<rect x="2.5" y="5.5" width="19" height="13" rx="2.2"/><path d="M2.5 10h19M6 14.8h4"/>',
  bolt: '<path d="M13 2.8 5.5 13.2h6l-1 8 7.5-10.4h-6l1-8Z"/>',
  medal: '<circle cx="12" cy="14.5" r="5.5"/><path d="m8.5 10.2-3-6.7h4.2l2.3 5m3.5 1.7 3-6.7h-4.2l-2.3 5"/><path d="m12 12 .9 1.8 2 .3-1.5 1.4.4 2-1.8-1-1.8 1 .4-2-1.5-1.4 2-.3L12 12Z"/>',
  gift: '<rect x="3.5" y="8.5" width="17" height="4" rx="1"/><path d="M5 12.5v8h14v-8M12 8.5v12M12 8.5c-1.5-3.5-5.5-4.5-5.5-1.8C6.5 8.5 9.5 8.5 12 8.5Zm0 0c1.5-3.5 5.5-4.5 5.5-1.8 0 1.8-3 1.8-5.5 1.8Z"/>',
  whatsapp: '<path d="M20.5 11.6a8.5 8.5 0 0 1-12.6 7.4L3.5 20.5l1.5-4.3a8.5 8.5 0 1 1 15.5-4.6Z"/><path d="M9 8.2c.3-.6.8-.6 1-.2l.8 1.8c.1.3 0 .6-.2.8l-.5.6c.6 1.3 1.6 2.3 2.9 2.9l.6-.5c.2-.2.5-.3.8-.2l1.8.8c.4.2.4.7-.2 1-1 .8-2.3.8-3.6.2a8.6 8.6 0 0 1-4-4c-.6-1.3-.6-2.6.2-3.6Z"/>',
  heart: '<path d="M12 20.2s-7.6-4.6-8.9-9.6C2.3 7.4 4.3 4.6 7.4 4.6c2 0 3.5 1.1 4.6 2.7 1.1-1.6 2.6-2.7 4.6-2.7 3.1 0 5.1 2.8 4.3 6-1.3 5-8.9 9.6-8.9 9.6Z"/>',
};
export const icon = (name, size = 20) => `<svg aria-hidden="true" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">` + (paths[name] ?? '') + '</svg>';

const boot = '<svg viewBox="0 0 320 160" aria-hidden="true" fill="none"><path d="M38 123c22-6 42-18 54-37l26-45 47 14 27 38c18 16 48 23 76 22 16-1 25 6 26 18v6H31v-5c0-4 3-9 7-11Z" stroke="currentColor" stroke-width="5" stroke-linejoin="round"/><path d="M36 139l8 9m29-9 4 9m148-9-4 9m34-9-4 9m27-9-5 9M100 81l73 8m-62-26 54 10" stroke="currentColor" stroke-width="5" stroke-linecap="round"/></svg>';

export const favicon = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#101214"/><path d="M18 40 30 16h16L34 40z" fill="#086BFF"/><path d="M14 48h28" stroke="#F5F6F2" stroke-width="5" stroke-linecap="round"/></svg>';

export function mediaBase(value) {
  if (!value) return null;
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw Error('PRODUCT_MEDIA_BASE_URL deve ser uma base HTTPS pública sem credenciais.');
  }
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url;
}

export function imageFor(row, base, { eager = false, local = false, sizes, className = '' } = {}) {
  const key = row?.storage_key;
  const parts = typeof key === 'string' && key.length <= 512 ? key.split('/') : [];
  const cls = className ? ` class="${esc(className)}"` : '';
  if (base && parts.length && parts.every((p) => /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(p))) {
    const loading = eager ? 'fetchpriority="high"' : 'loading="lazy"';
    if (local) {
      // Prévia local: foto direto da origem (sem a rota de redimensionamento).
      const url = new URL(parts.map(encodeURIComponent).join('/'), base);
      const src = url.hostname === '127.0.0.1' ? url.pathname : url.href;
      return `<img${cls} src="${esc(src)}" alt="${esc(row.alt_text)}"${sizes ? ` sizes="${esc(sizes)}"` : ''} ${loading} decoding="async">`;
    }
    // Loja: tamanhos reduzidos servidos por ela mesma (server/imagens.mjs), com cache de CDN.
    const file = parts.join('/');
    const srcset = IMAGE_WIDTHS.map((w) => `${imagePath(file, w)} ${w}w`).join(', ');
    return `<img${cls} src="${esc(imagePath(file, 720))}" srcset="${esc(srcset)}" sizes="${esc(sizes ?? '(min-width: 900px) 50vw, 100vw')}" alt="${esc(row.alt_text)}" ${loading} decoding="async">`;
  }
  return `<div class="placeholder">${boot}<span>Foto não disponível</span></div>`;
}

/**
 * Marca provisória em texto: selo com as iniciais do nome da loja (STORE_NAME) + nome por extenso.
 * O selo é um SVG gerado pela própria loja (/assets/marca.svg), até chegarem os arquivos do logo definitivo.
 */
export const brandInitials = (name = site.name) =>
  (name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').match(/[A-Za-z0-9]+/g) ?? ['L']).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
export const brandSvg = (name = site.name) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" role="img" aria-label="${esc(name)}">` +
  '<circle cx="32" cy="32" r="32" fill="#FF6B35"/><circle cx="32" cy="32" r="26" fill="#FFD23F"/>' +
  `<text x="32" y="41" text-anchor="middle" font-family="system-ui,Arial,sans-serif" font-size="24" font-weight="800" fill="#1B3A6B">${esc(brandInitials(name))}</text></svg>`;
const mark = '<img class="brand-mark" src="/assets/marca.svg" width="40" height="40" alt="" decoding="async">';
/** Selo em tamanho grande (rodapé). */
export const brandBadge = (size = 120) => `<img class="brand-badge" src="/assets/marca.svg" width="${size}" height="${size}" alt="${esc(site.name)}" loading="lazy" decoding="async">`;

/** Slogan grande do rodapé (STORE_SLOGAN): a segunda metade das palavras fica em destaque. */
export const footSlogan = (slogan = site.slogan) => {
  const words = String(slogan ?? '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '';
  const cut = Math.ceil(words.length / 2);
  return `<p class="foot-slogan">${esc(words.slice(0, cut).join(' ').toUpperCase())}${words.length > 1 ? `<br><span>${esc(words.slice(cut).join(' ').toUpperCase())}</span>` : ''}</p>`;
};

/** Nome por extenso: primeira palavra normal, o resto em destaque. */
export const brandLockup = () => {
  const [first, ...rest] = site.name.split(/\s+/);
  return `<a class="brand" href="/" aria-label="${esc(site.name)}: página inicial">` + mark +
    `<span class="brand-text">${esc(first)}${rest.length ? ` <em>${esc(rest.join(' '))}</em>` : ''}</span></a>`;
};

/** Estrelas (meia estrela arredondada para baixo). Sempre com texto acessível. */
export function stars(avg, { size = 14, label = true } = {}) {
  const full = Math.round(Number(avg) * 2) / 2;
  const items = [1, 2, 3, 4, 5].map((n) => {
    const state = full >= n ? 'is-full' : full >= n - 0.5 ? 'is-half' : '';
    return `<span class="star ${state}">${icon('star', size)}</span>`;
  }).join('');
  return `<span class="stars"${label ? ` role="img" aria-label="Nota ${esc(String(avg).replace('.', ','))} de 5"` : ' aria-hidden="true"'}>${items}</span>`;
}

/**
 * Menu da loja. `menu` vem do banco (server/catalogo-comercial.mjs) e já chega sem categorias/coleções vazias.
 * Sem ele (prévia local, banco sem a migração 020), usa o menu fixo de chuteiras de antes.
 */
const staticMenu = () => ({
  departments: [{ key: 'kits', name: 'Kits escolares', href: '/catalogo', categories: categoryGuide.map(([slug, name]) => ({ slug, short: name, href: categoryLink(slug) })) }],
  collections: [{ slug: 'ofertas', name: 'Ofertas', href: '/catalogo?promocao=1' }],
});
/** Departamentos agrupados em "Equipamentos" no menu (bolsas, porta-chuteiras, garrafas, acessórios). */
const GEAR = ['bolsas', 'garrafas', 'acessorios'];
/** Chave da marca na configuração da loja (nome sem acento, minúsculo, com hífens): a mesma regra do painel. */
export const brandKey = (name) => String(name ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
/**
 * Menu em grupos com colunas (mega menu no desktop, sanfona no celular). Só entra o que tem produto publicado:
 * o menu do banco já chega sem categorias, departamentos e coleções vazios.
 * Cada grupo: { key, label, href, columns: [{ title, links: [[href, label, key, imagem?]] }], feature? }.
 * Link com imagem (capa do painel ou foto de produto da categoria) vira card com foto no menu.
 */
const navItems = (menu) => {
  const m = menu?.departments?.length ? menu : staticMenu();
  const dept = (k) => m.departments.find((d) => d.key === k);
  const catLinks = (d) => d.categories.map((c) => [c.href, c.short ?? c.name, c.slug, c.image]);
  const cols = (m.collections ?? []).filter((c) => c.slug !== 'ofertas');
  const offers = (m.collections ?? []).find((c) => c.slug === 'ofertas');
  const groups = [];
  const kits = dept('kits');
  if (kits) {
    const columns = [{ title: 'Kits escolares', links: kits.categories.length > 1 ? [...catLinks(kits), [kits.href, 'Todos os kits', 'kits']] : [[kits.href, 'Ver todos os kits', 'kits', kits.categories[0]?.image]] }];
    if (cols.length) columns.push({ title: 'Coleções', links: cols.map((c) => [c.href, c.name, 'colecao-' + c.slug, c.image]) });
    groups.push({ key: 'kits', label: 'Kits escolares', href: kits.href, columns });
  }
  const extras = dept('complementos');
  if (extras) groups.push({ key: 'complementos', label: 'Complementos', href: extras.href, columns: [] });
  const boots = dept('chuteiras');
  if (boots) {
    const columns = [{ title: 'Modalidade', links: [...catLinks(boots), [boots.href, 'Todas as chuteiras', 'chuteiras']] }];
    if (cols.length) columns.push({ title: 'Coleções', links: cols.map((c) => [c.href, c.name, 'colecao-' + c.slug, c.image]) });
    columns.push({ title: 'Ajuda para escolher', links: [['/guia', 'Qual chuteira para cada piso', 'guia'], ['/guia#tamanhos', 'Guia de tamanhos', 'guia-tamanhos'], ['/comparar', 'Comparar modelos', 'comparar']] });
    const premium = cols.find((c) => c.slug === 'premium');
    groups.push({ key: 'chuteiras', label: 'Chuteiras', href: boots.href, columns,
      feature: premium ? { href: premium.href, kicker: 'Linha Premium', title: premium.name, text: 'Seleção de alto desempenho' } : offers ? { href: offers.href, kicker: 'Preço especial', title: 'Ofertas', text: 'Descontos reais em modelos selecionados' } : null });
  }
  const balls = dept('bolas');
  if (balls) groups.push({ key: 'bolas', label: 'Bolas', href: balls.href, columns: [{ title: 'Bolas por modalidade', links: [...catLinks(balls), [balls.href, 'Todas as bolas', 'bolas']] }] });
  const shirts = dept('camisas');
  if (shirts) groups.push({ key: 'camisas', label: 'Camisas', href: shirts.href, columns: [{ title: 'Camisas', links: shirts.categories.length > 1 ? [...catLinks(shirts), [shirts.href, 'Todas as camisas', 'camisas']] : [[shirts.href, shirts.categories[0]?.short ?? shirts.name, 'camisas', shirts.categories[0]?.image || shirts.image]] }] });
  const gear = GEAR.map(dept).filter(Boolean);
  if (gear.length) {
    groups.push({ key: 'equipamentos', label: 'Equipamentos', href: gear[0].href,
      columns: gear.map((d) => ({ title: d.name, href: d.href, links: d.categories.length > 1 ? [...catLinks(d), [d.href, 'Ver tudo', d.key]] : [[d.href, d.categories[0]?.short ?? d.name, d.key, d.categories[0]?.image || d.image]] })) });
  }
  if (cols.length) groups.push({ key: 'colecoes', label: 'Coleções', href: cols[0].href, columns: [{ title: 'Coleções da loja', links: cols.map((c) => [c.href, c.name, 'colecao-' + c.slug, c.image]) }] });
  if (offers) groups.push({ key: 'ofertas', label: 'Ofertas', href: offers.href, columns: [], hot: true });
  if (m.brands?.length > 1) groups.push({ key: 'marcas', label: 'Marcas', href: '/catalogo', brands: true,
    columns: [{ title: 'Compre por marca', links: m.brands.map((b) => [b.href, b.name, 'marca-' + b.slug, b.image]) }] });
  groups.push({ key: 'clientes', label: 'Quem recebeu', href: '/clientes', columns: [] });
  groups.push({ key: 'guia', label: 'Guia', href: '/guia', columns: [] });
  for (const g of groups) g.links = g.columns.flatMap((c) => c.links);
  return groups;
};
/** Links do menu achatados (rodapé e testes). */
export const menuLinks = (menu) => navItems(menu).flatMap((g) => g.links.length ? g.links : [[g.href, g.label, g.key]]);

/**
 * Barra do topo (Painel → Página inicial). Com mais de um item, os textos giram em faixa contínua (pausa ao passar o
 * mouse; parada para quem prefere menos movimento). A cópia da faixa fica escondida de leitores de tela e do teclado.
 */
export function topBar(topbar) {
  const items = (Array.isArray(topbar?.items) ? topbar.items : topbar?.text ? [{ icon: 'bolt', text: topbar.text, href: topbar.href }] : []).filter((i) => i?.text);
  if (!topbar?.active || !items.length) return '';
  const li = (i, hidden) => {
    const inner = `<span class="topbar-ico">${icon(i.icon || 'check', 14)}</span><span>${esc(i.text)}</span>`;
    return `<li>${i.href ? `<a class="topbar-item" href="${esc(i.href)}"${hidden ? ' tabindex="-1"' : ''}>${inner}</a>` : `<span class="topbar-item">${inner}</span>`}</li>`;
  };
  if (items.length === 1) return `<div class="topbar"><ul class="topbar-list topbar-list--single">${li(items[0])}</ul></div>`;
  // Faixa longa o bastante para não deixar buraco em telas largas (mínimo de 8 itens por volta).
  const loop = Array.from({ length: Math.ceil(8 / items.length) }, () => items).flat();
  return `<div class="topbar topbar--roll topbar--n${Math.min(loop.length, 16)}" aria-label="Avisos da loja"><div class="topbar-track">` +
    `<ul class="topbar-list">${loop.map((i, k) => li(i, k >= items.length)).join('')}</ul>` +
    `<ul class="topbar-list" aria-hidden="true">${loop.map((i) => li(i, true)).join('')}</ul></div></div>`;
}

/** Benefícios curtos ao lado do menu (apenas os reais e configurados). */
const navPerks = () => {
  const free = shippingOptions.find((o) => o.cents === 0);
  return [free && ['truck', `${free.name} Brasil`], ['lock', cardPayments ? 'Pix ou cartão' : 'Pagamento via Pix'], ['swap', 'Troca em 7 dias']].filter(Boolean)
    .map(([ic, text]) => `<li>${icon(ic, 15)}${esc(text)}</li>`).join('');
};

export function siteHeader({ q = '', cart = null, preview = false, active = '', topbar = null, menu = null } = {}) {
  const groups = navItems(menu);
  const current = (key) => active && active === key ? ' aria-current="page"' : '';
  const inGroup = (g) => g.key === active || g.links.some(([, , key]) => key === active);
  const linkList = (links) => `<ul>${links.map(([href, label, key]) => `<li><a href="${esc(href)}"${current(key)}>${esc(label)}</a></li>`).join('')}</ul>`;
  // Cards com foto: só quando há base de imagens (loja publicada) e o link tem foto; o resto continua em texto.
  const mediaBase = menu?.mediaBase ?? null;
  const withPhoto = (links) => (mediaBase ? links.filter((l) => l[3]) : []);
  const cardList = (links, cls, sizes) => `<ul class="${cls} ${cls}--${Math.min(links.length, 5)}">${links.map(([href, label, key, img]) => `<li><a class="menu-card" href="${esc(href)}"${current(key)}>` +
    `<span class="menu-card-media">${imageFor({ storage_key: img, alt_text: '' }, mediaBase, { sizes })}</span><span class="menu-card-name">${esc(label)}</span></a></li>`).join('')}</ul>`;
  const megaBody = (links) => { const cards = withPhoto(links), rest = links.filter((l) => !cards.includes(l));
    return (cards.length ? cardList(cards, 'mega-cards', '180px') : '') + (rest.length ? linkList(rest) : ''); };
  const hasCards = (g) => g.columns.some((c) => withPhoto(c.links).length);
  // Marcas: sempre em quadros; com logo enviado no painel mostra o logo, sem logo mostra o nome.
  const brandList = (links, cls) => `<ul class="${cls}">${links.map(([href, label, key, img]) => `<li><a class="brand-tile" href="${esc(href)}"${current(key)}>` +
    (img && mediaBase ? `<span class="brand-tile-logo">${imageFor({ storage_key: img, alt_text: label }, mediaBase, { sizes: '160px' })}</span>` : `<span class="brand-tile-name">${esc(label)}</span>`) +
    '</a></li>').join('')}</ul>`;
  // Desktop: mega menu abre no passar do mouse ou no foco do teclado (sem JavaScript); Esc fecha (ui.js).
  const desktop = groups.map((g) => g.brands
    ? `<div class="nav-group${inGroup(g) ? ' is-current' : ''}" data-nav-group><a class="nav-top" href="${esc(g.href)}" aria-haspopup="true"${current(g.key)}>${esc(g.label)}${icon('down', 14)}</a>` +
      `<div class="mega" role="group" aria-label="${esc(g.label)}"><div class="wrap mega-inner"><div class="mega-brands"><p class="mega-title">${esc(g.columns[0].title)}</p>${brandList(g.links, 'brand-tiles')}</div></div></div></div>`
    : g.columns.length
    ? `<div class="nav-group${inGroup(g) ? ' is-current' : ''}" data-nav-group><a class="nav-top" href="${esc(g.href)}" aria-haspopup="true"${current(g.key)}>${esc(g.label)}${icon('down', 14)}</a>` +
      `<div class="mega" role="group" aria-label="${esc(g.label)}"><div class="wrap mega-inner">` +
      `<div class="mega-cols mega-cols--${Math.min(g.columns.length, 4)}${hasCards(g) ? ' mega-cols--cards' : ''}">${g.columns.map((c) => `<div class="mega-col${withPhoto(c.links).length ? ' mega-col--cards' : ''}"><p class="mega-title">${c.href ? `<a href="${esc(c.href)}">${esc(c.title)}</a>` : esc(c.title)}</p>${megaBody(c.links)}</div>`).join('')}</div>` +
      (g.feature ? `<a class="mega-feature" href="${esc(g.feature.href)}"><small>${esc(g.feature.kicker)}</small><b>${esc(g.feature.title)}</b><span>${esc(g.feature.text)}</span><em>Ver agora ${icon('arrow', 16)}</em></a>` : '') +
      '</div></div></div>'
    : `<a class="nav-top${g.hot ? ' nav-top--hot' : ''}" href="${esc(g.href)}"${current(g.key)}>${g.hot ? icon('tag', 15) : ''}${esc(g.label)}</a>`).join('');
  // Celular: cada grupo é uma sanfona com as subcategorias (sem rolar a página inteira).
  const mobile = groups.map((g) => g.brands
    ? `<details class="mnav-group"${inGroup(g) ? ' open' : ''}><summary>${esc(g.label)}${icon('down', 18)}</summary>${brandList(g.links, 'brand-tiles brand-tiles--m')}</details>`
    : g.columns.length
    ? `<details class="mnav-group"${inGroup(g) ? ' open' : ''}><summary>${esc(g.label)}${icon('down', 18)}</summary>${g.columns.map((c) =>
      (g.columns.length > 1 ? `<p class="mnav-sub">${esc(c.title)}</p>` : '') + (() => { const cards = withPhoto(c.links);
        return (cards.length ? cardList(cards, 'mnav-cards', '42vw') : '') + c.links.filter((l) => !cards.includes(l)).map(([href, label, key]) => `<a href="${esc(href)}"${current(key)}>${esc(label)}${icon('chevron', 16)}</a>`).join(''); })()).join('')}</details>`
    : `<a href="${esc(g.href)}"${current(g.key)}${g.hot ? ' class="is-hot"' : ''}>${esc(g.label)}${icon('chevron', 18)}</a>`).join('');
  return `${topBar(topbar)}<header class="site-head" data-site-head>
  <div class="wrap head">
    <details class="mnav" data-mnav>
      <summary class="icon-btn" aria-label="Abrir menu">${icon('menu', 22)}</summary>
      <div class="mnav-panel">
        <div class="mnav-top">${brandLockup()}<button class="icon-btn" type="button" data-close-mnav aria-label="Fechar menu">${icon('close', 22)}</button></div>
        <form class="mnav-search" action="/catalogo" method="get" role="search"><label class="visually-hidden" for="busca-m">Buscar produtos</label>
          <input id="busca-m" name="q" type="search" maxlength="100" placeholder="Buscar chuteira, bola, marca…" value="${esc(q)}"><button aria-label="Buscar">${icon('search')}</button></form>
        <nav aria-label="Menu">${mobile}</nav>
        <div class="mnav-help"><a href="/favoritos" data-fav-link>${icon('heart')} Favoritos <b class="fav-count" data-fav-count></b></a><a href="/rastrear-pedido">${icon('box')} Meus pedidos</a><a href="/contato">${icon('chat')} Atendimento</a><a href="/trocas-e-devolucoes">${icon('swap')} Trocas e devoluções</a></div>
      </div>
    </details>
    ${brandLockup()}
    <form class="search" action="/catalogo" method="get" role="search">
      <label class="visually-hidden" for="busca">Buscar produtos</label>
      <input id="busca" name="q" type="search" maxlength="100" placeholder="O que você procura? Chuteira, bola, marca…" value="${esc(q)}" autocomplete="off">
      <button type="submit" aria-label="Buscar">${icon('search')}</button>
    </form>
    <div class="head-actions">
      <a class="icon-btn head-search" href="/catalogo#busca-catalogo" aria-label="Buscar produtos">${icon('search', 22)}</a>
      <a class="head-link head-track" href="/rastrear-pedido">${icon('user', 22)}<span><small>Minha compra</small>Meus pedidos</span></a>
      <a class="head-link head-fav" href="/favoritos" aria-label="Favoritos" data-fav-link>${icon('heart', 22)}<span class="head-label">Favoritos</span><b class="fav-count" data-fav-count></b></a>
      ${cart ? `<a class="bag" href="${esc(cart.href ?? '/carrinho')}" aria-label="Carrinho"${cart.drawer ? ' data-cart-trigger' : ''}>${icon('bag', 22)}<span>Carrinho</span><b class="bag-count" data-cart-count>${cart.count ?? ''}</b></a>` : ''}
    </div>
  </div>
  <div class="navbar"><div class="wrap navbar-inner">
    <nav class="nav" aria-label="Navegação principal">${desktop}</nav>
    <ul class="nav-perks" aria-label="Vantagens">${navPerks()}</ul>
  </div></div>
</header>`;
}

const whatsappButton = (context) => {
  const href = whatsappLink(context);
  if (!href) return '';
  return `<a class="whatsapp" href="${esc(href)}" target="_blank" rel="noopener" aria-label="Falar com o atendimento pelo WhatsApp">${icon('whatsapp', 30)}</a>`;
};

const consentBanner = () => needsConsent ? `<div class="consent" role="dialog" aria-modal="false" aria-labelledby="consent-title" data-consent hidden>
  <div class="consent-card">
    <div>
      <h2 id="consent-title">Sua privacidade</h2>
      <p>Usamos cookies essenciais para a loja funcionar e, com sua permissão, cookies de medição e publicidade. Você pode aceitar, recusar ou escolher por categoria. <a href="/cookies">Política de Cookies</a>.</p>
    </div>
    <div class="consent-actions">
      <button class="button button--quiet" type="button" data-consent-reject>Recusar</button>
      <button class="button button--quiet" type="button" data-consent-settings>Ajustar</button>
      <button class="button lime" type="button" data-consent-accept>Aceitar</button>
    </div>
  </div>
</div>
<dialog class="consent-dialog" data-consent-dialog aria-labelledby="consent-settings-title">
  <form method="dialog">
    <h2 id="consent-settings-title">Preferências de cookies</h2>
    <p>Essenciais são necessários e não podem ser desativados.</p>
    <label><input type="checkbox" checked disabled> Essenciais</label>
    <label><input type="checkbox" data-consent-category="analytics"> Medição de audiência</label>
    <label><input type="checkbox" data-consent-category="marketing"> Publicidade</label>
    <div class="consent-actions">
      <button class="button button--quiet" value="cancel">Cancelar</button>
      <button class="button lime" value="save" data-consent-save>Salvar preferências</button>
    </div>
  </form>
</dialog>` : '';

/**
 * Texto que a pessoa aceita no formulário. É gravado junto com o aceite de e-mail (migração 059) como prova do que foi
 * mostrado: ao mudar a frase do formulário, mude aqui.
 */
export const LEAD_CONSENT_TEXT = `Autorizo a ${site.name} a me enviar ofertas por e-mail ou WhatsApp. Veja a Política de Privacidade.`;

/**
 * Lugares do botão "Entrar no canal" (rodapé, depois do cadastro e pedido pago). O link vem do painel, então send() em
 * storefront.mjs troca cada marcador pelo botão; sem link salvo, nada aparece.
 */
export const CANAL_MARCADOR = { rodape: '<!--canal-rodape-->', cadastro: '<!--canal-cadastro-->', pedido: '<!--canal-pedido-->' };
const canalBotao = (href, classe) => `<a class="button ${classe} canal-link" href="${esc(href)}" target="_blank" rel="noopener">${icon('whatsapp', 18)} Entrar no canal do WhatsApp</a>`;
export function aplicarCanal(html, href) {
  const blocos = href ? {
    rodape: canalBotao(href, 'button--outline-light'),
    cadastro: `<div class="lead-canal"><p>Quer ver as novidades primeiro? Siga também o nosso canal.</p>${canalBotao(href, 'button--primary')}</div>`,
    pedido: `<div class="after-card after-card--canal"><h2>${icon('whatsapp', 20)} Canal ${site.name}</h2><p>Lançamentos e ofertas direto no seu WhatsApp.</p><p>${canalBotao(href, 'button--ghost')}</p></div>`,
  } : {};
  return Object.entries(CANAL_MARCADOR).reduce((s, [k, marca]) => s.replaceAll(marca, () => blocos[k] ?? ''), html);
}

/** Cadastro sem login para receber lançamentos e ofertas (migração 031; POST /leads, funciona sem JavaScript). */
export const leadForm = (origem = 'rodape') => `<section class="lead-band" id="receba-ofertas" aria-labelledby="lead-title"><div class="wrap lead-inner">
    <div class="lead-copy"><p class="lead-kicker">Clube ${site.name}</p><h2 id="lead-title">Lançamentos e ofertas antes de todo mundo</h2>
      <p>Cadastre seu e-mail ou WhatsApp e receba novidades, reposição de numerações e cupons exclusivos. Sem spam: saia quando quiser.</p>${CANAL_MARCADOR.rodape}</div>
    <form class="lead-form" method="post" action="/leads" data-lead-form novalidate>
      <input type="hidden" name="origem" value="${esc(origem)}"><input type="hidden" name="pagina" value="" data-lead-pagina>
      <div class="lead-hp" aria-hidden="true"><label>Site <input name="site" tabindex="-1" autocomplete="off"></label></div>
      <div class="lead-fields">
        <label><span>Nome <small>(opcional)</small></span><input name="nome" autocomplete="given-name" maxlength="80" placeholder="Seu nome"></label>
        <label><span>E-mail</span><input name="email" type="email" inputmode="email" autocomplete="email" maxlength="254" placeholder="voce@email.com"></label>
        <label><span>WhatsApp</span><input name="whatsapp" type="tel" inputmode="tel" autocomplete="tel-national" maxlength="20" placeholder="(11) 91234-5678"></label>
      </div>
      <label class="lead-consent"><input type="checkbox" name="consentimento" value="on" required> <span>${esc(LEAD_CONSENT_TEXT).replace('Política de Privacidade', '<a href="/privacidade">$&</a>')}</span></label>
      <button class="button lime" type="submit">Quero receber ${icon('arrow')}</button>
      <p class="lead-msg" role="status" aria-live="polite" data-lead-msg></p>
      ${CANAL_MARCADOR.cadastro}
    </form>
  </div></section>`;

/**
 * Pop-up "Ganhe 15% OFF" (migração 032; POST /leads/whatsapp). Só com JavaScript: ui.js abre depois de 8 s ou 60% de
 * rolagem, nunca no carrinho/finalização, nem para quem já enviou, fechou há menos de 7 dias ou já tem cupom.
 */
export const whatsPopup = () => `<dialog class="wpop" data-wpop aria-labelledby="wpop-title" aria-describedby="wpop-text">
  <div class="wpop-card">
    <button type="button" class="wpop-close" data-wpop-close aria-label="Fechar">${icon('close', 26)}</button>
    <div class="wpop-step" data-wpop-form-step>
      <p class="wpop-kicker">Primeira compra</p>
      <h2 id="wpop-title">Ganhe 15% OFF na sua primeira compra</h2>
      <p id="wpop-text">Deixe seu WhatsApp e o desconto é aplicado automaticamente.</p>
      <form class="wpop-form" method="post" action="/leads/whatsapp" data-wpop-form novalidate>
        <div class="lead-hp" aria-hidden="true"><label>Site <input name="site" tabindex="-1" autocomplete="off"></label></div>
        <label class="wpop-field"><span>Seu WhatsApp</span><input name="whatsapp" type="tel" inputmode="numeric" autocomplete="tel-national" maxlength="16" placeholder="(11) 91234-5678" required></label>
        <p class="wpop-msg" role="alert" data-wpop-msg></p>
        <button class="button button--buy button--lg" type="submit">Quero meu desconto</button>
        <p class="wpop-legal">Ao enviar, você aceita receber o cupom e ofertas da ${site.name} no WhatsApp. Saia quando quiser. <a href="/privacidade">Privacidade</a></p>
      </form>
    </div>
    <div class="wpop-step" data-wpop-ok-step hidden>
      <p class="wpop-ok-icon" aria-hidden="true">${icon('check', 34)}</p>
      <h2 data-wpop-ok-title tabindex="-1">Cupom BEMVINDO15 aplicado ✅</h2>
      <p data-wpop-ok-text>O desconto entra sozinho no carrinho.</p>
      <button type="button" class="button button--primary button--lg" data-wpop-close>Continuar comprando</button>
    </div>
  </div>
</dialog>`;

export function siteFooter({ preview = false, cart = true, menu = null } = {}) {
  const m = menu?.departments?.length ? menu : staticMenu();
  const boots = m.departments.find((d) => d.key === 'kits');
  const others = m.departments.filter((d) => d.key !== 'kits');
  const shopCol = [...(boots?.categories ?? []).map((c) => [c.href, c.short]), ...(m.collections ?? []).map((c) => [c.href, c.name]), [boots?.href ?? '/catalogo', 'Todos os kits']];
  const col = (title, items) => `<nav aria-label="${esc(title)}"><strong>${esc(title)}</strong>${items.map(([href, label]) => `<a href="${href}">${esc(label)}</a>`).join('')}</nav>`;
  const company = [site.company.legalName, site.company.cnpj ? 'CNPJ ' + site.company.cnpj.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5') : null, site.company.address].filter(Boolean);
  const social = [site.social.instagram && ['Instagram', site.social.instagram], site.social.tiktok && ['TikTok', site.social.tiktok]].filter(Boolean);
  return `<footer class="foot">
  ${preview ? '' : leadForm()}
  <div class="foot-band"><div class="wrap foot-band-inner">
    ${footSlogan()}
    <ul class="foot-trust">
      <li>${icon('truck')}<span><b>${esc(shippingOptions[0]?.name ?? 'Entrega')}</b> para todo o Brasil</span></li>
      <li>${icon(cardPayments ? 'card' : 'pix')}<span><b>${cardPayments ? 'Pix ou cartão' : 'Pagamento via Pix'}</b> com confirmação automática</span></li>
      <li>${icon('swap')}<span><b>7 dias</b> para arrependimento (CDC)</span></li>
    </ul>
  </div></div>
  <div class="wrap">
  <div class="footer-grid">
    <div class="footer-brand">
      ${brandBadge()}
      <p>${esc(site.description)}</p>
      ${social.length ? `<p class="social">${social.map(([name, href]) => `<a href="${esc(href)}" rel="noopener" target="_blank">${esc(name)}</a>`).join('')}</p>` : ''}
    </div>
    ${col('Chuteiras', shopCol)}
    ${others.length ? col('Bolas e acessórios', others.map((d) => [d.href, d.name])) : ''}
    ${col('Atendimento', [['/contato', 'Fale conosco'], ['/faq', 'Perguntas frequentes'], ['/rastrear-pedido', 'Rastrear pedido'], ['/clientes', 'Quem comprou, recebeu'], ['/guia#tamanhos', 'Guia de tamanhos'], ...(cart ? [['/carrinho', 'Meu carrinho']] : [])])}
    ${col('Políticas', [['/trocas-e-devolucoes', 'Trocas e devoluções'], ['/reembolso', 'Reembolso'], ['/entrega', 'Entrega e envio'], ['/privacidade', 'Privacidade'], ['/termos', 'Termos de uso'], ['/cookies', 'Cookies']])}
    <div class="footer-info">
      <strong>Pagamento</strong>
      ${paymentBadges()}
      <p>Prazo de entrega: ${esc(site.deliveryEstimate)} após a confirmação do pagamento.</p>
      ${site.support.hours ? `<p>${esc(site.support.hours)}.</p>` : ''}
      ${preview ? '<details class="local-stats"><summary>Preferências de medição</summary><label><input type="checkbox" data-local-stats> Permitir contagem de navegação neste navegador</label><p>Guarda somente totais por ação neste dispositivo. Desmarque para apagar.</p></details>' : ''}
    </div>
  </div>
  <div class="footnote">
    <span>© ${new Date().getFullYear()} ${site.name}${company.length ? ' · ' + esc(company.join(' · ')) : ''}</span>
    ${preview ? '<span class="dev-flag" title="Visível apenas no ambiente local de desenvolvimento">Ambiente local · pagamento simulado</span>' : ''}
    <span><a href="/sobre">Sobre a loja</a> · <a href="/cookies" data-cookie-preferences>Preferências de cookies</a></span>
  </div>
</div></footer>`;
}

const drawer = `<dialog id="cart-drawer" class="cart-drawer" aria-labelledby="drawer-title">
  <div class="drawer-head"><h2 id="drawer-title">Seu carrinho</h2><form method="dialog"><button class="button">Fechar</button></form></div>
  <p role="status"></p><div data-drawer-content></div></dialog>`;

export function pageLayout({ title, description = site.description, body, cart = null, preview = false, scripts = [], active = '', bodyClass = '', whatsappContext = '', cspHash = null, analyticsEvent = null, image = null, jsonLd = null, topbar = null, robots = null, minimal = false, semPopup = false, menu = null }) {
  const scriptTags = scripts.map((src) => `<script defer src="${esc(src)}"></script>`).join('');
  return `<!doctype html><html lang="pt-BR"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${esc(title)} | ${site.name}</title>
<meta name="description" content="${esc(description)}">
<meta property="og:title" content="${esc(title)} | ${site.name}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:site_name" content="${site.name}">
<meta property="og:locale" content="pt_BR">
${image ? `<meta property="og:image" content="${esc(image)}"><meta name="twitter:card" content="summary_large_image">` : `<meta name="twitter:card" content="summary">`}
${jsonLd ? `<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, '\\u003c')}</script>` : ''}
<meta name="theme-color" content="#05070D">
${hasAnalytics ? `<meta name="sports-analytics" content="ga4=${encodeURIComponent(analytics.ga4)}&meta=${encodeURIComponent(analytics.metaPixel)}&tiktok=${encodeURIComponent(analytics.tiktokPixel)}">` : ''}
${preview || robots ? `<meta name="robots" content="${esc(robots ?? 'noindex,nofollow')}">` : ''}
<link rel="icon" href="/assets/marca.svg" type="image/svg+xml"><link rel="stylesheet" href="/assets/store.css"></head>
<body${bodyClass ? ` class="${esc(bodyClass)}"` : ''}${analyticsEvent ? ` data-analytics-event="${esc(analyticsEvent.name)}" data-analytics-payload="${esc(JSON.stringify(analyticsEvent.payload ?? {}))}"` : ''}><a class="skip" href="#conteudo">Ir para o conteúdo</a>
${minimal ? `<header class="site-head site-head--minimal"><div class="wrap head">${brandLockup()}<p class="secure-flag">${icon('lock', 16)} Compra segura</p></div></header>` : siteHeader({ cart, preview, active, topbar, menu })}
<main id="conteudo" tabindex="-1">${body}</main>
${minimal ? `<footer class="foot foot--minimal"><div class="wrap footnote"><span>© ${new Date().getFullYear()} ${site.name}</span><span><a href="/trocas-e-devolucoes">Trocas</a> · <a href="/privacidade">Privacidade</a> · <a href="/termos">Termos</a> · <a href="/contato">Atendimento</a></span></div></footer>` : siteFooter({ preview, cart: Boolean(cart), menu })}
${whatsappButton(whatsappContext)}
${cart?.drawer ? drawer : ''}
<div class="toast" role="status" aria-live="polite" data-toast hidden></div>
${minimal || preview || semPopup ? '' : whatsPopup()}
${consentBanner()}
${scriptTags}</body></html>`;
}

/**
 * Desconto real (só quando há preço original maior que o atual), em % inteiro ARREDONDADO PARA BAIXO:
 * o percentual anunciado nunca é maior que o desconto de verdade. Ex.: 199,90 → 159,90 = 20,01% → 20%.
 */
export function discountPercent(list, current) {
  const l = Math.round(Number(list)); const c = Math.round(Number(current));
  if (!(l > c) || !(c > 0)) return 0;
  return Math.floor(((l - c) * 100) / l + 1e-9);
}
/** Economia em centavos (preço original − preço atual), ou 0. */
export const savings = (list, current) => (Number(list) > Number(current) && Number(current) > 0 ? Math.round(list - current) : 0);

/** Um único formato de card para vitrine, catálogo e produtos relacionados. O produto é o protagonista. */
export function productCard(p, base, { local = false, eager = false, href = null, rating = null, promo = null, tags = [] } = {}) {
  const color = cardColor(p);
  const off = p.has_sale ? discountPercent(p.list_price, p.price) : 0;
  // tags: selos reais vindos do banco (coleção Premium, campanha de brinde/desconto vigente).
  const flags = [
    off ? `<span class="badge badge--sale">−${off}%</span>` : p.has_sale ? '<span class="badge badge--sale">Oferta</span>' : '',
    promo?.name ? `<span class="badge badge--dark">${esc(promo.name)}</span>` : '',
    ...tags.slice(0, 2).map((t) => `<span class="badge badge--${t.tone === 'premium' ? 'premium' : 'gift'}">${esc(t.label)}</span>`),
  ].filter(Boolean).join('');
  const out = p.available === false;
  const link = esc(href ?? route(p.slug));
  // Até 5 fotos: a 1ª carrega normalmente; as outras só aparecem ao passar o mouse (ui.js) e são carregadas sob demanda.
  const extra = (Array.isArray(p.gallery) ? p.gallery : []).filter((k) => typeof k === 'string' && k !== p.storage_key).slice(0, 4);
  const sizesAttr = '(min-width: 1200px) 300px, (min-width: 700px) 30vw, 48vw';
  const more = base && !local && extra.length
    ? extra.map((k) => imageFor({ storage_key: k, alt_text: '' }, base, { sizes: sizesAttr, className: 'card-alt' })).join('') +
      `<span class="card-dots" aria-hidden="true">${[p.storage_key, ...extra].map((_, i) => `<i${i === 0 ? ' class="is-on"' : ''}></i>`).join('')}</span>`
    : '';
  // Tamanhos com estoque, quando todos são números: calçados (32 a 46) ou luvas (5 a 12). "Único", P/M/G etc. não entram.
  const sizes = Array.isArray(p.sizes) ? p.sizes.filter((x) => typeof x === 'string') : [];
  const shoeSizes = sizes.length && sizes.every((x) => /^\d{1,2}(?:[.,]5)?$/.test(x)) ? sizes : [];
  const shoe = shoeSizes.length && shoeSizes.every((x) => Number.parseInt(x, 10) >= 30);
  return `<article class="card${out ? ' is-out' : ''}" data-card><div class="card-media" data-card-media><a href="${link}" tabindex="-1" aria-hidden="true" class="card-media-link">` +
    imageFor(p, base, { eager, local, sizes: sizesAttr, className: 'card-main' }) + more + '</a>' +
    (flags ? `<div class="card-flags">${flags}</div>` : '') +
    (out ? '<span class="badge badge--out card-out">Esgotado</span>' : '') +
    `<button type="button" class="card-fav" data-fav="${esc(p.slug)}" data-fav-name="${esc(p.product_name)}" aria-pressed="false" aria-label="Salvar ${esc(p.product_name)} nos favoritos" hidden>${icon('heart', 18)}</button>` +
    (out ? '' : `<a class="card-quick" href="${link}#comprar" tabindex="-1">${shoeSizes.length ? (shoe ? 'Escolher numeração' : 'Escolher tamanho') : sizes.length && sizes.every(isSerie) ? 'Escolher a série' : 'Ver opções'} ${icon('arrow', 16)}</a>`) +
    `</div><a class="card-body" href="${link}"><p class="eyebrow">${esc([p.brand_name, p.category_name].filter(Boolean).join(' · '))}</p>` +
    `<h3>${esc(p.product_name)}</h3>` +
    (color ? `<p class="card-color">${esc(color)}</p>` : '') +
    (rating?.count ? `<p class="card-rating">${stars(rating.avg, { size: 12 })}<span>${esc(String(rating.avg).replace('.', ','))} (${rating.count})</span></p>` : '') +
    `<p class="price">${off ? `<del aria-label="Preço original ${esc(brl(p.list_price))}">${esc(brl(p.list_price))}</del>` : ''}<b>${esc(brl(p.price))}</b></p>` +
    (off ? `<p class="card-save">Economize ${esc(brl(savings(p.list_price, p.price)))}</p>` : '') +
    `<p class="card-pay">${icon('pix', 13)} ${cardPayments ? 'Pix ou cartão de crédito' : 'Pagamento via Pix'}</p>` +
    (shoeSizes.length && !out ? `<p class="card-sizes" aria-label="${shoe ? 'Numerações' : 'Tamanhos'} disponíveis: ${esc(shoeSizes.join(', '))}">${shoeSizes.slice(0, 6).map((x) => `<span>${esc(x)}</span>`).join('')}${shoeSizes.length > 6 ? `<span>+${shoeSizes.length - 6}</span>` : ''}</p>`
      : `<p class="card-stock ${out ? 'is-out' : 'is-ok'}">${out ? 'Sem estoque no momento' : 'Disponível'}</p>`) +
    '</a>' +
    // Comparar: só aparece com JavaScript (ui.js); a lista fica no próprio navegador.
    `<button type="button" class="card-compare" data-compare="${esc(p.slug)}" data-compare-name="${esc(p.product_name)}" aria-pressed="false" hidden>${icon('swap', 16)}<span>Comparar</span></button>` +
    '</article>';
}

export function cardColor(p) {
  // Migração 025: o card representa o modelo; as outras cores ficam na página do produto.
  if (Number.isInteger(p.model_colors) && p.model_colors > 1) return `Disponível em ${p.model_colors} cores`;
  if (Number.isInteger(p.color_count) && p.color_count > 1) return p.color_count + ' cores';
  // A prévia local fornece a única cor aprovada como `color`.
  const label = p.color_count === 1 ? p.color_label : p.color_count == null ? p.color : null;
  // Kits e complementos usam a cor "Única": não há cor para mostrar.
  if (typeof label !== 'string' || !label.trim() || label.trim() === 'Única') return '';
  const chars = Array.from(label.trim());
  return 'Cor: ' + (chars.length > 60 ? chars.slice(0, 59).join('') + '…' : chars.join(''));
}

/** Esqueleto de cards (estado de carregamento usado pelo JS quando a página troca de filtro). */
export const cardSkeletons = (n = 4) => Array.from({ length: n }, () => '<div class="card card--skeleton" aria-hidden="true"><div class="card-media"></div><div class="card-body"><span></span><span></span><span></span></div></div>').join('');

export function guideBody(cards) {
  return `<section class="guide-hero"><div class="wrap"><p class="kicker">Guia ${site.name}</p>` +
    '<h1 class="display">A CHUTEIRA CERTA<br><span>PRO SEU JOGO.</span></h1>' +
    '<p class="lede">Comece pelo piso em que você joga. Depois, acerte a numeração.</p></div></section>' +
    `<section class="wrap section"><div class="sec-head"><div><p class="kicker">Passo 1</p><h2>Escolha pelo piso</h2></div></div><div class="categories">${cards}</div></section>` +
    '<section id="tamanhos" class="wrap section guide-size"><div><p class="kicker">Passo 2</p><h2>Como medir o pé</h2>' +
    '<p class="muted">Leva dois minutos e evita troca por tamanho.</p></div><ol>' +
    '<li><b>Prepare</b>Com a meia que você usa para jogar, apoie o calcanhar na parede e fique em pé sobre uma folha.</li>' +
    '<li><b>Marque</b>Marque a ponta do dedo mais comprido e meça da marca até a parede, em centímetros.</li>' +
    '<li><b>Compare</b>Repita no outro pé e use a maior medida. O ajuste varia por modelo: em caso de dúvida, fale com o atendimento antes de comprar.</li>' +
    '</ol><p><a class="button button--primary" href="/catalogo">Ver chuteiras ' + icon('arrow') + '</a> <a class="button button--ghost" href="/contato">Tirar dúvida de tamanho</a></p></section>';
}

export const emptyState = (heading, detail) => `<div class="empty">${icon('search', 28)}<h2>${esc(heading)}</h2><p>${esc(detail)}</p></div>`;

export function benefitsStrip(items) {
  return `<div class="wrap"><div class="strip">${items.map(([n, title, detail]) =>
    `<div><b><em>${esc(n)}</em>${esc(title)}</b><span>${esc(detail)}</span></div>`).join('')}</div></div>`;
}

/** Barra de benefícios com ícones (somente benefícios reais e configurados). */
export function benefitsBar() {
  const free = shippingOptions.find((o) => o.cents === 0);
  const items = [
    ['truck', free ? `${free.name} para todo o Brasil` : 'Entrega para todo o Brasil', free ? `Entrega em ${free.prazo} após o pagamento` : `Prazo de ${site.deliveryEstimate}`, '/entrega'],
    ['box', 'Entrega acompanhada', 'Consulte cada etapa do pedido', '/rastrear-pedido'],
    ['lock', 'Compra segura', cardPayments ? 'Pix ou cartão, com confirmação automática' : 'Pix com confirmação automática do banco', '/termos'],
    ['swap', 'Trocas e devoluções', '7 dias de arrependimento, conforme o CDC', '/trocas-e-devolucoes'],
    ['chat', 'Atendimento', site.support.hours || 'Fale com a gente', '/contato'],
  ];
  return `<section class="benefits" aria-label="Por que comprar na ${site.name}"><div class="wrap"><ul>${items.map(([ic, title, text, href]) =>
    `<li><a href="${href}">${icon(ic, 24)}<span><b>${esc(title)}</b><small>${esc(text)}</small></span></a></li>`).join('')}</ul></div></section>`;
}

/** Hash CSP para JSON-LD inline (mantém a CSP sem 'unsafe-inline'). */
export async function inlineScriptHashes(html) {
  const matches = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
  if (!matches.length) return [];
  const { createHash } = await import('node:crypto');
  return matches.map(([, content]) => "'sha256-" + createHash('sha256').update(content, 'utf8').digest('base64') + "'");
}

/** Posicionamento da marca (mantido para a prévia local). */
export const brandStatement = () => `<section class="statement"><div class="wrap statement-inner">
  <div><p class="kicker">${esc(site.name)}</p>
  <h2>SEU JOGO.<br>SUA CHUTEIRA.<br><span>SEU ESTILO.</span></h2></div>
  <div><p>Cada partida exige o equipamento certo. Explore opções para campo, society, futsal e trava mista e encontre o modelo que combina com a sua maneira de jogar.</p>
  <a class="button lime" href="/guia">Como escolher a minha ${icon('arrow')}</a></div>
</div></section>`;

/** Benefícios reais e configurados — sem garantia extra ou prazos não confirmados. */
export function trustGrid(c = {}) {
  const items = [
    ['truck', 'Entrega para todo o Brasil', `Prazo de ${site.deliveryEstimate} após a confirmação do pagamento.`, '/entrega'],
    ['box', 'Pedido acompanhado', 'Consulte as etapas registradas do seu pedido na página de rastreio.', '/rastrear-pedido'],
    ['swap', 'Trocas e devoluções', 'Arrependimento em até 7 dias do recebimento, conforme o CDC.', '/trocas-e-devolucoes'],
    ['chat', 'Atendimento', site.support.hours ? `${site.support.hours}.` : 'Fale com a gente pelos canais da página de contato.', '/contato'],
    ['shield', 'Compra segura', 'Preço e estoque conferidos no servidor; pagamento processado ' + (cardPayments ? `pelo provedor Pix ou pelo ${cardProviderName} (cartão).` : 'pelo provedor Pix.'), '/termos'],
  ];
  return `<section class="wrap section trust" aria-labelledby="trust-title"><div class="sec-head"><div><p class="kicker">${esc(c.kicker || 'Compre com tranquilidade')}</p><h2 id="trust-title">${esc(c.title || 'Do clique ao gramado')}</h2>${c.text ? `<p class="sec-lede">${esc(c.text)}</p>` : ''}</div></div><ul class="trust-grid">${items.map(([ic, title, text, href]) =>
    `<li><a href="${href}">${icon(ic, 24)}<b>${esc(title)}</b><span>${esc(text)}</span></a></li>`).join('')}</ul></section>`;
}

/* ---------------------------------------------------------------- SEO */
const NL = String.fromCharCode(10);

/** Parâmetros que definem uma página própria do catálogo; os demais são filtros. */
const indexableParams = new Set(['categoria', 'pagina']);

/**
 * Acrescenta URL canônica, og:url/og:type e, em resultados filtrados, noindex.
 * `origin` vem de APP_ORIGIN; sem ele, nada é inserido.
 */
export function withSeo(html, req, origin) {
  if (!origin || !req || !html.includes('</head>')) return html;
  const url = new URL(req.originalUrl ?? req.url ?? '/', origin);
  const canonical = new URL(url.pathname, origin);
  let filtered = false;
  for (const [key, value] of url.searchParams) {
    if (indexableParams.has(key) && url.pathname === '/catalogo') canonical.searchParams.set(key, value);
    else filtered = true;
  }
  if (canonical.searchParams.get('pagina') === '1') canonical.searchParams.delete('pagina');
  const type = url.pathname.startsWith('/produto/') ? 'product' : 'website';
  const tags = `<link rel="canonical" href="${esc(canonical.href)}"><meta property="og:url" content="${esc(canonical.href)}"><meta property="og:type" content="${type}">` +
    (filtered && !html.includes('name="robots"') ? '<meta name="robots" content="noindex,follow">' : '');
  return html.replace('</head>', tags + '</head>');
}

/** Dados estruturados da loja (home). */
export const siteJsonLd = (origin) => origin ? {
  '@context': 'https://schema.org',
  '@graph': [
    { '@type': 'OnlineStore', name: site.name, slogan: site.slogan, url: new URL('/', origin).href },
    { '@type': 'WebSite', name: site.name, url: new URL('/', origin).href,
      potentialAction: { '@type': 'SearchAction', target: new URL('/catalogo', origin).href + '?q={search_term_string}', 'query-input': 'required name=search_term_string' } },
  ],
} : null;

/** Product + Offer usando apenas dados reais do cadastro. aggregateRating só com avaliações aprovadas. */
export function productJsonLd(p, { origin, price, inStock, image, rating = null }) {
  return {
    '@context': 'https://schema.org', '@type': 'Product', name: p.product_name, sku: p.slug,
    brand: p.brand_name ? { '@type': 'Brand', name: p.brand_name } : undefined,
    color: p.color || undefined,
    category: p.category_name || undefined,
    description: p.description?.trim() || undefined,
    image: image || undefined,
    aggregateRating: rating?.count ? { '@type': 'AggregateRating', ratingValue: rating.avg, reviewCount: rating.count, bestRating: 5, worstRating: 1 } : undefined,
    offers: price == null ? undefined : {
      '@type': 'Offer', priceCurrency: 'BRL', price: (price / 100).toFixed(2),
      availability: inStock ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
      url: origin ? new URL(route(p.slug), origin).href : route(p.slug),
    },
  };
}

export function robotsTxt({ origin, index }) {
  if (!index) return 'User-agent: *' + NL + 'Disallow: /' + NL;
  return ['User-agent: *', 'Allow: /', 'Disallow: /admin', 'Disallow: /carrinho', 'Disallow: /checkout', 'Disallow: /rastreio/',
    'Disallow: /catalogo/sugestoes', 'Disallow: /previa-home/', origin ? 'Sitemap: ' + new URL('/sitemap.xml', origin).href : ''].filter(Boolean).join(NL) + NL;
}

export function sitemapXml(origin, paths) {
  const xmlEsc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);
  return '<?xml version="1.0" encoding="UTF-8"?>' + NL + '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' + NL +
    [...new Set(paths)].map((p) => `  <url><loc>${xmlEsc(new URL(p, origin).href)}</loc></url>`).join(NL) + NL + '</urlset>' + NL;
}

/** Lista de caminhos públicos e indexáveis. */
export const staticSitemapPaths = (pageSlugs) => ['/', '/catalogo', ...categoryGuide.map(([slug]) => categoryLink(slug)), '/guia', ...pageSlugs.map((s) => '/' + s)];
