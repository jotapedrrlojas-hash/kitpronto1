/**
 * Avaliações (Fase 5) no servidor da loja:
 *  - POST /api/painel/avaliacoes/ia      — IA no painel (corrigir ortografia, ler print, sugerir resposta, resumir). Token de sessão + perfil.
 *  - GET  /api/painel/avaliacoes/ia      — se a IA está configurada (sem expor a chave).
 *  - GET  /api/cron/pedidos-avaliacao    — Vercel Cron (Authorization: Bearer CRON_SECRET): envia pelo WhatsApp os pedidos de avaliação vencidos.
 *
 * A IA nunca grava nada: devolve sugestões e o painel salva pelas funções do banco (sc_avaliacao_extra), com a pessoa revisando.
 */
import rateLimit from 'express-rate-limit';
import { telefoneWhatsapp } from './whatsapp-cloud.mjs';
import { IaError } from './avaliacoes-ia.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PERFIS_IA = ['superadmin', 'store_admin', 'gerente', 'marketing', 'atendimento'];
const TIPOS_IMAGEM = ['image/jpeg', 'image/png', 'image/webp'];
const MENSAGENS = {
  chave_invalida: 'A chave da Anthropic (ANTHROPIC_API_KEY) foi recusada. Confira na Vercel.',
  limite: 'Muitos pedidos à IA agora. Aguarde um minuto.',
  recusado: 'A IA não respondeu a esse conteúdo.',
  longo_demais: 'O texto é longo demais para a IA.',
  mudou_demais: 'A IA mudou palavras demais; a correção foi descartada para não alterar o sentido. Corrija à mão se precisar.',
  pedido_invalido: 'A IA não aceitou o pedido (imagem ou texto inválido).',
};

/** Envia os pedidos de avaliação vencidos. Nunca lança. Modelo da Meta com 2 variáveis: {{1}} nome, {{2}} link. */
export async function enviarPedidosAvaliacao({ db, whatsapp, origem, limite = 25, log = console.error }) {
  const r = { enviados: 0, falhas: 0, sem_telefone: 0, desligado: false };
  try {
    const { rows: [ok] } = await db.query("SELECT to_regclass('sports.review_requests') IS NOT NULL AS ok");
    if (!ok?.ok) return { ...r, desligado: true };
    const { rows: [s] } = await db.query('SELECT ligado, modelo, idioma FROM sports.review_settings WHERE singleton');
    if (!s?.ligado || !s.modelo || !whatsapp || !origem) return { ...r, desligado: true };
    const { rows } = await db.query(`SELECT rr.order_id, rr.token, d.buyer_name, d.buyer_phone FROM sports.review_requests rr
      JOIN sports.orders o ON o.id = rr.order_id LEFT JOIN sports.order_private_details d ON d.order_id = o.id
      WHERE rr.estado = 'aguardando' AND rr.enviar_em <= now() AND o.status = 'delivered' ORDER BY rr.enviar_em LIMIT $1`, [limite]);
    for (const p of rows) {
      // Marca antes de enviar: duas execuções ao mesmo tempo não mandam duas mensagens.
      const { rows: meu } = await db.query("UPDATE sports.review_requests SET estado = 'enviado', enviado_em = now() WHERE order_id = $1 AND estado = 'aguardando' RETURNING 1", [p.order_id]);
      if (!meu.length) continue;
      const to = telefoneWhatsapp(p.buyer_phone);
      if (!to) {
        await db.query("UPDATE sports.review_requests SET estado = 'sem_telefone', enviado_em = null WHERE order_id = $1", [p.order_id]);
        r.sem_telefone++; continue;
      }
      const nome = String(p.buyer_name ?? '').trim().split(/\s+/)[0] || 'cliente';
      try {
        await whatsapp.sendTemplate({ to, name: s.modelo, language: s.idioma || 'pt_BR', params: [nome, `${origem}/avaliar/${p.token}`] });
        r.enviados++;
      } catch (error) {
        const motivo = /^[a-z0-9_]{1,40}$/.test(error?.code ?? '') ? error.code : 'erro_envio';
        await db.query("UPDATE sports.review_requests SET estado = 'falhou', motivo = $2, enviado_em = null WHERE order_id = $1", [p.order_id, motivo]);
        log('avaliacao.pedido', motivo);
        r.falhas++;
      }
    }
  } catch (error) {
    log('avaliacao.pedidos', /^[A-Z0-9_]{1,40}$/.test(error?.code ?? '') ? error.code : 'SEM_CODIGO');
  }
  return r;
}

export function createAvaliacoesPainel({ db, express, ia = null, iaMotivo = null, verifyToken, allowedOrigins = [], cronSecret = '', whatsapp = null, origem = null, log = console.error }) {
  const router = express.Router();
  const base = '/api/painel/avaliacoes/ia';
  const origins = new Set(allowedOrigins.filter(Boolean));
  const erro = (res, status, mensagem, extra = {}) => res.status(status).json({ erro: mensagem, ...extra });

  router.use(base, (req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', Vary: 'Origin' });
    const origin = req.get('origin');
    if (origin) {
      if (!origins.has(origin)) return erro(res, 403, 'Origem não autorizada. Configure ADMIN_PANEL_ORIGIN no servidor da loja.');
      res.set({ 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Max-Age': '600' });
    }
    if (req.method === 'OPTIONS') return res.status(204).end();
    next();
  });
  router.use(base, rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: 'draft-8', legacyHeaders: false,
    handler: (_, res) => erro(res, 429, 'Muitos pedidos à IA. Aguarde um minuto.') }));
  // Print chega já reduzido pelo painel (JPEG até ~1600 px); o limite fica abaixo do teto de corpo da Vercel (4,5 MB).
  router.use(base, express.json({ limit: '4mb' }));
  router.use(base, async (req, res, next) => {
    try {
      const token = /^Bearer ([\w.-]{1,3500})$/.exec(req.get('authorization') ?? '')?.[1];
      const subject = token ? await verifyToken(token) : null;
      if (!subject || !UUID.test(subject)) return erro(res, 401, 'Sessão expirada. Entre novamente no painel.');
      const { rows: [admin] } = await db.query('SELECT role::text AS role FROM sports.admins WHERE subject_id = $1 AND active', [subject]);
      if (!PERFIS_IA.includes(admin?.role)) return erro(res, 403, 'Seu perfil não pode usar a IA das avaliações.');
      req.admin = { id: subject, role: admin.role };
      next();
    } catch (e) { next(e); }
  });

  router.get(base, (req, res) => res.json({ configurada: Boolean(ia), motivo: ia ? null : (iaMotivo || 'Cadastre ANTHROPIC_API_KEY nas variáveis da Vercel e faça um novo deploy.') }));

  router.post(base, async (req, res, next) => {
    if (!ia) return erro(res, 409, iaMotivo || 'Cadastre ANTHROPIC_API_KEY nas variáveis da Vercel e faça um novo deploy.', { codigo: 'SEM_CHAVE' });
    const d = req.body ?? {};
    const id = /^\d{1,18}$/.test(String(d.id ?? '')) ? String(d.id) : null;
    const avaliacao = async () => {
      if (!id) return null;
      const { rows: [r] } = await db.query(`SELECT r.public_name, r.rating, r.title, r.comment, p.name AS produto FROM sports.product_reviews r
        JOIN sports.products p ON p.id = r.product_id WHERE r.id = $1`, [id]);
      return r ?? null;
    };
    try {
      let out;
      if (d.acao === 'corrigir') {
        // Texto do formulário (avaliação nova ou em edição) ou o que está salvo.
        const r = typeof d.comentario === 'string' ? { comment: d.comentario, title: typeof d.titulo === 'string' ? d.titulo : '' } : await avaliacao();
        if (!r || String(r.comment).trim().length < 10) return erro(res, 400, 'Texto curto demais para corrigir.');
        out = await ia.corrigir({ titulo: String(r.title ?? '').slice(0, 120), comentario: String(r.comment).slice(0, 2000) });
      } else if (d.acao === 'sugerir_resposta') {
        const r = await avaliacao();
        if (!r) return erro(res, 404, 'Avaliação não encontrada.');
        out = await ia.resposta({ nota: r.rating, comentario: r.comment, nome: String(r.public_name).split(/\s+/)[0], produto: r.produto });
      } else if (d.acao === 'resumir') {
        const slug = typeof d.produto === 'string' && /^[a-z0-9-]{1,100}$/.test(d.produto) ? d.produto : null;
        const { rows } = await db.query(`SELECT r.rating AS nota, r.comment AS comentario, p.name FROM sports.product_reviews r JOIN sports.products p ON p.id = r.product_id
          WHERE r.status = 'approved' AND ($1::text IS NULL OR p.slug = $1) ORDER BY r.reviewed_at DESC LIMIT 200`, [slug]);
        if (rows.length < 3) return erro(res, 400, 'São precisas pelo menos 3 avaliações aprovadas para resumir.');
        out = { ...(await ia.resumo({ produto: slug ? rows[0].name : '', avaliacoes: rows })), base: rows.length };
      } else if (d.acao === 'ler_print') {
        const tipo = TIPOS_IMAGEM.includes(d.tipo) ? d.tipo : null;
        const imagem = typeof d.imagem === 'string' && /^[A-Za-z0-9+/=]+$/.test(d.imagem) ? d.imagem : null;
        if (!tipo || !imagem || imagem.length > 4_000_000) return erro(res, 400, 'Envie um print JPG, PNG ou WebP de até 3 MB.');
        out = await ia.lerPrint({ imagem, tipo });
      } else return erro(res, 400, 'Ação inválida.');
      db.query('INSERT INTO sports.admin_audit (actor_id, action, entity_id) VALUES ($1, $2, $3)', [req.admin.id, 'avaliacao.ia.' + d.acao, id ?? '-']).catch(() => {});
      return res.json(out);
    } catch (e) {
      if (e instanceof IaError) {
        log('avaliacao.ia', e.code);
        return erro(res, e.status, MENSAGENS[e.code] || 'A IA não respondeu agora. Tente de novo em instantes.', { codigo: e.code });
      }
      next(e);
    }
  });

  router.get('/api/cron/pedidos-avaliacao', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!cronSecret || req.get('authorization') !== 'Bearer ' + cronSecret) return res.status(401).end();
    return res.json(await enviarPedidosAvaliacao({ db, whatsapp, origem, log }));
  });
  return router;
}
