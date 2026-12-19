/**
 * Notificações push do painel (migração 039): avisos em tempo real no celular dos admins e resumos 3x ao dia.
 *
 * Eventos (saem dos mesmos pontos que gravam o fato no banco; uma falha aqui NUNCA afeta a compra):
 *   venda      — pedido confirmado (applyVerifiedCharge → onPaid) e Pix avulso pago
 *   pagamento  — cliente finalizou e o checkout criou a cobrança (Pix gerado / cartão iniciado)
 *   revisao    — gateway diz pago, mas a confirmação automática foi barrada (precisa de alguém no painel)
 *   lead       — WhatsApp do pop-up 15% OFF ou cadastro "Receba ofertas" (só contato novo)
 *   avaliacao  — avaliação de produto enviada pela loja, aguardando moderação
 *   resumo     — resumos agendados (manhã, tarde e noite) com dados reais do banco
 *
 * Rotas do painel (token de sessão do Supabase + perfil ativo em sports.admins):
 *   GET  /api/painel/notificacoes/estado        → chave pública VAPID, tipos do perfil, aparelhos e histórico
 *   POST /api/painel/notificacoes/inscrever     { inscricao, tipos?, aparelho? } → ativa este aparelho
 *   POST /api/painel/notificacoes/preferencias  { endpoint, tipos }            → muda o que o aparelho recebe
 *   POST /api/painel/notificacoes/remover       { endpoint | id }              → desativa um aparelho
 *   POST /api/painel/notificacoes/teste         { endpoint?, resumo? }         → envia um teste (ou o resumo agora) só para quem pediu
 * Agendamento (Vercel Cron, Authorization: Bearer CRON_SECRET):
 *   GET  /api/cron/resumo-painel/:turno          (manha | tarde | noite)
 *
 * Privacidade: as mensagens não levam nome, telefone, e-mail nem CPF do cliente; só número do pedido, valores e produtos.
 */
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { createHash } from 'node:crypto';
import { parseSubscription } from './web-push.mjs';
import { aalDoToken } from './mfa-painel.mjs';
import { site } from './store-config.mjs';

const SP = 'America/Sao_Paulo';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VENDAS = ['superadmin', 'store_admin', 'gerente', 'atendimento', 'financeiro'];
const VITRINE = ['superadmin', 'store_admin', 'gerente', 'marketing', 'atendimento'];
const TODOS = ['superadmin', 'store_admin', 'gerente', 'atendimento', 'marketing', 'estoque', 'financeiro'];

/** Tipos de notificação e perfis que podem recebê-los (conferido de novo a cada envio). */
export const TIPOS = {
  venda: { titulo: 'Venda paga', descricao: 'Pedido confirmado pelo gateway (Pix, cartão) e Pix avulso pago.', perfis: VENDAS },
  pagamento: { titulo: 'Pagamento gerado', descricao: 'Cliente finalizou o pedido e gerou o Pix ou iniciou o cartão.', perfis: VENDAS },
  revisao: { titulo: 'Pagamento em revisão', descricao: 'O gateway diz que foi pago, mas a confirmação automática foi barrada.', perfis: VENDAS },
  lead: { titulo: 'Novo lead', descricao: 'WhatsApp do pop-up 15% OFF ou cadastro "Receba ofertas".', perfis: VITRINE },
  avaliacao: { titulo: 'Avaliação para moderar', descricao: 'Cliente enviou uma avaliação de produto pela loja.', perfis: VITRINE },
  trafego: { titulo: 'Alertas do tráfego pago', descricao: 'Campanha gastando sem vender, ROAS abaixo do mínimo ou custo por venda acima do máximo (limites em Tráfego pago).', perfis: ['superadmin', 'store_admin', 'gerente', 'marketing'] },
  resumo: { titulo: 'Resumos do dia', descricao: 'Às 9h, 15h e 21h: vendas, faturamento, pendentes, leads, destaques, meta e dica.', perfis: ['superadmin', 'store_admin', 'gerente', 'financeiro'] },
};
export const TURNOS = ['manha', 'tarde', 'noite'];
export const tiposDoPerfil = (role) => Object.keys(TIPOS).filter((t) => TIPOS[t].perfis.includes(role));

/**
 * Roda uma tarefa depois da resposta sem segurar o cliente. Na Vercel, avisa a função para esperar a tarefa
 * terminar (o mesmo que waitUntil de @vercel/functions faz por dentro); fora dela, a tarefa só segue em paralelo.
 */
export function emSegundoPlano(tarefa) {
  const p = Promise.resolve().then(tarefa).catch(() => {});
  try { globalThis[Symbol.for('@vercel/request-context')]?.get?.()?.waitUntil?.(p); } catch { /* fora da Vercel */ }
  return p;
}

export const brl = (c) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(c || 0) / 100).replace(/\s/g, ' ');
const ymd = (d) => d.toLocaleDateString('sv-SE', { timeZone: SP });
const corta = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;
const codigo = (e) => (/^[A-Za-z0-9_]{1,40}$/.test(e?.code ?? '') ? e.code : 'SEM_CODIGO');

const DICAS = [
  'Poste hoje um vídeo curto da chuteira mais vendida nos stories e no TikTok.',
  'Responda o WhatsApp em até 5 minutos: velocidade fecha venda.',
  'Peça uma foto a quem já recebeu e publique em "Clientes que receberam".',
  'Sugira uma bolsa ou garrafa junto da chuteira para subir o ticket médio.',
  'Confira se as numerações mais procuradas (39 a 42) estão ativas nos campeões de venda.',
  'Revise as fotos do produto mais visto: a primeira imagem decide o clique.',
  'Destaque frete e prazo no atendimento: é a dúvida que mais trava a compra.',
];

export function createNotificacoesPainel({ db, push = null, pushMotivo = null, verifyToken, allowedOrigins = [], cronSecret = '', log = console.error, now = () => new Date() }) {
  let pronto = null, prontoEm = 0;
  async function migracaoOk() {
    if (pronto || (pronto === false && Date.now() - prontoEm < 60_000)) return Boolean(pronto);
    prontoEm = Date.now();
    const { rows: [r] } = await db.query("SELECT to_regclass('sports.push_inscricoes') IS NOT NULL AND to_regclass('sports.push_envios') IS NOT NULL AS ok");
    pronto = r?.ok === true;
    return pronto;
  }
  const existe = async (tabela) => (await db.query('SELECT to_regclass($1) IS NOT NULL AS ok', [tabela])).rows[0]?.ok === true;

  /**
   * Registra (com trava pela chave) e envia para os aparelhos que querem o tipo, de admins ativos com perfil permitido.
   * Com `para` (admin) e/ou `endpoint`, envia só ali, sem conferir a preferência (teste/resumo pedido no painel).
   * Nunca lança erro.
   */
  async function notificar(msg, { para = null, endpoint = null, registrar = true } = {}) {
    try {
      if (!(await migracaoOk())) return { enviados: 0, falhas: 0, motivo: 'migracao' };
      let envioId = null;
      if (registrar) {
        const { rows } = await db.query(`INSERT INTO sports.push_envios (tipo, chave, titulo, corpo, url) VALUES ($1, $2, $3, $4, $5)
          ON CONFLICT (chave) DO NOTHING RETURNING id`, [msg.tipo, msg.chave ?? null, corta(msg.titulo, 200), String(msg.corpo).slice(0, 1500), msg.url ?? null]);
        if (!rows.length) return { enviados: 0, falhas: 0, duplicado: true };
        envioId = rows[0].id;
      }
      if (!push) return { enviados: 0, falhas: 0, motivo: 'sem_vapid' };
      const perfis = TIPOS[msg.tipo]?.perfis ?? TODOS;
      const { rows: subs } = await db.query(`SELECT i.id, i.endpoint, i.p256dh, i.auth FROM sports.push_inscricoes i
        JOIN sports.admins a ON a.subject_id = i.admin_id AND a.active
        WHERE a.role::text = ANY($1::text[]) AND ($2::uuid IS NOT NULL OR $3::text = ANY(i.tipos))
          AND ($2::uuid IS NULL OR i.admin_id = $2) AND ($4::text IS NULL OR i.endpoint = $4)`, [perfis, para, msg.tipo, endpoint]);
      const conteudo = { titulo: corta(msg.titulo, 120), corpo: String(msg.corpo).slice(0, 1000), url: msg.url ?? '#/', tag: msg.tag ?? msg.tipo, tipo: msg.tipo, em: now().getTime() };
      const opcoes = { ttl: msg.tipo === 'resumo' ? 6 * 3600 : 24 * 3600, urgency: ['venda', 'revisao'].includes(msg.tipo) ? 'high' : 'normal' };
      let enviados = 0, falhas = 0, removidas = 0;
      await Promise.all(subs.map(async (s) => {
        const r = await push.send(s, conteudo, opcoes).catch(() => ({ ok: false }));
        if (r.ok) {
          enviados++;
          await db.query('UPDATE sports.push_inscricoes SET falhas = 0, ultimo_envio_em = now() WHERE id = $1', [s.id]).catch(() => {});
        } else if (r.expirada) {
          removidas++;
          await db.query('DELETE FROM sports.push_inscricoes WHERE id = $1', [s.id]).catch(() => {});
        } else {
          falhas++;
          await db.query('UPDATE sports.push_inscricoes SET falhas = falhas + 1 WHERE id = $1', [s.id]).catch(() => {});
        }
      }));
      if (envioId) await db.query('UPDATE sports.push_envios SET enviados = $2, falhas = $3 WHERE id = $1', [envioId, enviados, falhas]).catch(() => {});
      return { enviados, falhas, removidas };
    } catch (error) {
      log('notificacoes.enviar', codigo(error));
      return { enviados: 0, falhas: 0, erro: true };
    }
  }

  // ------------------------------------------------------------------ eventos comerciais
  async function pedido(orderId) {
    const { rows: [o] } = await db.query(`SELECT o.order_number::text AS numero, o.total_cents,
        (SELECT CASE WHEN p.pix_code IS NOT NULL THEN 'Pix' WHEN p.provider = 'stripe' OR p.provider_charge_id LIKE 'mp-pendente:%' THEN 'cartão'
                     WHEN p.provider IN ('vizzionpay', 'omegapay', 'paradise') THEN 'Pix' ELSE NULL END
           FROM sports.payments p WHERE p.order_id = o.id ORDER BY p.created_at DESC LIMIT 1) AS metodo
      FROM sports.orders o WHERE o.id = $1`, [orderId]);
    if (!o) return null;
    const { rows: itens } = await db.query(`SELECT product_snapshot AS nome, size_snapshot AS tam, quantity AS qtd FROM sports.order_items
      WHERE order_id = $1 ORDER BY unit_price_cents DESC, product_snapshot LIMIT 20`, [orderId]);
    const qtd = itens.reduce((s, i) => s + i.qtd, 0);
    const principal = itens[0] ? `${corta(itens[0].nome, 60)}${itens[0].tam ? ` (${itens[0].tam})` : ''}${qtd > 1 ? ` +${plural(qtd - 1, 'item', 'itens')}` : ''}` : '';
    return { ...o, principal };
  }
  async function vendasHoje() {
    const { rows: [r] } = await db.query(`SELECT count(*)::int AS n, coalesce(sum(amount_cents), 0)::bigint AS total FROM sports.payments
      WHERE status = 'paid' AND paid_at >= ($1::date)::timestamp AT TIME ZONE '${SP}'`, [ymd(now())]);
    return { n: r.n, total: Number(r.total) };
  }

  const eventos = {
    async venda({ orderId }) {
      const o = await pedido(orderId);
      if (!o) return null;
      const h = await vendasHoje().catch(() => null);
      return notificar({ tipo: 'venda', chave: 'venda:' + orderId, url: '#/pedidos', tag: 'venda-' + o.numero,
        titulo: `💰 Venda paga · ${brl(o.total_cents)}`,
        corpo: [`Pedido #${o.numero}${o.metodo ? ' · ' + o.metodo : ''}`, o.principal, h ? `Hoje: ${plural(h.n, 'venda', 'vendas')} · ${brl(h.total)}` : ''].filter(Boolean).join('\n') });
    },
    async pagamento({ orderId, metodo }) {
      const o = await pedido(orderId);
      if (!o) return null;
      const cartao = metodo === 'cartao';
      return notificar({ tipo: 'pagamento', chave: `pagamento:${orderId}:${cartao ? 'cartao' : 'pix'}`, url: '#/pedidos', tag: 'pedido-' + o.numero,
        titulo: `${cartao ? '💳 Cartão iniciado' : '🧾 Pix gerado'} · ${brl(o.total_cents)}`,
        corpo: [`Pedido #${o.numero} aguardando pagamento`, o.principal].filter(Boolean).join('\n') });
    },
    async revisao({ orderId }) {
      const o = await pedido(orderId);
      if (!o) return null;
      return notificar({ tipo: 'revisao', chave: 'revisao:' + orderId, url: '#/pedidos', tag: 'pedido-' + o.numero,
        titulo: `⚠️ Pagamento em revisão · #${o.numero}`,
        corpo: `O gateway diz que o pedido #${o.numero} (${brl(o.total_cents)}) foi pago, mas a confirmação automática foi barrada. Abra o pedido e use "Conferir pagamento".` });
    },
    async lead({ id, novo = true, origem = 'site', campanha = null, pagina = null }) {
      if (!novo || id == null) return null;
      const n = await db.query(`SELECT count(*)::int AS n FROM sports.leads WHERE criado_em >= ($1::date)::timestamp AT TIME ZONE '${SP}'`, [ymd(now())])
        .then((r) => r.rows[0].n).catch(() => null);
      const popup = origem === 'popup';
      return notificar({ tipo: 'lead', chave: 'lead:' + id, url: popup ? '#/leads-whatsapp' : '#/leads', tag: 'lead',
        titulo: popup ? '📲 Novo lead no WhatsApp' : '✉️ Novo lead cadastrado',
        corpo: [popup ? 'Pop-up 15% OFF' : 'Cadastro "Receba ofertas"', campanha ? 'campanha ' + corta(campanha, 40) : '', pagina && pagina !== '/' ? corta(pagina, 60) : '']
          .filter(Boolean).join(' · ') + (n ? `\nLeads hoje: ${n}` : '') });
    },
    async avaliacao({ slug, nota, verificada = false }) {
      const { rows: [p] } = await db.query('SELECT name FROM sports.products WHERE slug = $1', [slug]);
      const estrelas = Number.isInteger(nota) && nota >= 1 && nota <= 5 ? '★'.repeat(nota) + '☆'.repeat(5 - nota) : '';
      return notificar({ tipo: 'avaliacao', url: '#/avaliacoes', tag: 'avaliacao',
        titulo: `⭐ Nova avaliação para moderar${estrelas ? ' · ' + estrelas : ''}`,
        corpo: `${corta(p?.name ?? slug, 80)}${verificada ? ' · compra verificada' : ''}` });
    },
    async pix_avulso({ id, cents }) {
      const h = await vendasHoje().catch(() => null);
      return notificar({ tipo: 'venda', chave: 'pixavulso:' + id, url: '#/gerar-pix', tag: 'pixavulso-' + id,
        titulo: `💰 Pix avulso pago · ${brl(cents)}`,
        corpo: ['Cobrança gerada no painel (Vendas → Gerar Pix).', h ? `Pedidos da loja hoje: ${plural(h.n, 'venda', 'vendas')} · ${brl(h.total)}` : ''].filter(Boolean).join('\n') });
    },
  };
  /** Dispara um evento sem esperar (nunca lança erro; devolve a promessa para os testes). */
  function evento(ev) {
    const fn = eventos[ev?.tipo];
    if (!fn) return Promise.resolve(null);
    return emSegundoPlano(async () => {
      try { return await fn(ev); } catch (error) { log('notificacoes.evento', ev.tipo, codigo(error)); return null; }
    });
  }

  // ------------------------------------------------------------------ resumos (manhã, tarde e noite)
  async function montarResumo(turno, agora = now()) {
    if (!TURNOS.includes(turno)) throw new Error('turno inválido');
    const hoje = ymd(agora);
    const dia = turno === 'manha' ? ymd(new Date(Date.parse(hoje + 'T12:00:00Z') - 86_400_000)) : hoje;
    const fim = turno === 'manha' ? null : agora.toISOString(); // manhã = dia anterior inteiro
    const [avulso, leads, funil] = await Promise.all(['sports.pix_avulso', 'sports.leads', 'sports.funnel_events'].map((t) => existe(t).catch(() => false)));
    const pagos = `SELECT amount_cents AS v, paid_at AS em, order_id FROM sports.payments WHERE status = 'paid'` +
      (avulso ? " UNION ALL SELECT amount_cents, paid_at, NULL FROM sports.pix_avulso WHERE status = 'paid'" : '');
    const j = `j AS (SELECT ($1::date)::timestamp AT TIME ZONE '${SP}' AS ini, coalesce($2::timestamptz, ($1::date + 1)::timestamp AT TIME ZONE '${SP}') AS fim)`;
    const janela = `WITH ${j}, pg AS (${pagos})`;
    const { rows: [v] } = await db.query(`${janela}
      SELECT (SELECT count(*) FROM pg, j WHERE pg.em >= j.ini AND pg.em < j.fim)::int AS vendas,
             (SELECT coalesce(sum(v), 0) FROM pg, j WHERE pg.em >= j.ini AND pg.em < j.fim)::bigint AS receita,
             (SELECT coalesce(sum(v), 0) FROM pg, j WHERE pg.em >= j.ini - interval '1 day' AND pg.em < j.fim - interval '1 day')::bigint AS receita_antes,
             (SELECT coalesce(sum(v), 0) FROM pg WHERE pg.em >= ($3::date - 7)::timestamp AT TIME ZONE '${SP}'
                AND pg.em < ($3::date)::timestamp AT TIME ZONE '${SP}')::bigint AS receita_7d`, [dia, fim, hoje]);
    const { rows: [p] } = await db.query(`SELECT count(*)::int AS n, coalesce(sum(o.total_cents), 0)::bigint AS total FROM sports.orders o
      WHERE o.status = 'awaiting_payment' AND o.created_at > $1::timestamptz - interval '24 hours'
        AND EXISTS (SELECT 1 FROM sports.payments x WHERE x.order_id = o.id AND x.status = 'pending')`, [agora.toISOString()]);
    const { rows: [prep] } = await db.query("SELECT count(*)::int AS n FROM sports.orders WHERE status IN ('confirmed', 'preparing')");
    const { rows: [top] } = await db.query(`${janela}
      SELECT i.product_snapshot AS nome, sum(i.quantity)::int AS qtd FROM sports.order_items i JOIN pg ON pg.order_id = i.order_id, j
      WHERE pg.em >= j.ini AND pg.em < j.fim GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 1`, [dia, fim]);
    const nLeads = leads ? (await db.query(`WITH ${j} SELECT count(*)::int AS n FROM sports.leads, j WHERE criado_em >= j.ini AND criado_em < j.fim`, [dia, fim])).rows[0].n : null;
    let visto = null, visitantes = null;
    if (funil) {
      ({ rows: [visto] } = await db.query(`SELECT coalesce(pr.name, e.product_slug) AS nome, count(*)::int AS n FROM sports.funnel_events e
        LEFT JOIN sports.products pr ON pr.slug = e.product_slug WHERE e.day = $1::date AND e.event = 'view_item' AND e.product_slug IS NOT NULL
        GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 1`, [dia]));
      visitantes = (await db.query("SELECT count(DISTINCT visitor)::int AS n FROM sports.funnel_events WHERE day = $1::date AND event = 'page_view'", [dia])).rows[0].n;
    }
    const d = { turno, dia, vendas: v.vendas, receita: Number(v.receita), antes: Number(v.receita_antes), media7: Math.round(Number(v.receita_7d) / 7),
      pendentes: p.n, pendentesValor: Number(p.total), aPreparar: prep.n, leads: nLeads, visitantes,
      maisVendido: top?.nome ?? null, maisVisto: visto?.nome ?? null };
    // Meta de hoje: média diária dos 7 dias anteriores a hoje + 10%, arredondada para cima em múltiplos de R$ 50.
    d.meta = d.media7 > 0 ? Math.ceil((d.media7 * 1.1) / 5000) * 5000 : null;

    const ticket = d.vendas ? Math.round(d.receita / d.vendas) : 0;
    const vendasTxt = `${plural(d.vendas, 'venda', 'vendas')} · ${brl(d.receita)}`;
    const titulo = turno === 'manha' ? (d.vendas ? `☀️ Bom dia! Ontem: ${vendasTxt}` : '☀️ Bom dia! Ontem não teve venda paga')
      : turno === 'tarde' ? `🌤️ Parcial da tarde: ${vendasTxt}` : `🌙 Fechamento do dia: ${vendasTxt}`;
    const diff = d.receita - d.antes;
    const linhas = [];
    const comp = diff > 0 ? `↗️ +${brl(diff)} vs ${turno === 'manha' ? 'anteontem' : 'ontem no mesmo horário'}`
      : diff < 0 ? `↘️ −${brl(-diff)} vs ${turno === 'manha' ? 'anteontem' : 'ontem no mesmo horário'}` : '';
    linhas.push([comp, ticket ? `ticket médio ${brl(ticket)}` : ''].filter(Boolean).join(' · '));
    linhas.push([d.pendentes ? `⏳ ${d.pendentes} aguardando pagamento (${brl(d.pendentesValor)})` : '', d.aPreparar ? `📦 ${d.aPreparar} a preparar` : ''].filter(Boolean).join(' · '));
    const conv = d.visitantes ? ` (${(Math.round((d.vendas / d.visitantes) * 1000) / 10).toLocaleString('pt-BR')}% conversão)` : '';
    linhas.push([d.leads != null ? `📲 ${plural(d.leads, 'lead', 'leads')}` : '', d.visitantes != null ? `👀 ${plural(d.visitantes, 'visitante', 'visitantes')}${conv}` : ''].filter(Boolean).join(' · '));
    linhas.push([d.maisVendido ? `🔥 Mais vendido: ${corta(d.maisVendido, 40)}` : '', d.maisVisto ? `👁️ Mais visto: ${corta(d.maisVisto, 40)}` : ''].filter(Boolean).join(' · '));
    if (turno === 'manha') linhas.push(d.meta ? `🎯 Meta de hoje: ${brl(d.meta)}` : '🎯 Meta de hoje: a primeira venda do dia!');
    else if (d.meta) {
      linhas.push(d.receita >= d.meta ? `🏆 Meta do dia batida (${brl(d.meta)})!`
        : turno === 'tarde' ? `🎯 Meta ${brl(d.meta)}: faltam ${brl(d.meta - d.receita)} (${Math.floor((d.receita / d.meta) * 100)}%)`
          : `🎯 Ficou ${brl(d.meta - d.receita)} da meta de ${brl(d.meta)}. Amanhã tem mais!`);
    }
    // Dica: primeiro o que os números pedem; sem nada urgente, uma dica do dia.
    const dica = d.pendentes && turno !== 'noite' ? `Chame no WhatsApp quem gerou pagamento e não concluiu: são ${brl(d.pendentesValor)} parados.`
      : d.leads && !d.vendas ? 'Mande uma oferta para os leads de hoje enquanto o interesse está quente.'
        : d.maisVisto && d.maisVendido !== d.maisVisto ? `"${corta(d.maisVisto, 40)}" é o mais visto, mas não o mais vendido: confira preço, fotos e numerações.`
          : d.aPreparar && turno !== 'noite' ? `Despache os ${d.aPreparar} pedidos a preparar: envio rápido vira avaliação 5 estrelas.`
            : DICAS[(Number(hoje.replaceAll('-', '')) + TURNOS.indexOf(turno)) % DICAS.length];
    linhas.push('💡 ' + dica);
    return { tipo: 'resumo', chave: `resumo:${hoje}:${turno}`, url: '#/resumo', tag: 'resumo', titulo, corpo: linhas.filter(Boolean).join('\n'), dados: d };
  }
  async function enviarResumo(turno) {
    if (!(await migracaoOk().catch(() => false))) return { enviados: 0, falhas: 0, motivo: 'migracao' };
    await db.query("DELETE FROM sports.push_envios WHERE criado_em < now() - interval '90 days'").catch(() => {});
    return notificar(await montarResumo(turno));
  }

  // ------------------------------------------------------------------ rotas
  const router = express.Router();
  const base = '/api/painel/notificacoes';
  const origins = new Set(allowedOrigins.filter(Boolean));
  const erro = (res, status, mensagem, extra = {}) => res.status(status).json({ erro: mensagem, ...extra });
  router.use(base, (req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex', Vary: 'Origin' });
    const origin = req.get('origin');
    if (origin) {
      if (!origins.has(origin)) return erro(res, 403, 'Origem não autorizada. Configure ADMIN_PANEL_ORIGIN no servidor da loja.');
      res.set({ 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': 'Authorization, Content-Type',
        'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Max-Age': '600' });
    }
    if (req.method === 'OPTIONS') return res.status(204).end();
    next();
  });
  router.use(base, rateLimit({ windowMs: 60_000, limit: 40, standardHeaders: 'draft-8', legacyHeaders: false,
    handler: (_, res) => erro(res, 429, 'Muitas requisições. Aguarde um minuto.') }));
  router.use(base, express.json({ limit: '4kb' }));
  router.use(base, async (req, res, next) => {
    try {
      const token = /^Bearer ([\w.-]{1,3500})$/.exec(req.get('authorization') ?? '')?.[1];
      const subject = token ? await verifyToken(token) : null;
      if (!subject || !UUID.test(subject)) return erro(res, 401, 'Sessão expirada. Entre novamente no painel.');
      const { rows: [admin] } = await db.query('SELECT role::text AS role FROM sports.admins WHERE subject_id = $1 AND active', [subject]);
      if (!admin) return erro(res, 403, 'Acesso administrativo necessário.');
      req.admin = { id: subject, role: admin.role, tipos: tiposDoPerfil(admin.role), aal: aalDoToken(token) };
      next();
    } catch (e) { next(e); }
  });
  const exigir = async (res) => {
    if (!(await migracaoOk())) { erro(res, 409, 'Rode db/migrations/039_notificacoes_push.sql no SQL Editor do Supabase.', { codigo: 'MIGRACAO' }); return false; }
    return true;
  };
  const escolher = (tipos, permitidos) => (Array.isArray(tipos) ? [...new Set(tipos.filter((t) => typeof t === 'string' && permitidos.includes(t)))] : null);
  const auditar = (req, acao, id) => db.query('INSERT INTO sports.admin_audit (actor_id, action, entity_id) VALUES ($1, $2, $3)', [req.admin.id, acao, id == null ? null : String(id)]).catch(() => {});
  const aparelho = (r) => ({ id: r.id, endpoint: r.endpoint, aparelho: r.aparelho, tipos: r.tipos, falhas: r.falhas, ultimoEnvio: r.ultimo_envio_em, criado: r.criado_em });

  // Entrada no painel (Fase 2, migração 049): registra o aparelho e avisa no celular quando é um aparelho novo.
  router.post(base + '/acesso', async (req, res, next) => {
    try {
      if (!(await existe('sports.admin_acessos'))) return res.json({ ok: false, motivo: 'migracao' });
      const aparelhoId = typeof req.body?.aparelho === 'string' && UUID.test(req.body.aparelho) ? req.body.aparelho.toLowerCase() : null;
      if (!aparelhoId) return erro(res, 400, 'Aparelho inválido.');
      const desc = descreverAparelho(req.get('user-agent'));
      const hash = createHash('sha256').update(req.admin.id + '|' + aparelhoId).digest('hex').slice(0, 40);
      const ip = ipParcial(req.ip);
      const { rows: [h] } = await db.query(`SELECT count(*)::int AS total, count(*) FILTER (WHERE aparelho_hash = $2)::int AS mesmo
        FROM sports.admin_acessos WHERE admin_id = $1`, [req.admin.id, hash]);
      const novo = h.total > 0 && h.mesmo === 0; // o primeiro acesso registrado não gera aviso
      const { rows: [r] } = await db.query(`INSERT INTO sports.admin_acessos (admin_id, aparelho, aparelho_hash, ip_parcial, novo, com_2fa)
        VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`, [req.admin.id, desc, hash, ip, novo, req.admin.aal === 'aal2']);
      await db.query("DELETE FROM sports.admin_acessos WHERE criado_em < now() - interval '180 days'").catch(() => {});
      if (novo) {
        const { rows: [e] } = await db.query('SELECT sports.email_admin($1) AS email', [req.admin.id]).catch(() => ({ rows: [{}] }));
        const msg = { tipo: 'acesso', url: '#/seguranca', tag: 'acesso',
          titulo: '🔐 Novo acesso ao painel', corpo: `${e?.email ?? 'Sua conta'} entrou de um aparelho novo: ${desc}${ip ? ' · IP ' + ip : ''}.\nNão foi você? Abra Segurança e saia de todos os aparelhos.` };
        const { rows: donos } = await db.query("SELECT subject_id FROM sports.admins WHERE active AND role::text = 'superadmin' AND subject_id <> $1", [req.admin.id]);
        await notificar({ ...msg, chave: 'acesso:' + r.id }, { para: req.admin.id });
        for (const d of donos) await notificar({ ...msg, chave: `acesso:${r.id}:${d.subject_id}` }, { para: d.subject_id });
      }
      res.json({ ok: true, novo });
    } catch (e) { next(e); }
  });

  router.get(base + '/estado', async (req, res, next) => {
    try {
      const migracao = await migracaoOk();
      const tipos = req.admin.tipos.map((id) => ({ id, titulo: TIPOS[id].titulo, descricao: TIPOS[id].descricao }));
      const out = { configurado: Boolean(push), motivo: push ? null : pushMotivo, migracao, chavePublica: push?.publicKey ?? null, perfil: req.admin.role, tipos, aparelhos: [], historico: [] };
      if (migracao) {
        out.aparelhos = (await db.query('SELECT * FROM sports.push_inscricoes WHERE admin_id = $1 ORDER BY criado_em DESC', [req.admin.id])).rows.map(aparelho);
        out.historico = (await db.query(`SELECT tipo, titulo, corpo, url, enviados, falhas, criado_em AS criado FROM sports.push_envios
          WHERE tipo = ANY($1::text[]) ORDER BY criado_em DESC LIMIT 30`, [req.admin.tipos])).rows;
      }
      res.json(out);
    } catch (e) { next(e); }
  });

  router.post(base + '/inscrever', async (req, res, next) => {
    try {
      if (!(await exigir(res))) return;
      if (!push) return erro(res, 409, 'Notificações desligadas no servidor: cadastre VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY e VAPID_SUBJECT na Vercel.', { codigo: 'SEM_CHAVE' });
      const s = parseSubscription(req.body?.inscricao);
      if (!s) return erro(res, 400, 'Inscrição de notificação inválida. Tente ativar de novo.');
      const tipos = escolher(req.body?.tipos, req.admin.tipos);
      const nome = typeof req.body?.aparelho === 'string' ? corta(req.body.aparelho.replace(/[\u0000-\u001f<>]/g, ''), 80) || null : null;
      // Consultas simples (sem colunas de sistema nem parâmetro reaproveitado): o Postgres do Supabase, pelo
      // pooler de transação, recusava a versão anterior com erro interno (XX000).
      const { rows: [antes] } = await db.query('SELECT admin_id, tipos FROM sports.push_inscricoes WHERE endpoint = $1', [s.endpoint]);
      const tiposFinais = tipos ?? (antes && antes.admin_id === req.admin.id ? antes.tipos.filter((t) => req.admin.tipos.includes(t)) : req.admin.tipos);
      const { rows: [r] } = await db.query(`INSERT INTO sports.push_inscricoes (admin_id, endpoint, p256dh, auth, aparelho, tipos)
        VALUES ($1, $2, $3, $4, $5, $6::text[])
        ON CONFLICT (endpoint) DO UPDATE SET admin_id = excluded.admin_id, p256dh = excluded.p256dh, auth = excluded.auth,
          aparelho = coalesce(excluded.aparelho, sports.push_inscricoes.aparelho), tipos = excluded.tipos, falhas = 0, atualizado_em = now()
        RETURNING *`, [req.admin.id, s.endpoint, s.p256dh, s.auth, nome, tiposFinais]);
      r.novo = !antes;
      // No máximo 10 aparelhos por admin: o mais antigo sai.
      await db.query(`DELETE FROM sports.push_inscricoes WHERE id IN (SELECT id FROM sports.push_inscricoes WHERE admin_id = $1
        ORDER BY atualizado_em DESC OFFSET 10)`, [req.admin.id]);
      if (r.novo) await auditar(req, 'notificacoes.ativar', r.id);
      res.status(r.novo ? 201 : 200).json(aparelho(r));
    } catch (e) { next(e); }
  });

  router.post(base + '/preferencias', async (req, res, next) => {
    try {
      if (!(await exigir(res))) return;
      const tipos = escolher(req.body?.tipos, req.admin.tipos);
      if (!tipos) return erro(res, 400, 'Escolha os tipos de notificação.');
      const { rows: [r] } = await db.query('UPDATE sports.push_inscricoes SET tipos = $3, atualizado_em = now() WHERE admin_id = $1 AND endpoint = $2 RETURNING *',
        [req.admin.id, String(req.body?.endpoint ?? ''), tipos]);
      if (!r) return erro(res, 404, 'Este aparelho não está ativado. Ative as notificações de novo.');
      res.json(aparelho(r));
    } catch (e) { next(e); }
  });

  router.post(base + '/remover', async (req, res, next) => {
    try {
      if (!(await exigir(res))) return;
      const id = UUID.test(String(req.body?.id ?? '')) ? req.body.id : null;
      const { rowCount } = await db.query('DELETE FROM sports.push_inscricoes WHERE admin_id = $1 AND (id = $2::uuid OR endpoint = $3)',
        [req.admin.id, id, id ? null : String(req.body?.endpoint ?? '')]);
      if (rowCount) await auditar(req, 'notificacoes.remover', id);
      res.json({ ok: true, removidos: rowCount });
    } catch (e) { next(e); }
  });

  router.post(base + '/teste', async (req, res, next) => {
    try {
      if (!(await exigir(res))) return;
      if (!push) return erro(res, 409, 'Notificações desligadas no servidor: cadastre as chaves VAPID na Vercel.', { codigo: 'SEM_CHAVE' });
      const endpoint = typeof req.body?.endpoint === 'string' && req.body.endpoint ? req.body.endpoint : null;
      const turno = req.body?.resumo;
      let msg;
      if (turno !== undefined) {
        if (!TURNOS.includes(turno)) return erro(res, 400, 'Turno inválido.');
        if (!req.admin.tipos.includes('resumo')) return erro(res, 403, 'Seu perfil não recebe os resumos de faturamento.');
        msg = { ...(await montarResumo(turno)), chave: null };
      } else {
        msg = { tipo: 'teste', url: '#/notificacoes', tag: 'teste', titulo: '✅ Notificações ativadas',
          corpo: `Este aparelho vai receber os avisos da ${site.name}. ${site.slogan}` };
      }
      const r = await notificar(msg, { para: req.admin.id, endpoint, registrar: false });
      if (!r.enviados) return erro(res, 502, r.removidas ? 'Este aparelho não aceita mais notificações. Ative de novo.' : 'Nenhum aparelho recebeu. Ative as notificações neste aparelho e tente de novo.', r);
      res.json({ ok: true, ...r });
    } catch (e) { next(e); }
  });

  router.get('/api/cron/resumo-painel/:turno', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!cronSecret || req.get('authorization') !== 'Bearer ' + cronSecret) return res.status(401).end();
    if (!TURNOS.includes(req.params.turno)) return res.status(404).end();
    try {
      const r = await enviarResumo(req.params.turno);
      return res.status(r.erro ? 502 : 200).json({ ok: !r.erro, ...r });
    } catch (error) {
      log('notificacoes.resumo', codigo(error));
      return res.status(502).json({ ok: false });
    }
  });

  router.use(base, (error, _req, res, _next) => {
    // Código do erro (ex.: SQLSTATE do Postgres) vai para o painel; a mensagem completa fica só no log da Vercel.
    const cod = codigo(error);
    log('notificacoes.rota', _req.path, cod, String(error?.message ?? '').slice(0, 300));
    if (!res.headersSent) erro(res, 500, `Não foi possível concluir agora (erro ${cod}). Tente de novo; se repetir, envie este código ao suporte.`, { codigo: cod });
  });

  return { router, notificar, evento, montarResumo, enviarResumo };
}

/** "Chrome no Android", "Safari no iPhone"…: só o necessário para a pessoa reconhecer o aparelho. */
export function descreverAparelho(ua = '') {
  const u = String(ua);
  const nav = /Edg\//.test(u) ? 'Edge' : /SamsungBrowser/.test(u) ? 'Samsung Internet' : /OPR\//.test(u) ? 'Opera' : /Firefox\//.test(u) ? 'Firefox'
    : /Chrome\//.test(u) ? 'Chrome' : /Safari\//.test(u) ? 'Safari' : 'Navegador';
  const so = /iPhone/.test(u) ? 'iPhone' : /iPad/.test(u) ? 'iPad' : /Android/.test(u) ? 'Android' : /Windows/.test(u) ? 'Windows'
    : /Mac OS X|Macintosh/.test(u) ? 'Mac' : /Linux/.test(u) ? 'Linux' : 'sistema desconhecido';
  return `${nav} no ${so}`;
}

/** IP sem os últimos blocos (identifica a região/operadora, não a pessoa). */
export function ipParcial(ip) {
  const v = String(ip ?? '').replace(/^::ffff:/, '');
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(v)) return v.split('.').slice(0, 2).join('.') + '.x.x';
  if (v.includes(':')) return v.split(':').slice(0, 3).join(':') + ':…';
  return null;
}
