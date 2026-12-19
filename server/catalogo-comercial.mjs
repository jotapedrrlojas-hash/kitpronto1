/**
 * Catálogo comercial (migração 020): menu por departamento, coleções (Premium, Pronta entrega etc.)
 * e campanhas de brinde/desconto avaliadas pelo banco.
 *
 * Degrada com segurança: enquanto a migração 020 não roda, a loja usa o menu fixo de kits,
 * não mostra coleções nem campanhas e o checkout segue exatamente como antes.
 */
import { categoryGuide, categoryLink } from './store-markup.mjs';

import { textoRegra } from '../admin-web/regra-promocao.mjs';

/**
 * Departamentos na ordem do menu: os kits escolares vêm primeiro. Os demais são herdados da base antiga
 * (a migração 063 ainda os aceita) e só aparecem se alguém cadastrar produto neles.
 */
export const DEPARTMENTS = [
  ['kits', 'Kits escolares'],
  ['complementos', 'Complementos'],
  ['chuteiras', 'Chuteiras'],
  ['bolas', 'Bolas'],
  ['bolsas', 'Bolsas e Mochilas'],
  ['garrafas', 'Garrafas e Hidratação'],
  ['acessorios', 'Acessórios'],
  ['camisas', 'Camisas'],
];
export const departmentLink = (key) => '/catalogo?departamento=' + encodeURIComponent(key);
export const collectionLink = (slug) => '/colecao/' + encodeURIComponent(slug);

/** Menu usado enquanto a migração 020 não existe no banco (o mesmo de antes). */
export const fallbackMenu = () => ({
  ready: false,
  departments: [{ key: 'kits', name: 'Kits escolares', href: '/catalogo', count: null,
    categories: categoryGuide.map(([slug, name]) => ({ slug, name, short: name, href: categoryLink(slug), count: null })) }],
  collections: [{ slug: 'ofertas', name: 'Ofertas', href: '/catalogo?promocao=1', count: null }],
});

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const safeCode = (error) => (/^[A-Z0-9_]{1,40}$/.test(error?.code ?? '') ? error.code : 'SEM_CODIGO');

export function merchRepository(db, { log = console.error, ttl = 60_000 } = {}) {
  let ready = null;
  let checkedAt = 0;
  let menuCache = { at: 0, value: null };

  async function isReady() {
    if (ready || Date.now() - checkedAt < 60_000) return Boolean(ready);
    checkedAt = Date.now();
    const { rows: [r] } = await db.query(`SELECT to_regclass('sports.collections') IS NOT NULL
        AND to_regprocedure('sports.campaign_benefits(jsonb)') IS NOT NULL
        AND to_regprocedure('sports.apply_order_campaigns(uuid)') IS NOT NULL AS ok`).catch(() => ({ rows: [] }));
    ready = Boolean(r?.ok);
    return ready;
  }
  const safe = async (fallback, fn) => {
    try { return (await isReady()) ? await fn() : fallback; } catch (error) {
      log('catalogo-comercial', safeCode(error));
      return fallback;
    }
  };

  /** Contagens reais das coleções calculadas (sem produto, a coleção some do menu). */
  async function collectionCounts() {
    const { rows: [r] } = await db.query(`SELECT
      (SELECT count(DISTINCT product_id) FROM sports.catalog_items WHERE sale_price_cents IS NOT NULL)::int AS ofertas,
      (SELECT count(*) FROM (SELECT product_id FROM sports.catalog_items GROUP BY product_id HAVING sum(units_sold) > 0) s)::int AS "mais-vendidos",
      (SELECT count(DISTINCT product_id) FROM sports.catalog_items)::int AS novidades`);
    return r ?? {};
  }

  async function loadMenu() {
    const [{ rows: cats }, { rows: cols }, counts] = await Promise.all([
      db.query('SELECT slug, name, short_name, department, position, products FROM sports.public_menu_categories ORDER BY position, name'),
      db.query(`SELECT c.slug, c.name, c.description, c.mode, c.position,
          (SELECT count(*) FROM sports.public_collection_products pc WHERE pc.collection_slug = c.slug)::int AS manual
        FROM sports.collections c WHERE c.visible ORDER BY c.position, c.name`),
      collectionCounts(),
    ]);
    // Foto de capa de cada categoria no menu: a 1ª foto do produto mais vendido dela (a capa do painel, quando
    // houver, entra por cima na loja). Sem foto, o menu continua em texto.
    const photos = new Map(await db.query(`SELECT DISTINCT ON (ci.category_slug) ci.category_slug AS slug, img.storage_key
        FROM sports.catalog_items ci JOIN sports.catalog_images img ON img.product_id = ci.product_id
        ORDER BY ci.category_slug, ci.units_sold DESC, ci.product_id, img.position`)
      .then(({ rows }) => rows.map((r) => [r.slug, r.storage_key]), () => []));
    const departments = DEPARTMENTS.map(([key, name]) => {
      const categories = cats.filter((c) => c.department === key && c.products > 0)
        .map((c) => ({ slug: c.slug, name: c.name, short: c.short_name, href: categoryLink(c.slug), count: c.products, image: photos.get(c.slug) ?? '' }));
      return { key, name, href: departmentLink(key), count: categories.reduce((s, c) => s + c.count, 0), categories,
        image: [...categories].sort((a, b) => b.count - a.count).find((c) => c.image)?.image ?? '' };
    }).filter((d) => d.count > 0);
    const collections = cols.map((c) => ({ slug: c.slug, name: c.name, description: c.description, mode: c.mode, href: collectionLink(c.slug),
      count: c.mode === 'manual' ? c.manual : Number(counts[c.mode] ?? 0) })).filter((c) => c.count > 0);
    // Aba "Marcas": só marcas com produto publicado, das que têm mais produtos para as que têm menos (até 12).
    const brands = await db.query(`SELECT brand_slug AS slug, min(brand_name) AS name, count(DISTINCT product_id)::int AS count
        FROM sports.catalog_items WHERE brand_slug IS NOT NULL GROUP BY brand_slug ORDER BY count DESC, name LIMIT 12`)
      .then(({ rows }) => rows.map((b) => ({ slug: b.slug, name: b.name, count: b.count, href: '/catalogo?marca=' + encodeURIComponent(b.slug), image: '' })), () => []);
    return { ready: true, departments, collections, brands };
  }

  /** Nome do combo (migração 021, view separada). Sem a migração, as campanhas seguem sem combo. */
  const withCombos = async (result, key) => {
    if (!result.rows.length) return result;
    try {
      const { rows } = await db.query('SELECT id, combo_label FROM sports.public_campaign_combos WHERE id = ANY($1::bigint[])', [[...new Set(result.rows.map((r) => r[key]))]]);
      const label = new Map(rows.map((r) => [String(r.id), r.combo_label]));
      result = { rows: result.rows.map((r) => ({ ...r, combo_label: label.get(String(r[key])) ?? null })) };
    } catch { /* sem a migração 021: sem combo */ }
    // Promoção principal e nome curto do brinde (migração 043); sem ela, nenhuma é a principal.
    try {
      const { rows } = await db.query('SELECT id, featured, gift_label FROM sports.public_campaign_promo WHERE id = ANY($1::bigint[])', [[...new Set(result.rows.map((r) => r[key]))]]);
      const extra = new Map(rows.map((r) => [String(r.id), r]));
      return { rows: result.rows.map((r) => ({ ...r, featured: Boolean(extra.get(String(r[key]))?.featured), gift_label: extra.get(String(r[key]))?.gift_label ?? null })) };
    } catch { return result; }
  };
  return {
    isReady,
    /** Menu da loja (cache curto por instância). Nunca lança: sem banco/migração, devolve o menu fixo. */
    menu: async () => {
      if (menuCache.value && Date.now() - menuCache.at < ttl) return menuCache.value;
      const value = await safe(fallbackMenu(), loadMenu);
      menuCache = { at: Date.now(), value };
      return value;
    },
    invalidate: () => { menuCache = { at: 0, value: null }; },
    /** Coleção visível pelo identificador, ou null. */
    collection: (slug) => safe(null, async () => {
      if (!SLUG.test(slug ?? '')) return null;
      const { rows: [c] } = await db.query('SELECT slug, name, description, mode FROM sports.collections WHERE slug = $1 AND visible', [slug]);
      return c ?? null;
    }),
    /** Produtos de coleções manuais visíveis, para selos ("Premium") nos cards e na página do produto. */
    memberships: (slugs) => safe({}, async () => {
      const list = [...new Set(slugs)].filter((s) => SLUG.test(s)).slice(0, 120);
      if (!list.length) return {};
      const { rows } = await db.query(`SELECT pc.slug, array_agg(pc.collection_slug ORDER BY c.position) AS collections
        FROM sports.public_collection_products pc JOIN sports.collections c ON c.slug = pc.collection_slug
        WHERE pc.slug = ANY($1::text[]) GROUP BY pc.slug`, [list]);
      return Object.fromEntries(rows.map((r) => [r.slug, r.collections]));
    }),
    /** Slugs de uma coleção manual, na ordem do painel (vitrine da home). */
    collectionSlugs: (slug, limit = 12) => safe([], async () => {
      const { rows } = await db.query('SELECT slug FROM sports.public_collection_products WHERE collection_slug = $1 ORDER BY position, slug LIMIT $2', [slug, limit]);
      return rows.map((r) => r.slug);
    }),
    /** Campanhas vigentes que valem para cada produto: { slug: [campanha] }. Brinde esgotado não aparece. */
    productCampaigns: (slugs) => safe({}, async () => {
      const list = [...new Set(slugs)].filter((s) => SLUG.test(s)).slice(0, 60);
      if (!list.length) return {};
      const { rows } = await withCombos(await db.query('SELECT * FROM sports.campaigns_for_products($1::text[])', [list]), 'campaign_id');
      const out = {};
      for (const r of rows) (out[r.slug] ??= []).push(r);
      return out;
    }),
    /** Campanhas vigentes para a vitrine "Promoções especiais" (a principal primeiro). */
    activeCampaigns: () => safe([], async () => {
      const { rows } = await withCombos(await db.query('SELECT * FROM sports.public_campaigns ORDER BY ends_at, id LIMIT 20'), 'id');
      return rows.sort((a, b) => Number(b.featured) - Number(a.featured)).slice(0, 6);
    }),
    /** Promoção principal em vigor (migração 043), com o primeiro produto participante; null sem ela. */
    featuredCampaign: () => safe(null, async () => {
      const { rows } = await withCombos(await db.query('SELECT pc.* FROM sports.public_campaigns pc JOIN sports.public_campaign_promo pp ON pp.id = pc.id AND pp.featured'), 'id');
      const c = rows[0];
      if (!c) return null;
      if (c.scope === 'products') {
        const { rows: [p] } = await db.query('SELECT slug FROM sports.products WHERE slug = ANY($1::text[]) AND published_at <= now() ORDER BY array_position($1::text[], slug) LIMIT 1', [c.product_slugs ?? []]).catch(() => ({ rows: [] }));
        c.first_product = p?.slug ?? null;
      }
      return c;
    }),
    /**
     * Benefícios do carrinho calculados pelo banco: { discount_cents, discount, gifts[], hints[] }.
     * lines: Map(sku → quantidade). Sem migração: nenhum benefício.
     */
    cartBenefits: (lines) => safe(noBenefits(), async () => {
      if (!lines?.size) return noBenefits();
      const payload = [...lines].map(([sku, quantity]) => ({ sku, quantity }));
      const { rows: [r] } = await db.query('SELECT sports.campaign_benefits($1::jsonb) AS r', [JSON.stringify(payload)]);
      return { ...noBenefits(), ...(r?.r ?? {}) };
    }),
  };
}
export const noBenefits = () => ({ discount_cents: 0, discount: null, gifts: [], hints: [] });

/**
 * Texto da regra da campanha (selo, página do produto, home e carrinho): o mesmo texto do painel
 * (admin-web/regra-promocao.mjs), escrito a partir dos campos da regra, nunca de um texto livre.
 */
export const campaignLabel = (c, brl) => textoRegra(promoShape(c), brl);
/** Fecha a frase com ponto, sem duplicar quando o texto do painel já termina em . ! ? ou … */
export const fecharFrase = (t) => { const s = String(t ?? '').trim(); return !s || /[.!?…]$/.test(s) ? s : s + '.'; };
/** Campanha da loja (public_campaigns / campaigns_for_products) no formato de admin-web/regra-promocao.mjs. */
export const promoShape = (c) => ({ benefit: c.benefit, value: c.value, scope: c.scope, scope_value: c.scope_value, min_quantity: c.min_quantity,
  min_subtotal_cents: c.min_subtotal_cents, gift: c.gift_label || c.gift_name || '', combo_label: c.combo_label || '' });
/** Selo curto para os cards. */
export const campaignBadge = (c) => (c.combo_label && c.benefit !== 'gift' ? 'Combo com desconto' : c.benefit === 'gift' ? 'Ganhe brinde' : c.benefit === 'percent' ? `−${c.value}% no carrinho` : 'Desconto no carrinho');
