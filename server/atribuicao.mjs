/**
 * Atribuição de campanha (migração 023): quem chega por um link com utm_source e utm_campaign (anúncio da Meta,
 * do TikTok etc.) leva a campanha num cookie próprio da loja por 30 dias (último clique). Quando o pedido é criado,
 * a campanha é gravada em sports.order_attribution e aparece em Painel → Campanhas (UTM).
 * O cookie guarda só os nomes da campanha (nada de identificador da pessoa).
 *
 * Fase 3 (migração 050): um segundo cookie (sc_clid) guarda o clique do mesmo link: hora, ID do anúncio (utm_id, que o
 * TikTok preenche com __CID__) e os IDs de clique que as plataformas acrescentam sozinhas (ttclid, fbclid, gclid).
 * Servem para ligar a venda ao anúncio certo e respeitar a janela de atribuição. Um clique novo substitui o anterior.
 */
export const UTM_COOKIE = 'sc_utm';
const KEYS = ['source', 'medium', 'campaign', 'content', 'term'];
const MAX_AGE = 60 * 60 * 24 * 30;

/** Limpa um valor de UTM: sem caracteres de controle, espaços normalizados, até 100 caracteres. */
const clean = (v) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 100) : '');

/** UTMs de uma query (?utm_source=...&utm_campaign=...). Sem origem ou campanha, não há atribuição. */
export function parseUtm(query = {}) {
  const u = Object.fromEntries(KEYS.map((k) => [k, clean(Array.isArray(query['utm_' + k]) ? query['utm_' + k][0] : query['utm_' + k])]));
  if (!u.source || !u.campaign) return null;
  // Origem, mídia e campanha em minúsculas: "Meta" e "meta" são a mesma campanha no painel.
  for (const k of ['source', 'medium', 'campaign']) u[k] = u[k].toLowerCase();
  return u;
}

export const encodeUtm = (u) => KEYS.map((k) => encodeURIComponent(u[k] ?? '')).join('|');
export function decodeUtm(value) {
  const parts = String(value ?? '').split('|');
  if (parts.length !== KEYS.length) return null;
  try { return parseUtm(Object.fromEntries(KEYS.map((k, i) => ['utm_' + k, decodeURIComponent(parts[i])]))); } catch { return null; }
}

function readCookie(req, name) {
  const part = req.headers.cookie?.split(';').map((s) => s.trim()).find((s) => s.startsWith(name + '='));
  if (!part) return '';
  try { return decodeURIComponent(part.slice(name.length + 1)); } catch { return ''; }
}

export const CLICK_COOKIE = 'sc_clid';
const CLICK_ID = /^[A-Za-z0-9._-]{1,255}$/;
const first = (v) => (Array.isArray(v) ? v[0] : v);

/** Clique de anúncio na query: { t, ad, tt, fb, g } (só os presentes) ou null. */
export function parseClick(query = {}, now = Date.now()) {
  const c = {};
  const ad = String(first(query.utm_id) ?? '');
  if (/^[0-9]{1,30}$/.test(ad)) c.ad = ad;
  for (const [k, campo] of [['tt', 'ttclid'], ['fb', 'fbclid'], ['g', 'gclid']]) {
    const v = String(first(query[campo]) ?? '');
    if (CLICK_ID.test(v)) c[k] = v;
  }
  return Object.keys(c).length || parseUtm(query) ? { t: now, ...c } : null;
}
export const encodeClick = (c) => new URLSearchParams(Object.entries(c).map(([k, v]) => [k, String(v)])).toString();
export function decodeClick(value) {
  try {
    const p = new URLSearchParams(String(value ?? ''));
    const t = Number(p.get('t'));
    if (!Number.isSafeInteger(t) || t <= 0) return null;
    const c = { t };
    if (/^[0-9]{1,30}$/.test(p.get('ad') ?? '')) c.ad = p.get('ad');
    for (const k of ['tt', 'fb', 'g']) if (CLICK_ID.test(p.get(k) ?? '')) c[k] = p.get(k);
    return c;
  } catch { return null; }
}

/** Middleware: guarda a campanha do link (último clique) em páginas abertas com GET. */
export function captureUtm(req, res, next) {
  if (req.method === 'GET') {
    const u = parseUtm(req.query);
    const c = parseClick(req.query);
    const secure = req.secure || req.get('x-forwarded-proto') === 'https' ? '; Secure' : '';
    if (u) res.append('Set-Cookie', `${UTM_COOKIE}=${encodeURIComponent(encodeUtm(u))}; Max-Age=${MAX_AGE}; Path=/; HttpOnly; SameSite=Lax${secure}`);
    if (c) res.append('Set-Cookie', `${CLICK_COOKIE}=${encodeURIComponent(encodeClick(c))}; Max-Age=${MAX_AGE}; Path=/; HttpOnly; SameSite=Lax${secure}`);
  }
  next();
}

/** Clique guardado neste navegador (ou null). */
export const clickFrom = (req) => decodeClick(readCookie(req, CLICK_COOKIE));

/** Campanha guardada neste navegador (ou null). */
export const utmFrom = (req) => decodeUtm(readCookie(req, UTM_COOKIE));

/** Grava a campanha do pedido. Sem a migração 023 ou sem campanha, não faz nada. Nunca impede o pedido. */
export function attributionRecorder(db, { log = console.error } = {}) {
  let ready = null; let cliques = false; let checkedAt = 0;
  return async function record(orderId, req) {
    const u = utmFrom(req);
    if (!u) return false;
    try {
      if ((!ready || !cliques) && Date.now() - checkedAt > 60_000) {
        checkedAt = Date.now();
        const { rows: [r] } = await db.query(`SELECT to_regclass('sports.order_attribution') IS NOT NULL AS ok,
          EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'sports' AND table_name = 'order_attribution' AND column_name = 'clicked_at') AS cliques`);
        ready = Boolean(r?.ok); cliques = Boolean(r?.cliques);
      }
      if (!ready) return false;
      const c = cliques ? clickFrom(req) : null;
      await db.query(c
        ? `INSERT INTO sports.order_attribution (order_id, utm_source, utm_medium, utm_campaign, utm_content, utm_term, ad_id, ttclid, fbclid, gclid, clicked_at)
           VALUES ($1, $2, nullif($3, ''), $4, nullif($5, ''), nullif($6, ''), $7, $8, $9, $10, to_timestamp($11::double precision / 1000)) ON CONFLICT (order_id) DO NOTHING`
        : `INSERT INTO sports.order_attribution (order_id, utm_source, utm_medium, utm_campaign, utm_content, utm_term)
           VALUES ($1, $2, nullif($3, ''), $4, nullif($5, ''), nullif($6, '')) ON CONFLICT (order_id) DO NOTHING`,
      [orderId, u.source, u.medium, u.campaign, u.content, u.term, ...(c ? [c.ad ?? null, c.tt ?? null, c.fb ?? null, c.g ?? null, c.t] : [])]);
      return true;
    } catch (error) {
      log('checkout.atribuicao.erro', /^[A-Z0-9_]{1,40}$/.test(error?.code ?? '') ? error.code : 'SEM_CODIGO');
      return false;
    }
  };
}
