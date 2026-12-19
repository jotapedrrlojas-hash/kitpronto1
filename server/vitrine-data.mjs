/**
 * Dados da vitrine premium (migração 017): configuração da página inicial, avaliações e promoções.
 *
 * Tudo aqui degrada com segurança: enquanto a migração 017 não roda no banco, a loja usa a
 * configuração padrão, não mostra avaliações e não aplica promoções — nunca quebra a página.
 */
import { categoryGuide, shortcutGuide, brandKey } from './store-markup.mjs';
import { cardPayments, shippingOptions } from './store-config.mjs';
import { limparOferta } from '../admin-web/oferta-textos.mjs';
import { canalSalvo, CANAL_PADRAO } from '../admin-web/canal-whatsapp.mjs';

const KEY = /^[A-Za-z0-9][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9][A-Za-z0-9_.-]*){0,3}$/;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const str = (v, max) => typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '';
/** Só caminhos internos da loja ("/catalogo?..."), nunca outro domínio. */
export const safeHref = (v, fallback = '/catalogo') => {
  const s = str(v, 300);
  return /^\/(?!\/)[^\s<>"'\\]*$/.test(s) ? s : fallback;
};
const imageKey = (v) => { const s = str(v, 200); return KEY.test(s) && !s.includes('..') ? s : ''; };
const bool = (v, d = true) => typeof v === 'boolean' ? v : d;
/** Data/hora ISO válida (agendamento de banners), ou ''. */
const when = (v) => { if (typeof v !== 'string' || !v || v.length > 40) return ''; const t = Date.parse(v); return Number.isFinite(t) ? new Date(t).toISOString() : ''; };
/** Banner dentro do período configurado (sem datas = sempre). */
export const isLive = (b, now = Date.now()) => (!b.starts_at || Date.parse(b.starts_at) <= now) && (!b.ends_at || Date.parse(b.ends_at) > now);

/**
 * Ordem padrão = jornada de compra: 1) conhecer a marca (banner + benefícios) → 2) encontrar a categoria →
 * 3) descobrir produtos → 4) avaliar opções (guia por piso) → 5) confiar (avaliações + compra segura) → 6) comprar.
 * O painel pode reordenar; seções novas entram no fim da ordem já publicada.
 */
export const HOME_SECTIONS = [
  ['beneficios', 'Barra de benefícios'],
  ['categorias', 'Compre por modalidade (categorias)'],
  ['destaques', 'Chuteiras em destaque'],
  ['premium', 'Chuteiras Premium'],
  ['clientes', 'Quem comprou, recebeu (fotos de clientes)'],
  ['ofertas', 'Ofertas'],
  ['promocoes-especiais', 'Promoções especiais (brindes e descontos)'],
  ['mais-vendidos', 'Mais vendidos'],
  ['novidades', 'Novidades'],
  ['bolas-acessorios', 'Bolas e acessórios'],
  ['promo', 'Banners promocionais'],
  ['editorial', 'Para cada jogo, uma escolha (editorial)'],
  ['avaliacoes', 'Avaliações de clientes'],
  ['confianca', 'Compra segura e políticas'],
  ['chamada', 'Chamada final para compra'],
];

/**
 * Seções novas entram logo depois da seção que as precede na ordem padrão (ex.: "Chuteiras Premium" depois
 * de "Chuteiras em destaque"), respeitando a ordem que o painel já publicou. Elas não aparecem quando vazias.
 */
export function addMissingSections(sections) {
  HOME_SECTIONS.forEach(([id], i) => {
    if (sections.some((s) => s.id === id)) return;
    let at = 0;
    for (let j = i - 1; j >= 0; j--) {
      const k = sections.findIndex((s) => s.id === HOME_SECTIONS[j][0]);
      if (k >= 0) { at = k + 1; break; }
    }
    sections.splice(at, 0, { id, active: true });
  });
  return sections;
}

/** Configuração padrão: o que a loja mostra antes de alguém editar a página inicial. */
export const defaultHome = () => ({
  topbar: { active: true, items: defaultTopbarItems() },
  banners: [{
    active: true,
    eyebrow: 'Coleção de campo, society e futsal',
    title: 'SEU PRÓXIMO JOGO COMEÇA AQUI.',
    subtitle: 'Encontre a chuteira ideal para seu estilo de jogo.',
    cta1: { label: 'Explorar chuteiras', href: '/catalogo' },
    cta2: { label: 'Encontre seu modelo', href: '/guia' },
    image_desktop: '', image_mobile: '', product_slug: '',
  }],
  categories: [...categoryGuide, ...shortcutGuide].map(([slug]) => ({ slug, active: true, image_key: '', product_slug: '', text: '' })),
  sections: HOME_SECTIONS.map(([id]) => ({ id, active: true })),
  featured: [],
  promo_banners: [],
  perks: defaultPerks(),
  brands: [],
  size_charts: defaultSizeCharts(),
  offer_page: {},
  whats_channel: CANAL_PADRAO,
});

/**
 * Tabelas de medidas por marca (página do produto → "Tabela de medidas"). Linhas: [BR, EUR, US, CM].
 * Ponto de partida: tabela Adidas enviada pela loja; o painel edita, troca e adiciona marcas.
 */
export const defaultSizeCharts = () => [{ key: 'adidas', name: 'Adidas', rows: [
  ['36', '38 2/3', '6', '24'], ['37', '39 1/3', '6.5', '24.5'], ['38', '40', '7', '25'], ['39', '41 1/3', '8', '26'], ['40', '42', '8.5', '26.5'],
  ['41', '43 1/3', '9.5', '27.5'], ['42', '44', '10', '28'], ['43', '45 1/3', '11', '29'], ['44', '46', '11.5', '29.5'],
] }];
/** Normaliza as tabelas salvas: até 30 marcas, 30 linhas, 4 colunas curtas (sem HTML). */
export const normalizeSizeCharts = (list) => (Array.isArray(list) ? list.slice(0, 30).map((c) => ({
  key: brandKey(str(c?.key || c?.name, 80)), name: str(c?.name, 60),
  rows: (Array.isArray(c?.rows) ? c.rows.slice(0, 30) : []).map((r) => (Array.isArray(r) ? [0, 1, 2, 3].map((i) => str(r[i], 10)) : []))
    .filter((r) => r.length === 4 && r[0]),
})).filter((c) => c.key && c.rows.length) : defaultSizeCharts());

/** Itens padrão da barra do topo (giram da direita para a esquerda quando há mais de um). */
/** Frete do topo e das vantagens: o nome da 1ª opção configurada (FRETE_*); sem frete configurado, não aparece. */
const freteItem = (extra = {}) => (shippingOptions[0] ? [{ icon: 'truck', text: shippingOptions[0].name + ' para todo o Brasil', ...extra }] : []);
export const defaultTopbarItems = () => [
  ...freteItem({ href: '/entrega' }),
  { icon: 'shield', text: 'Compra segura', href: '' },
  { icon: 'pix', text: cardPayments ? 'Pix ou cartão de crédito' : 'Pagamento via Pix', href: '' },
  { icon: 'swap', text: 'Troca em até 7 dias', href: '/trocas-e-devolucoes' },
];

/** Barra do topo: lista de itens (ícone, texto e link). Configuração antiga (um texto só) vira um item. */
export function normalizeTopbar(t, d = defaultHome().topbar) {
  if (!t || typeof t !== 'object') return d;
  const one = (i) => ({ icon: PERK_ICONS.includes(i?.icon) ? i.icon : 'check', text: str(i?.text, 80), href: i?.href ? safeHref(i.href, '') : '' });
  const items = Array.isArray(t.items) ? t.items.slice(0, 8).map(one).filter((i) => i.text)
    : str(t.text, 120) ? [{ icon: 'bolt', text: str(t.text, 120), href: t.href ? safeHref(t.href, '') : '' }] : d.items;
  return { active: bool(t.active, d.active), items };
}

/** Ícones aceitos na lista de vantagens (página do produto). */
export const PERK_ICONS = ['medal', 'box', 'truck', 'gift', 'bolt', 'shield', 'swap', 'check', 'pix', 'tag', 'star', 'clock', 'heart'];
/**
 * Vantagens padrão: só o que vale para qualquer loja configurada (frete das variáveis de ambiente e o direito de
 * arrependimento de 7 dias do CDC). Números de entregas, garantia e "melhor preço" só pelo painel, com dado real.
 */
export const defaultPerks = () => [
  ...freteItem(),
  { icon: 'swap', text: 'Devolução em até 7 dias', href: '/trocas-e-devolucoes' },
];

/** Normaliza o JSON salvo pelo painel (nada de HTML, links externos ou chaves de imagem estranhas). */
export function normalizeHome(raw) {
  const d = defaultHome();
  if (!raw || typeof raw !== 'object' || !Object.keys(raw).length) return d;
  const link = (x, fb) => ({ label: str(x?.label, 32), href: safeHref(x?.href, fb) });
  const banners = Array.isArray(raw.banners) ? raw.banners.slice(0, 4).map((b) => ({
    active: bool(b?.active),
    name: str(b?.name, 60),
    starts_at: when(b?.starts_at),
    ends_at: when(b?.ends_at),
    text_visible: bool(b?.text_visible),
    eyebrow: str(b?.eyebrow, 60),
    title: str(b?.title, 72),
    subtitle: str(b?.subtitle, 160),
    cta1: link(b?.cta1, '/catalogo'),
    cta2: link(b?.cta2, '/guia'),
    image_desktop: imageKey(b?.image_desktop),
    image_mobile: imageKey(b?.image_mobile),
    product_slug: SLUG.test(str(b?.product_slug, 100)) ? str(b.product_slug, 100) : '',
  })).filter((b) => b.title) : d.banners;
  const known = new Set([...categoryGuide, ...shortcutGuide].map(([s]) => s));
  const cats = Array.isArray(raw.categories) ? raw.categories.filter((c) => known.has(c?.slug)).map((c) => ({
    slug: c.slug, active: bool(c.active), image_key: imageKey(c.image_key), text: str(c.text, 40),
    product_slug: SLUG.test(str(c.product_slug, 100)) ? str(c.product_slug, 100) : '',
  })) : [];
  for (const c of d.categories) if (!cats.some((x) => x.slug === c.slug)) cats.push(c);
  const ids = new Set(HOME_SECTIONS.map(([id]) => id));
  const sections = Array.isArray(raw.sections) ? raw.sections.filter((s) => ids.has(s?.id)).map((s) => ({ id: s.id, active: bool(s.active), ...sectionCopy(s) })) : [];
  addMissingSections(sections);
  return {
    topbar: normalizeTopbar(raw.topbar, d.topbar),
    // Lista salva pelo painel vale mesmo vazia: sem banner ativo, a página inicial não mostra o banner principal.
    banners: Array.isArray(raw.banners) ? banners : d.banners,
    categories: cats,
    sections,
    featured: Array.isArray(raw.featured) ? [...new Set(raw.featured.map((s) => str(s, 100)).filter((s) => SLUG.test(s)))].slice(0, 12) : [],
    perks: Array.isArray(raw.perks) ? raw.perks.slice(0, 8).map((p) => ({ icon: PERK_ICONS.includes(p?.icon) ? p.icon : 'check', text: str(p?.text, 90), ...(p?.href ? { href: safeHref(p.href, '') } : {}) })).filter((p) => p.text) : d.perks,
    // Logos das marcas no menu: { key (nome da marca normalizado), name, image_key }.
    size_charts: normalizeSizeCharts(raw.size_charts),
    // Textos da pré-página /oferta (só os preenchidos; vazio = padrão de admin-web/oferta-textos.mjs).
    offer_page: limparOferta(raw.offer_page),
    // Canal do WhatsApp: só o endereço oficial de canal (vazio = botão não aparece).
    whats_channel: canalSalvo(raw.whats_channel),
    brands: Array.isArray(raw.brands) ? raw.brands.slice(0, 40).map((b) => ({ key: brandKey(str(b?.key, 80)), name: str(b?.name, 60), image_key: imageKey(b?.image_key) }))
      .filter((b) => b.key && b.image_key) : [],
    promo_banners: Array.isArray(raw.promo_banners) ? raw.promo_banners.slice(0, 3).map((p) => ({
      active: bool(p?.active), name: str(p?.name, 60), starts_at: when(p?.starts_at), ends_at: when(p?.ends_at), title: str(p?.title, 60), text: str(p?.text, 140),
      label: str(p?.label, 32) || 'Ver produtos', href: safeHref(p?.href), image_key: imageKey(p?.image_key),
    })).filter((p) => p.title) : [],
  };
}

/** Textos opcionais de cada seção da home (vazio = texto padrão da loja). */
function sectionCopy(s) {
  // checkout: só na seção "clientes" (frase da galeria no carrinho e na finalização).
  const copy = { kicker: str(s?.kicker, 60), title: str(s?.title, 80), text: str(s?.text, 280), checkout: s?.id === 'clientes' ? str(s?.checkout, 120) : '' };
  return Object.fromEntries(Object.entries(copy).filter(([, v]) => v));
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function vitrineRepository(db, { log = console.error } = {}) {
  let ready = null;
  let checkedAt = 0;
  let syncedAt = 0;
  async function isReady() {
    if (ready || Date.now() - checkedAt < 60_000) return Boolean(ready);
    checkedAt = Date.now();
    const { rows: [r] } = await db.query("SELECT to_regclass('sports.product_reviews') IS NOT NULL AND to_regclass('sports.home_settings') IS NOT NULL AND to_regprocedure('sports.sync_promotions()') IS NOT NULL AS ok")
      .catch(() => ({ rows: [] }));
    ready = Boolean(r?.ok);
    return ready;
  }
  // Migração 052 (avaliações reais): destaque, ordem, resposta da loja e pedido de avaliação. Sem ela, tudo segue como antes.
  let fase5 = null, fase5Em = 0;
  async function temFase5() {
    if (fase5 || Date.now() - fase5Em < 60_000) return Boolean(fase5);
    fase5Em = Date.now();
    const { rows: [r] } = await db.query("SELECT to_regprocedure('sports.pedido_para_avaliar(uuid)') IS NOT NULL AS ok").catch(() => ({ rows: [] }));
    fase5 = Boolean(r?.ok);
    return fase5;
  }
  const safe = async (fallback, fn) => {
    try { return (await isReady()) ? await fn() : fallback; } catch (error) {
      log('vitrine.dados', /^[A-Z0-9_]{1,40}$/.test(error?.code ?? '') ? error.code : 'SEM_CODIGO');
      return fallback;
    }
  };

  return {
    isReady,
    /** Aplica/desfaz promoções no máximo uma vez por minuto por instância (o painel também sincroniza). */
    syncPromotions: () => safe(0, async () => {
      if (Date.now() - syncedAt < 60_000) return 0;
      syncedAt = Date.now();
      const { rows: [r] } = await db.query('SELECT sports.sync_promotions() AS n');
      return r?.n ?? 0;
    }),
    home: () => safe(defaultHome(), async () => {
      const { rows: [r] } = await db.query('SELECT published FROM sports.home_settings WHERE singleton');
      return normalizeHome(r?.published);
    }),
    /** Rascunho para a pré-visualização do painel (token aleatório, válido por 2 h). */
    preview: (token) => safe(null, async () => {
      if (!UUID.test(token ?? '')) return null;
      const { rows: [r] } = await db.query('SELECT draft FROM sports.home_settings WHERE singleton AND preview_token = $1::uuid AND preview_expires_at > now()', [token]);
      return r ? normalizeHome(r.draft) : null;
    }),
    /** { slug: { avg, count } } para os cards. */
    ratings: (slugs) => safe({}, async () => {
      if (!slugs.length) return {};
      const { rows } = await db.query('SELECT slug, round(avg(rating)::numeric, 1)::float AS avg, count(*)::int AS count FROM sports.public_reviews WHERE slug = ANY($1::text[]) GROUP BY slug', [slugs]);
      return Object.fromEntries(rows.map((r) => [r.slug, { avg: Number(r.avg), count: r.count }]));
    }),
    /** Promoção vigente por produto (para mostrar o fim real da campanha). */
    promotions: (slugs) => safe({}, async () => {
      if (!slugs.length) return {};
      const { rows } = await db.query('SELECT slug, name, percent, ends_at, show_countdown FROM sports.public_promotions WHERE slug = ANY($1::text[])', [slugs]);
      return Object.fromEntries(rows.map((r) => [r.slug, r]));
    }),
    /** Avaliações aprovadas de um produto, com resumo e distribuição por nota. */
    /** Filtros opcionais (nota exata, só compras verificadas) afetam só a lista; o resumo usa todas as aprovadas. */
    reviews: (slug, order = 'recentes', { stars = 0, verified = false } = {}) => safe(null, async () => {
      const novo = await temFase5();
      // "Mais recentes" (padrão) põe primeiro as destacadas no painel, na ordem escolhida; as outras ordens ignoram o destaque.
      const sort = { recentes: (novo ? 'destaque DESC, posicao ASC NULLS LAST, ' : '') + 'reviewed_at DESC, id DESC', maior: 'rating DESC, reviewed_at DESC', menor: 'rating ASC, reviewed_at DESC' }[order]
        ?? 'reviewed_at DESC, id DESC';
      const extra = novo ? ', destaque, resposta_loja, canal, incentivada' : '';
      const { rows } = await db.query(`SELECT id, public_name, rating, title, comment, photo_keys, verified_purchase, reviewed_at${extra} FROM sports.public_reviews WHERE slug = $1 ORDER BY ${sort} LIMIT 200`, [slug]);
      const dist = [5, 4, 3, 2, 1].map((n) => rows.filter((r) => r.rating === n).length);
      const avg = rows.length ? rows.reduce((s, r) => s + r.rating, 0) / rows.length : 0;
      const items = rows.filter((r) => (!stars || r.rating === stars) && (!verified || r.verified_purchase)).slice(0, 60);
      return {
        items, count: rows.length, avg: Math.round(avg * 10) / 10, dist,
        recommend: rows.length ? Math.floor((rows.filter((r) => r.rating >= 4).length * 100) / rows.length) : null,
        verified: rows.filter((r) => r.verified_purchase).length,
      };
    }),
    /** Página /avaliar/<token> (pedido entregue): produtos do pedido e quais já foram avaliados. null = link inválido ou vencido. */
    pedidoParaAvaliar: (token) => safe(null, async () => {
      if (!(await temFase5()) || !UUID.test(token)) return null;
      const { rows: [r] } = await db.query('SELECT sports.pedido_para_avaliar($1::uuid) AS d', [token]);
      return r?.d ?? null;
    }),
    /**
     * Avaliações enviadas pelo link do pedido: uma por produto, todas PENDENTES (moderação), com o pedido ligado
     * (selo "Compra verificada" pelo gatilho da 046). O cupom, se houver, vem depois de avaliar, com qualquer nota.
     */
    avaliarPedido: (token, nome, itens) => safe({ error: 'indisponivel' }, async () => {
      if (!(await temFase5()) || !UUID.test(token)) return { error: 'link' };
      const { rows: [o] } = await db.query(`SELECT rr.order_id, rr.estado, s.cupom FROM sports.review_requests rr JOIN sports.orders o ON o.id = rr.order_id
        LEFT JOIN sports.review_settings s ON s.singleton WHERE rr.token = $1::uuid AND o.status = 'delivered' AND rr.criado_em > now() - interval '90 days'`, [token]);
      if (!o) return { error: 'link' };
      let n = 0;
      for (const it of itens) {
        const { rows: [p] } = await db.query(`SELECT p.id FROM sports.products p WHERE p.slug = $1 AND EXISTS (SELECT 1 FROM sports.order_items i
          JOIN sports.variants v ON v.id = i.variant_id WHERE i.order_id = $2 AND v.product_id = p.id)`, [it.slug, o.order_id]);
        if (!p) continue;
        const { rows: novas } = await db.query(`INSERT INTO sports.product_reviews (product_id, order_id, public_name, rating, title, comment, status, verified_purchase,
            source, canal, incentivada, authorization_note)
          SELECT $1, $2, $3, $4, $5, $6, 'pending', true, 'site', 'site', $7, 'Enviada pelo cliente no link do pedido entregue, com aceite de publicação.'
          WHERE NOT EXISTS (SELECT 1 FROM sports.product_reviews WHERE order_id = $2 AND product_id = $1) RETURNING id`,
        [p.id, o.order_id, nome, it.nota, it.titulo, it.comentario, Boolean(o.cupom)]);
        n += novas.length;
      }
      if (!n) return { error: 'nada' };
      await db.query(`UPDATE sports.review_requests SET estado = 'respondido', respondido_em = coalesce(respondido_em, now()), cupom = coalesce(cupom, $2)
        WHERE order_id = $1`, [o.order_id, o.cupom ?? null]);
      return { ok: true, avaliadas: n, cupom: o.cupom ?? null };
    }),
    /** Avaliações recentes da loja (home): nota média geral e últimas aprovadas. */
    storeReviews: () => safe(null, async () => {
      const { rows: [s] } = await db.query('SELECT count(*)::int AS count, round(avg(rating)::numeric, 1)::float AS avg FROM sports.public_reviews');
      if (!s?.count) return { count: 0, avg: 0, items: [] };
      const { rows } = await db.query(`SELECT r.public_name, r.rating, r.title, r.comment, r.verified_purchase, r.reviewed_at, r.slug, p.name AS product_name
        FROM sports.public_reviews r JOIN sports.products p ON p.slug = r.slug WHERE r.rating >= 4 ORDER BY r.reviewed_at DESC, r.id DESC LIMIT 6`);
      return { count: s.count, avg: Number(s.avg), items: rows };
    }),
    /**
     * Avaliação enviada pelo cliente no site: entra como PENDENTE.
     * "Compra verificada" só quando número do pedido + e-mail batem com um pedido pago que contém o produto.
     */
    submitReview: (slug, input) => safe({ error: 'indisponivel' }, async () => {
      const { rows: [p] } = await db.query('SELECT id FROM sports.products WHERE slug = $1 AND published_at IS NOT NULL AND published_at <= now()', [slug]);
      if (!p) return { error: 'produto' };
      let orderId = null;
      if (input.pedido && input.email) {
        const { rows: [o] } = await db.query(`SELECT o.id FROM sports.orders o
          JOIN sports.order_private_details d ON d.order_id = o.id
          JOIN sports.order_items oi ON oi.order_id = o.id JOIN sports.variants v ON v.id = oi.variant_id
          WHERE o.order_number = $1 AND lower(d.buyer_email) = lower($2) AND v.product_id = $3
            AND o.status IN ('confirmed','preparing','shipped','in_transit','delivered') LIMIT 1`, [input.pedido, input.email, p.id]);
        orderId = o?.id ?? null;
        if (!orderId) return { error: 'pedido' };
        const { rows: [dup] } = await db.query('SELECT 1 FROM sports.product_reviews WHERE order_id = $1 AND product_id = $2', [orderId, p.id]);
        if (dup) return { error: 'duplicada' };
      }
      await db.query(`INSERT INTO sports.product_reviews (product_id, order_id, public_name, rating, title, comment, status, verified_purchase, source, authorization_note)
        VALUES ($1, $2, $3, $4, $5, $6, 'pending', $7, 'site', 'Enviada pelo cliente no site, com aceite de publicação.')`,
      [p.id, orderId, input.nome, input.nota, input.titulo, input.comentario, Boolean(orderId)]);
      return { ok: true, verified: Boolean(orderId) };
    }),
  };
}

/** Formulário da página /avaliar/<token>: nota_<slug>, comentario_<slug>, titulo_<slug>. Produtos sem nota são pulados. */
export function parsePedidoAvaliacao(body = {}, slugs = []) {
  const nome = str(body.nome, 60), itens = [], errors = [];
  for (const slug of slugs) {
    const nota = Number.parseInt(body['nota_' + slug], 10);
    const comentario = String(body['comentario_' + slug] ?? '').replace(/\r\n/g, '\n').trim().slice(0, 2000);
    if (!nota && !comentario) continue;
    if (!(nota >= 1 && nota <= 5)) { errors.push('Escolha a nota de cada produto que for avaliar.'); continue; }
    if (comentario.length < 10) { errors.push('Escreva pelo menos 10 caracteres sobre cada produto avaliado.'); continue; }
    itens.push({ slug, nota, comentario, titulo: str(body['titulo_' + slug], 120) });
  }
  if (nome.length < 2) errors.push('Informe como seu nome deve aparecer (ex.: primeiro nome).');
  if (!itens.length && !errors.length) errors.push('Avalie pelo menos um produto.');
  if (body.aceite !== 'on') errors.push('Confirme que autoriza a publicação da avaliação.');
  return { nome, itens, errors: [...new Set(errors)] };
}

/** Valida o formulário público de avaliação. */
export function parseReviewForm(body = {}) {
  const v = {
    nome: str(body.nome, 60), nota: Number.parseInt(body.nota, 10), titulo: str(body.titulo, 120),
    comentario: String(body.comentario ?? '').replace(/\r\n/g, '\n').trim().slice(0, 2000),
    pedido: /^[0-9]{1,12}$/.test(str(body.pedido, 12)) ? str(body.pedido, 12) : '',
    email: str(body.email, 160).toLowerCase(), aceite: body.aceite === 'on',
  };
  const errors = [];
  if (v.nome.length < 2) errors.push('Informe como seu nome deve aparecer (ex.: primeiro nome).');
  if (!(v.nota >= 1 && v.nota <= 5)) errors.push('Escolha uma nota de 1 a 5 estrelas.');
  if (v.comentario.length < 10) errors.push('Conte um pouco mais (mínimo de 10 caracteres).');
  if ((v.pedido && !v.email) || (!v.pedido && v.email)) errors.push('Para marcar como compra verificada, informe o número do pedido e o e-mail usado na compra.');
  if (v.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.email)) errors.push('Informe um e-mail válido.');
  if (!v.aceite) errors.push('Confirme que autoriza a publicação da avaliação.');
  return { review: v, errors };
}
