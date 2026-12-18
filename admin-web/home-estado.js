// Estado compartilhado da página inicial (sc_home, migração 017): usado pelas telas Banners e Página inicial.
// Fluxo: tudo é salvo no RASCUNHO (com link de prévia de 2 h); a loja só muda ao PUBLICAR.
// A loja revalida tudo no servidor (server/vitrine-data.mjs → normalizeHome): links só internos, imagens seguras.
import { esc, icon, carregando, confirmar } from './ui.js';
import { diferencasVitrine, resumoDiferencas, PUBLICAVEL_SOZINHA } from './vitrine-diff.mjs';

// Mesma ordem de server/vitrine-data.mjs → HOME_SECTIONS. Seções vazias não aparecem na loja.
export const SECOES = [['beneficios', 'Barra de benefícios'], ['categorias', 'Compre por modalidade (categorias)'], ['destaques', 'Chuteiras em destaque (seleção da loja)'], ['premium', 'Chuteiras Premium (coleção)'], ['clientes', 'Quem comprou, recebeu (fotos de clientes)'], ['ofertas', 'Ofertas'], ['promocoes-especiais', 'Promoções especiais (brindes e descontos)'], ['mais-vendidos', 'Mais vendidos'], ['novidades', 'Novidades'], ['bolas-acessorios', 'Bolas e acessórios'], ['promo', 'Banners promocionais'], ['editorial', 'Para cada jogo, uma escolha'], ['avaliacoes', 'Avaliações de clientes'], ['confianca', 'Compra segura e políticas'], ['chamada', 'Chamada final para compra']];
// As 4 modalidades + atalhos de coleção/departamento (só aparecem na loja quando têm produto publicado).
export const CATS = [['campo', 'Campo', 'Gramado natural'], ['society', 'Society', 'Grama sintética'], ['futsal', 'Futsal', 'Quadra'], ['trava-mista', 'Trava mista', 'Gramado macio'],
  ['premium', 'Linha Premium', 'Alto desempenho'], ['bolas', 'Bolas', 'Campo, society e futsal'], ['bolsas', 'Bolsas e mochilas', 'Leve tudo pro jogo'], ['garrafas', 'Garrafas', 'Hidratação'], ['acessorios', 'Acessórios', 'Caneleiras, meias e mais']];
// Textos padrão de cada seção (os mesmos de server/storefront.mjs). Campo vazio no painel = texto padrão.
// "texto: null" = a seção não tem parágrafo; títulos grandes destacam as duas últimas palavras.
export const TEXTOS = {
  categorias: { kicker: 'Compre por modalidade', title: 'ESCOLHA SEU CAMPO.', text: '' },
  destaques: { kicker: 'Chuteiras em destaque', title: 'Chuteiras que merecem entrar em campo', text: '' },
  clientes: { kicker: 'Clientes SportsChuteiras', title: 'Quem comprou, recebeu 📦', text: 'Na página /clientes: Fotos e vídeos enviados por clientes com a compra em mãos, de vários cantos do Brasil.' },
  premium: { kicker: 'Coleção', title: 'CHUTEIRAS PREMIUM.', text: 'Seleção de alto desempenho escolhida pela SportsChuteiras. Cada modelo mantém sua modalidade, numeração e estoque reais.' },
  ofertas: { kicker: 'Preço especial', title: 'Ofertas', text: '' },
  'promocoes-especiais': { kicker: 'Promoções especiais', title: 'Vantagens em vigor', text: '' },
  'mais-vendidos': { kicker: 'Os preferidos', title: 'Mais vendidos', text: '' },
  novidades: { kicker: 'Acabaram de chegar', title: 'Novidades', text: '' },
  'bolas-acessorios': { kicker: 'Complete seu jogo', title: 'Bolas e acessórios', text: '' },
  editorial: { kicker: 'Guia rápido', title: 'PARA CADA JOGO, UMA ESCOLHA.', text: 'O piso define a chuteira. Usar o modelo certo melhora a aderência, o conforto e reduz o risco de lesão.' },
  avaliacoes: { kicker: 'Quem comprou, aprova', title: 'Avaliações de clientes', text: 'Estamos começando a reunir as avaliações de quem já joga com uma chuteira da SportsChuteiras. (Aparece enquanto não houver avaliações.)' },
  confianca: { kicker: 'Compre com tranquilidade', title: 'Do clique ao gramado', text: '' },
  chamada: { kicker: 'Pronto para jogar?', title: 'ESCOLHA A SUA E ENTRE EM CAMPO.', text: 'O futebol começa nos seus pés. Numeração do 32 ao 46, pagamento via Pix ou cartão de crédito e 7 dias para arrependimento.' },
};
export const LIMITE = { banners: 4, promo_banners: 3, perks: 8, topo: 8 };
/** Vantagens da página do produto (mesmos ícones aceitos pela loja). */
export const ICONES_VANTAGEM = [['medal', 'Medalha'], ['box', 'Caixa'], ['truck', 'Caminhão'], ['gift', 'Presente'], ['bolt', 'Raio'], ['shield', 'Escudo'], ['swap', 'Troca'], ['check', 'Visto'], ['pix', 'Pix'], ['tag', 'Etiqueta'], ['star', 'Estrela'], ['clock', 'Relógio'], ['heart', 'Coração']];
/** Barra do topo: os mesmos itens padrão da loja (server/vitrine-data.mjs). */
export const topoPadrao = () => [
  { icon: 'truck', text: 'Frete grátis para todo o Brasil', href: '/entrega' },
  { icon: 'shield', text: 'Compra segura', href: '' },
  { icon: 'pix', text: 'Pagamento via Pix', href: '' },
  { icon: 'swap', text: 'Troca em até 7 dias', href: '/trocas-e-devolucoes' },
];
export const vantagensPadrao = () => [
  { icon: 'medal', text: 'Melhor preço do Brasil' },
  { icon: 'box', text: 'Mais de 7.000 entregas realizadas' },
  { icon: 'truck', text: 'Frete grátis para todo o Brasil' },
  { icon: 'gift', text: 'Brinde em compras acima de R$ 199' },
  { icon: 'bolt', text: 'Postagem imediata em itens de Pronta Entrega' },
  { icon: 'shield', text: 'Garantia de 90 dias para defeitos de fabricação' },
  { icon: 'swap', text: 'Devolução em até 7 dias', href: '/trocas-e-devolucoes' },
];

const padrao = () => ({
  topbar: { active: true, items: topoPadrao() },
  banners: [{ active: true, name: 'Banner padrão', eyebrow: 'Coleção de campo, society e futsal', title: 'SEU PRÓXIMO JOGO COMEÇA AQUI.', subtitle: 'Encontre a chuteira ideal para seu estilo de jogo.', cta1: { label: 'Explorar chuteiras', href: '/catalogo' }, cta2: { label: 'Encontre seu modelo', href: '/guia' }, image_desktop: '', image_mobile: '', product_slug: '', text_visible: true, starts_at: '', ends_at: '' }],
  categories: CATS.map(([slug]) => ({ slug, active: true, image_key: '', product_slug: '', text: '' })),
  sections: SECOES.map(([id]) => ({ id, active: true })),
  featured: [], promo_banners: [], perks: vantagensPadrao(),
});
export const novoBanner = () => ({ active: true, name: '', eyebrow: '', title: '', subtitle: '', cta1: { label: 'Ver chuteiras', href: '/catalogo' }, cta2: { label: '', href: '' }, image_desktop: '', image_mobile: '', product_slug: '', text_visible: true, starts_at: '', ends_at: '' });
export const novoPromo = () => ({ active: true, name: '', title: '', text: '', label: 'Ver produtos', href: '/catalogo?promocao=1', image_key: '', starts_at: '', ends_at: '' });

export function completar(c) {
  const d = padrao();
  c = c && typeof c === 'object' && Object.keys(c).length ? structuredClone(c) : d;
  const tb = c.topbar || {};
  // Versão antiga (um texto só) vira o primeiro item da lista.
  c.topbar = { active: tb.active ?? true, items: Array.isArray(tb.items) ? tb.items.map((i) => ({ icon: i.icon || 'check', text: i.text || '', href: i.href || '' }))
    : tb.text ? [{ icon: 'bolt', text: tb.text, href: tb.href || '' }] : d.topbar.items };
  // Lista vazia vale: sem banner ativo, a loja não mostra o banner principal.
  c.banners = (Array.isArray(c.banners) ? c.banners : d.banners).map((b) => ({ ...novoBanner(), ...b, cta1: { ...novoBanner().cta1, ...(b.cta1 || {}) }, cta2: { label: '', href: '', ...(b.cta2 || {}) } }));
  // Mantém a ordem escolhida no painel; categorias que faltarem entram no fim.
  const salvas = (c.categories || []).filter((x) => CATS.some(([s]) => s === x?.slug));
  c.categories = [...salvas.map((x) => x.slug), ...CATS.map(([s]) => s)].filter((s, i, a) => a.indexOf(s) === i)
    .map((slug) => ({ slug, active: true, image_key: '', product_slug: '', text: '', ...(salvas.find((x) => x.slug === slug) || {}) }));
  const sec = (c.sections || []).filter((s) => SECOES.some(([id]) => id === s.id));
  // Seção nova entra logo depois da que a precede na ordem padrão (não no fim da página).
  SECOES.forEach(([id], i) => {
    if (sec.some((s) => s.id === id)) return;
    let at = 0;
    for (let j = i - 1; j >= 0; j--) { const k = sec.findIndex((s) => s.id === SECOES[j][0]); if (k >= 0) { at = k + 1; break; } }
    sec.splice(at, 0, { id, active: true });
  });
  c.sections = sec;
  c.featured = Array.isArray(c.featured) ? c.featured : [];
  c.promo_banners = (Array.isArray(c.promo_banners) ? c.promo_banners : []).map((p) => ({ ...novoPromo(), ...p }));
  c.perks = Array.isArray(c.perks) ? c.perks.map((p) => ({ icon: p.icon || 'check', text: p.text || '', ...(p.href ? { href: p.href } : {}) })) : vantagensPadrao();
  return c;
}

/** Carrega o estado e devolve um objeto com config (rascunho, se houver) e ações. */
export async function carregarHome(ctx) {
  const call = (acao, dados = {}) => ctx.request('/rest/v1/rpc/sc_home', { acao, dados });
  const e = await call('obter');
  const pub = e.publicado && Object.keys(e.publicado).length ? e.publicado : null;
  const bruto = Boolean(e.rascunho && Object.keys(e.rascunho).length && JSON.stringify(e.rascunho) !== JSON.stringify(e.publicado));
  const config = completar(bruto ? e.rascunho : pub || e.rascunho), publicado = completar(pub);
  // O que muda na loja ao publicar, parte por parte. Rascunho igual ao publicado (só formato diferente) não conta.
  const diferencas = bruto ? diferencasVitrine(publicado, config, { secoes: Object.fromEntries(SECOES), categorias: Object.fromEntries(CATS.map(([s, n]) => [s, n])) }) : [];
  const temRascunho = diferencas.length > 0;
  const h = {
    bruto: e, temRascunho, diferencas, publicadoEm: e.publicado_em, previa: e.previa, revisao: e.revisao,
    config, publicado,
    temPublicado: Boolean(pub),
    async salvar(config) {
      const r = await call('salvar_rascunho', { config, revisao: h.revisao });
      h.revisao = r.revisao; h.previa = r.previa; h.config = completar(config); h.temRascunho = true;
      return r;
    },
    async publicar() { const r = await call('publicar', { revisao: h.revisao }); h.revisao = r.revisao; h.temRascunho = false; h.publicadoEm = new Date().toISOString(); return r; },
    /** Publica só uma parte (ex.: 'offer_page'); o resto do rascunho continua esperando (migração 055). */
    async publicarParte(parte) { const r = await call('publicar_parte', { revisao: h.revisao, partes: [parte] }); h.revisao = r.revisao; return r; },
    async descartar() { const r = await call('descartar', { revisao: h.revisao }); h.revisao = r.revisao; return r; },
    linkPrevia: () => (h.previa ? ctx.loja + '/previa-home/' + h.previa : ''),
  };
  return h;
}

/** Barra fixa de publicação (rascunho → prévia → publicar). */
export function barraPublicacao(h) {
  if (!h.temRascunho) return `<div class="publish-bar is-clean" data-barra>${icon('check', 20)}<p><b>Tudo publicado.</b> ${h.publicadoEm ? 'Última publicação: ' + esc(new Date(h.publicadoEm).toLocaleString('pt-BR')) + '.' : 'A loja usa a configuração padrão.'} Alterações feitas aqui vão para um rascunho antes de entrar na loja.</p></div>`;
  const soOferta = h.diferencas.some((x) => x.parte === 'offer_page') && h.diferencas.length > 1;
  return `<div class="publish-bar publish-bar--lista" data-barra>${icon('alert', 20)}<div class="publish-bar-texto"><p><b>Rascunho com alterações não publicadas.</b> Ao publicar, muda na loja:</p>` +
    `<ul class="pub-mudancas">${h.diferencas.map((x) => `<li><b>${esc(x.rotulo)}</b>: ${esc(x.detalhe)}</li>`).join('')}</ul></div>` +
    (h.previa ? `<a class="btn btn--secondary btn--sm" href="${esc(h.linkPrevia())}" target="_blank" rel="noopener">${icon('eye', 15)} Pré-visualizar</a>` : '') +
    `<button type="button" class="btn btn--secondary btn--sm" data-descartar>Descartar</button>` +
    (soOferta ? `<button type="button" class="btn btn--secondary btn--sm" data-publicar-parte="offer_page" title="Publica só os textos da /oferta; o resto continua no rascunho">${icon('check', 15)} Publicar só a /oferta</button>` : '') +
    `<button type="button" class="btn btn--success btn--sm" data-publicar>${icon('check', 15)} ${soOferta ? 'Publicar tudo' : 'Publicar na loja'}</button></div>`;
}
export function ligarBarra(box, h, ctx) {
  const pub = box.querySelector('[data-publicar]');
  if (pub) pub.onclick = async () => {
    if (!(await confirmar({ titulo: 'Publicar na loja?', texto: 'Muda na loja em até 1 minuto: ' + resumoDiferencas(h.diferencas), ok: 'Publicar' }))) return;
    carregando(pub, async () => { try { await h.publicar(); ctx.aviso('Publicado! A loja atualiza em até 1 minuto.'); ctx.recarregar(); } catch (e) { ctx.falha(e); } });
  };
  for (const b of box.querySelectorAll('[data-publicar-parte]')) b.onclick = async () => {
    const parte = b.dataset.publicarParte;
    if (!PUBLICAVEL_SOZINHA.includes(parte)) return;
    const d = h.diferencas.find((x) => x.parte === parte), resto = h.diferencas.filter((x) => x.parte !== parte);
    if (!(await confirmar({ titulo: 'Publicar só a /oferta?', texto: `Muda na loja: ${d.rotulo}: ${d.detalhe}. Continua no rascunho, sem ir para a loja: ${resto.map((x) => x.rotulo).join(', ')}.`, ok: 'Publicar só a /oferta' }))) return;
    carregando(b, async () => {
      try { await h.publicarParte(parte); ctx.aviso('Textos da /oferta publicados. O resto do rascunho continua esperando.'); ctx.recarregar(); }
      catch (e) { ctx.falha(/Ação inválida|Parte inválida/.test(e.message) ? Error('Rode a migração 055_vitrine_campanhas.sql no Supabase para publicar só a /oferta.') : e); }
    });
  };
  const desc = box.querySelector('[data-descartar]');
  if (desc) desc.onclick = async () => {
    if (!(await confirmar({ titulo: 'Descartar o rascunho?', texto: 'Todas as alterações não publicadas (banners e página inicial) serão perdidas. A loja continua igual.', ok: 'Descartar', perigo: true }))) return;
    carregando(desc, async () => { try { await h.descartar(); ctx.aviso('Rascunho descartado.', 'info'); ctx.recarregar(); } catch (e) { ctx.falha(e); } });
  };
}

/** Converte ISO ⇄ valor de <input type="datetime-local"> (horário do navegador). */
export const paraLocal = (iso) => { if (!iso) return ''; const d = new Date(iso); return Number.isNaN(+d) ? '' : new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
export const deLocal = (v) => (v ? new Date(v).toISOString() : '');
