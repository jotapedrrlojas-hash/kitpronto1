/**
 * Leads sem login (migração 031): formulário "Receba ofertas" da loja grava nome (opcional), e-mail e/ou WhatsApp,
 * com consentimento LGPD obrigatório. A campanha vem do cookie de atribuição (último clique em link com UTM).
 * Funciona sem JavaScript (POST normal + redirecionamento) e com JavaScript (fetch, resposta JSON).
 * Sem a migração 031 o endpoint responde que o cadastro está indisponível e não grava nada.
 */
import express from 'express';
import { limitar } from './limite-banco.mjs';
import { utmFrom } from './atribuicao.mjs';
import { WELCOME_COUPON, saveCoupon } from './cupom-salvo.mjs';
import { LEAD_CONSENT_TEXT } from './store-markup.mjs';

export const LEAD_ORIGENS = ['rodape', 'home', 'produto', 'catalogo', 'popup', 'site'];
const BOT = /bot|crawl|spider|slurp|preview|headless|lighthouse|pingdom|monitor|curl|wget|python|axios|node-fetch/i;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/;
const limpar = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, max) : '');
/** Só caminhos da própria loja ("/..."), nunca "//outro-site" ou URL absoluta. */
const paginaSegura = (v) => { const p = limpar(v, 300); return /^\/(?![/\\])[^\s]*$/.test(p) ? p : '/'; };

/** Valida o formulário. Retorna { lead } ou { erro } (mensagem para o cliente). */
export function parseLead(body = {}) {
  if (limpar(body.site, 200)) return { bot: true }; // campo invisível: só robôs preenchem
  const nome = limpar(body.nome, 80) || null;
  const emailBruto = limpar(body.email, 254).toLowerCase();
  const email = emailBruto ? (EMAIL.test(emailBruto) ? emailBruto : undefined) : null;
  let whatsapp = limpar(body.whatsapp, 30).replace(/\D/g, '');
  if (whatsapp) {
    if (whatsapp.length === 10 || whatsapp.length === 11) whatsapp = '55' + whatsapp; // DDD + número
    if (!/^55[1-9][0-9]9?[0-9]{8}$/.test(whatsapp)) whatsapp = undefined;
  } else whatsapp = null;
  if (email === undefined) return { erro: 'Confira o e-mail informado.' };
  if (whatsapp === undefined) return { erro: 'Confira o WhatsApp: DDD + número (ex.: 11 91234-5678).' };
  if (!email && !whatsapp) return { erro: 'Informe seu e-mail ou WhatsApp.' };
  const aceite = body.consentimento;
  if (!(aceite === true || aceite === 'on' || aceite === '1' || aceite === 'true')) return { erro: 'Para receber as ofertas, marque a autorização de contato.' };
  const origem = LEAD_ORIGENS.includes(body.origem) ? body.origem : 'site';
  const pag = paginaSegura(body.pagina);
  const pagina = body.pagina && pag !== '/' ? pag : (limpar(body.pagina, 300) === '/' ? '/' : null);
  return { lead: { nome, email, whatsapp, origem, pagina } };
}

/** Celular brasileiro → 55 + DDD + número (10 ou 11 dígitos digitados; aceita +55 na frente). undefined = inválido. */
export function normalizeWhatsapp(value) {
  let d = String(value ?? '').replace(/\D/g, '');
  if ((d.length === 12 || d.length === 13) && d.startsWith('55')) d = d.slice(2);
  if (d.length !== 10 && d.length !== 11) return undefined;
  d = '55' + d;
  return /^55[1-9][0-9]9?[0-9]{8}$/.test(d) ? d : undefined;
}
const utmValor = (v) => limpar(v, 100) || null;
/** Pop-up "15% OFF": só o WhatsApp + a primeira visita (UTM e ttclid guardados no navegador). */
export function parsePopupLead(body = {}) {
  if (limpar(body.site, 200)) return { bot: true };
  const whatsapp = normalizeWhatsapp(limpar(body.whatsapp, 30));
  if (!whatsapp) return { erro: 'Confira o WhatsApp: DDD + número (ex.: 11 91234-5678).' };
  const ttclid = limpar(body.ttclid, 200);
  const p = paginaSegura(body.pagina);
  return { lead: { whatsapp, pagina: p,
    utm: { source: utmValor(body.utm_source)?.toLowerCase() ?? null, medium: utmValor(body.utm_medium)?.toLowerCase() ?? null,
      campaign: utmValor(body.utm_campaign)?.toLowerCase() ?? null, content: utmValor(body.utm_content), term: utmValor(body.utm_term) },
    ttclid: /^[A-Za-z0-9._-]{1,200}$/.test(ttclid) ? ttclid : null } };
}

export function createLeads({ db, log = console.error, notify = null }) {
  // Aviso no painel (push) só para contato novo; nunca atrasa nem quebra o cadastro.
  const avisar = (ev) => { if (!notify) return; try { Promise.resolve(notify(ev)).catch(() => {}); } catch { /* opcional */ } };
  const router = express.Router();
  let ready = null; let checkedAt = 0;
  async function isReady() {
    if (ready || Date.now() - checkedAt < 60_000) return Boolean(ready);
    checkedAt = Date.now();
    const { rows: [r] } = await db.query("SELECT to_regprocedure('sports.registrar_lead(text,text,text,text,text,text,text,text)') IS NOT NULL AS ok").catch(() => ({ rows: [] }));
    ready = Boolean(r?.ok);
    return ready;
  }
  /** Grava um lead já validado (usado pela rota e pelos testes). */
  async function record(lead, utm = null) {
    if (!(await isReady())) return null;
    const { rows: [r] } = await db.query('SELECT sports.registrar_lead($1, $2, $3, $4, $5, $6, $7, $8) AS id',
      [lead.nome, lead.email, lead.whatsapp, lead.origem, lead.pagina, utm?.source || null, utm?.medium || null, utm?.campaign || null]);
    if (notify) {
      const novo = await db.query('SELECT cadastros = 1 AS novo FROM sports.leads WHERE id = $1', [r.id]).then((x) => x.rows[0]?.novo === true).catch(() => false);
      if (novo) avisar({ tipo: 'lead', id: r.id, novo: true, origem: lead.origem, campanha: utm?.campaign || null, pagina: lead.pagina });
    }
    return r.id;
  }

  /**
   * Prova do aceite de e-mail (migração 059): e-mail, quando, onde e o texto marcado. Só quando a pessoa envia o
   * formulário da loja com e-mail. Se falhar, o cadastro continua valendo e o contato fica sem aceite (não recebe e-mail).
   */
  async function recordEmailConsent(lead, id) {
    if (!lead.email) return false;
    try {
      await db.query('INSERT INTO sports.email_aceites (email, lead_id, origem, pagina, texto) VALUES ($1, $2, $3, $4, $5)', [lead.email, id, lead.origem, lead.pagina, LEAD_CONSENT_TEXT]);
      return true;
    } catch (error) {
      // 42P01: a migração 059 ainda não rodou.
      if (error?.code !== '42P01') log('leads.aceite', /^[A-Z0-9_]{1,40}$/.test(error?.code ?? '') ? error.code : 'SEM_CODIGO');
      return false;
    }
  }

  const limiter = limitar('leads', { windowMs: 10 * 60_000, limit: 8, standardHeaders: false, legacyHeaders: false,
    handler: (req, res) => responder(req, res, 429, 'Muitas tentativas. Tente de novo em alguns minutos.') });
  const querJson = (req) => (req.get('accept') || '').includes('application/json');
  function responder(req, res, status, mensagem, pagina) {
    if (querJson(req)) return res.status(status).json({ ok: status < 300, mensagem });
    const url = new URL(paginaSegura(pagina), 'http://loja.local');
    url.searchParams.set('lead', status < 300 ? 'ok' : 'erro');
    return res.redirect(303, `${url.pathname}${url.search}#receba-ofertas`);
  }

  router.post('/leads', limiter, express.urlencoded({ extended: false, limit: '4kb', parameterLimit: 12 }), express.json({ limit: '4kb' }), async (req, res) => {
    const ua = String(req.get('user-agent') ?? '');
    const site = req.get('sec-fetch-site');
    const origin = req.get('origin');
    let mesmoSite = !site || site === 'same-origin';
    if (origin) { try { mesmoSite = mesmoSite && new URL(origin).host === req.get('host'); } catch { mesmoSite = false; } }
    if (!mesmoSite) return res.status(403).type('text').send('Envie o formulário pela loja.');
    const corpo = { ...(req.body ?? {}) };
    // Sem JavaScript o campo 'pagina' vem vazio: usa a página de onde o formulário foi enviado (mesmo site).
    if (!corpo.pagina) { try { const ref = new URL(req.get('referer') || ''); if (ref.host === req.get('host')) corpo.pagina = ref.pathname + ref.search; } catch { /* sem referer */ } }
    const v = parseLead(corpo);
    const pagina = v.lead?.pagina || null;
    if (v.bot || !ua || BOT.test(ua)) return responder(req, res, 200, 'Cadastro recebido. Obrigado!', pagina);
    if (v.erro) return responder(req, res, 400, v.erro, paginaSegura(corpo.pagina));
    try {
      const id = await record(v.lead, utmFrom(req));
      if (id == null) return responder(req, res, 503, 'Cadastro indisponível no momento. Tente mais tarde.', pagina);
      await recordEmailConsent(v.lead, id);
      return responder(req, res, 201, 'Pronto! Você vai receber lançamentos e ofertas em primeira mão.', pagina);
    } catch (error) {
      log('leads.gravar', /^[A-Z0-9_]{1,40}$/.test(error?.code ?? '') ? error.code : 'SEM_CODIGO');
      return responder(req, res, 500, 'Não foi possível cadastrar agora. Tente de novo.', pagina);
    }
  });
  // Pop-up "Ganhe 15% OFF": grava o WhatsApp (migração 032) e guarda o cupom de boas-vindas neste navegador.
  let popupOn = null; let popupAt = 0;
  async function popupReady() {
    if (popupOn || Date.now() - popupAt < 60_000) return Boolean(popupOn);
    popupAt = Date.now();
    const { rows: [r] } = await db.query("SELECT to_regprocedure('sports.registrar_lead_whatsapp(text,text,text,text,text,text,text,text,text)') IS NOT NULL AS ok").catch(() => ({ rows: [] }));
    popupOn = Boolean(r?.ok);
    return popupOn;
  }
  /** Cupom ativo e dentro da validade (o mínimo é conferido no carrinho). null = não existe ou não vale. */
  async function welcomeCoupon() {
    const { rows: [c] } = await db.query(`SELECT code, kind, value, min_subtotal_cents FROM sports.coupons WHERE code = $1 AND active
      AND (starts_at IS NULL OR starts_at <= now()) AND (ends_at IS NULL OR ends_at > now())`, [WELCOME_COUPON]).catch(() => ({ rows: [] }));
    return c ?? null;
  }
  async function recordPopup(lead, ua) {
    const u = lead.utm;
    const { rows: [r] } = await db.query('SELECT * FROM sports.registrar_lead_whatsapp($1, $2, $3, $4, $5, $6, $7, $8, $9)',
      [lead.whatsapp, lead.pagina, u.source, u.medium, u.campaign, u.content, u.term, lead.ttclid, ua ? ua.slice(0, 300) : null]);
    return r;
  }
  router.post('/leads/whatsapp', limiter, express.urlencoded({ extended: false, limit: '4kb', parameterLimit: 16 }), express.json({ limit: '4kb' }), async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const ua = String(req.get('user-agent') ?? '');
    const site = req.get('sec-fetch-site');
    const origin = req.get('origin');
    let mesmoSite = !site || site === 'same-origin';
    if (origin) { try { mesmoSite = mesmoSite && new URL(origin).host === req.get('host'); } catch { mesmoSite = false; } }
    if (!mesmoSite) return res.status(403).json({ ok: false, mensagem: 'Envie pelo site da loja.' });
    const corpo = { ...(req.body ?? {}) };
    const v = parsePopupLead(corpo);
    if (v.erro) return res.status(400).json({ ok: false, mensagem: v.erro });
    const cupom = await welcomeCoupon();
    const resposta = () => ({ ok: true, cupom: cupom?.code ?? null,
      percentual: cupom?.kind === 'percent' ? cupom.value : null, minimo_centavos: cupom?.min_subtotal_cents ?? 0 });
    // Robô: responde como sucesso e não grava nada.
    if (v.bot || !ua || BOT.test(ua)) return res.status(200).json({ ok: true, cupom: null });
    try {
      if (!(await popupReady())) return res.status(503).json({ ok: false, mensagem: 'Cadastro indisponível no momento. Tente mais tarde.' });
      // Sem UTM da primeira visita, usa a campanha do último clique (cookie da loja).
      if (!v.lead.utm.source) { const c = utmFrom(req); if (c) v.lead.utm = { source: c.source, medium: c.medium || null, campaign: c.campaign, content: c.content || null, term: c.term || null }; }
      const gravado = await recordPopup(v.lead, ua);
      if (gravado?.novo) avisar({ tipo: 'lead', id: gravado.id, novo: true, origem: 'popup', campanha: v.lead.utm.campaign, pagina: v.lead.pagina });
      if (cupom) saveCoupon(req, res, cupom.code);
      return res.status(201).json(resposta());
    } catch (error) {
      log('leads.popup', /^[A-Z0-9_]{1,40}$/.test(error?.code ?? '') ? error.code : 'SEM_CODIGO');
      return res.status(500).json({ ok: false, mensagem: 'Não foi possível cadastrar agora. Tente de novo.' });
    }
  });
  return { router, record, isReady };
}
