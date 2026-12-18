/**
 * Pix avulso pelo Mercado Pago, gerado no painel (Vendas → Gerar Pix) com o valor escolhido.
 *
 * O access token do Mercado Pago existe só neste servidor. O painel chama estas rotas com o token da própria sessão
 * (Authorization: Bearer <token do Supabase Auth>); o servidor confere o token e o perfil ativo em sports.admins.
 *
 *   GET  /api/painel/pix-avulso/estado              → Mercado Pago configurado? migração 038 aplicada?
 *   GET  /api/painel/pix-avulso/cobrancas           → últimas 50 cobranças
 *   POST /api/painel/pix-avulso/cobrancas           { valor, descricao, nome?, email, cpf?, validade } → cria o Pix
 *   GET  /api/painel/pix-avulso/cobrancas/:id       → cobrança com QR Code e copia e cola
 *   POST /api/painel/pix-avulso/cobrancas/:id/atualizar → relê a order no Mercado Pago e grava a situação
 *   POST /api/painel/pix-avulso/recebidos           { valor, data, chave, descricao, nome?, confirmarDuplicado? } → registra Pix pago direto numa chave da loja
 *   POST /api/painel/pix-avulso/recebidos/:id/cancelar → tira do faturamento um registro manual errado (não apaga)
 *   GET  /api/painel/pix-avulso/resumo?inicio&fim&agrupamento → Pix avulsos pagos no período (Dashboard)
 *
 * A situação "paga" só é gravada depois de reler a order na API do Mercado Pago (aqui ou pelo webhook "Order",
 * em applyCharge), conferindo conta, valor, moeda e referência. A exceção é o Pix recebido por fora (provider 'manual',
 * migração 061): quem registra é a equipe, depois de ver o dinheiro na conta, e a tela mostra isso.
 */
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import QRCode from 'qrcode';

/** Perfis que podem gerar cobranças Pix avulsas. */
export const PERFIS_PIX_AVULSO = ['superadmin', 'store_admin', 'gerente', 'atendimento'];
/** Perfis que veem o total recebido no Dashboard (os mesmos do relatório de receita, sc_relatorio) e quem gera o Pix. */
export const PERFIS_RESUMO_PIX = ['superadmin', 'store_admin', 'gerente', 'financeiro', 'atendimento'];
/** Perfis que podem cancelar um Pix registrado à mão (tira valor do faturamento). */
export const PERFIS_CANCELAR_RECEBIDO = ['superadmin', 'store_admin', 'gerente'];
/** Tipos de chave Pix em que a loja recebe por fora do painel. Só o tipo é guardado, nunca a chave. */
export const CHAVES_PIX = ['email', 'cpf', 'cnpj', 'celular', 'aleatoria', 'outra'];
export const PREFIXO_AVULSO = 'avulso-';
const VALIDADES = { '30m': 30, '1h': 60, '24h': 1440, '3d': 3 * 1440, '7d': 7 * 1440 };
const MIN_CENTS = 100, MAX_CENTS = 5_000_000;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SITUACAO = { paid: 'paid', pending: 'pending', expired: 'expired', cancelled: 'cancelled', refunded: 'refunded', refused: 'failed' };

/** "149,90", "1.234,56", "149.9" ou 14990 (centavos, número inteiro) → centavos. null se inválido. */
export function parseValor(v) {
  if (Number.isSafeInteger(v)) return v;
  const s = String(v ?? '').trim().replace(/^R\$\s*/i, '');
  if (!/^\d{1,3}(\.\d{3})*(,\d{1,2})?$|^\d+([.,]\d{1,2})?$/.test(s)) return null;
  const norm = s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : s;
  const cents = Math.round(Number(norm) * 100);
  return Number.isSafeInteger(cents) ? cents : null;
}

const cpfValido = (d) => {
  if (!/^\d{11}$/.test(d) || /^(\d)\1{10}$/.test(d)) return false;
  const dv = (n) => { let s = 0; for (let i = 0; i < n; i++) s += Number(d[i]) * (n + 1 - i); const r = (s * 10) % 11; return r === 10 ? 0 : r; };
  return dv(9) === Number(d[9]) && dv(10) === Number(d[10]);
};

/** Valida o formulário do painel. Devolve { dados } ou { erros: [...] }. */
export function validarCobranca(body) {
  const b = body && typeof body === 'object' ? body : {};
  const erros = [];
  const cents = parseValor(b.valor);
  if (cents == null) erros.push('Informe o valor em reais, por exemplo 149,90.');
  else if (cents < MIN_CENTS || cents > MAX_CENTS) erros.push('O valor precisa estar entre R$ 1,00 e R$ 50.000,00.');
  const descricao = String(b.descricao ?? '').trim().replace(/\s+/g, ' ');
  if (descricao.length < 3 || descricao.length > 150) erros.push('Descreva a cobrança (3 a 150 caracteres).');
  const nome = String(b.nome ?? '').trim().replace(/\s+/g, ' ').slice(0, 120);
  const email = String(b.email ?? '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 160) erros.push('Informe um e-mail válido do cliente (o Mercado Pago exige).');
  const cpf = String(b.cpf ?? '').replace(/\D/g, '');
  if (cpf && !(cpfValido(cpf) || cpf.length === 14)) erros.push('CPF/CNPJ inválido. Deixe em branco se não tiver.');
  const minutos = VALIDADES[b.validade ?? '24h'];
  if (!minutos) erros.push('Escolha a validade do Pix.');
  return erros.length ? { erros } : { dados: { cents, descricao, nome, email, cpf, minutos } };
}

const DATA = /^\d{4}-\d{2}-\d{2}$/;
const diaBrasilia = (d = new Date()) => d.toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });

/** Valida o registro de um Pix recebido por fora. Devolve { dados } ou { erros: [...] }. Hoje vale a hora atual; outro dia, meio-dia de Brasília. */
export function validarRecebido(body, agora = new Date()) {
  const b = body && typeof body === 'object' ? body : {};
  const erros = [];
  const cents = parseValor(b.valor);
  if (cents == null) erros.push('Informe o valor em reais, por exemplo 149,90.');
  else if (cents < MIN_CENTS || cents > MAX_CENTS) erros.push('O valor precisa estar entre R$ 1,00 e R$ 50.000,00.');
  const data = String(b.data ?? ''), hoje = diaBrasilia(agora);
  const meioDia = new Date(data + 'T12:00:00-03:00');
  let pago = null;
  if (!DATA.test(data) || Number.isNaN(meioDia.getTime()) || diaBrasilia(meioDia) !== data) erros.push('Informe o dia em que o Pix caiu na conta.');
  else if (data > hoje) erros.push('O dia do recebimento não pode ser no futuro.');
  else if (agora - meioDia > 366 * 86_400_000) erros.push('Só dá para registrar Pix recebido no último ano.');
  else pago = (data === hoje ? agora : meioDia).toISOString();
  if (!CHAVES_PIX.includes(b.chave)) erros.push('Escolha em qual tipo de chave o Pix caiu.');
  const descricao = String(b.descricao ?? '').trim().replace(/\s+/g, ' ');
  if (descricao.length < 3 || descricao.length > 150) erros.push('Descreva o que foi vendido (3 a 150 caracteres).');
  const nome = String(b.nome ?? '').trim().replace(/\s+/g, ' ').slice(0, 120);
  return erros.length ? { erros } : { dados: { cents, pago, chave: b.chave, descricao, nome } };
}
/** Período do Dashboard (?inicio=AAAA-MM-DD&fim=AAAA-MM-DD&agrupamento=day|week|month). null se inválido. */
export function parsePeriodo(q = {}) {
  const inicio = String(q.inicio ?? ''), fim = String(q.fim ?? ''), agrupamento = String(q.agrupamento ?? 'day');
  if (!DATA.test(inicio) || !DATA.test(fim) || !['day', 'week', 'month'].includes(agrupamento)) return null;
  const a = Date.parse(inicio + 'T12:00:00Z'), b = Date.parse(fim + 'T12:00:00Z');
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a || (b - a) / 86_400_000 > 366) return null;
  return { inicio, fim, agrupamento, dias: Math.round((b - a) / 86_400_000) + 1 };
}

const linha = (r) => ({
  id: r.id, valor: r.amount_cents, descricao: r.description, nome: r.payer_name, email: r.payer_email, situacao: r.status,
  mercadopago: r.provider_order_id, expira: r.expires_at, pago: r.paid_at, criado: r.created_at,
  manual: r.provider === 'manual', chave: r.received_key ?? null,
});

/** Grava a situação lida na API do Mercado Pago (webhook ou botão). Confere referência, valor e moeda. */
export async function aplicarPixAvulso(db, charge, { log = () => {} } = {}) {
  const id = String(charge?.orderId ?? '').slice(PREFIXO_AVULSO.length);
  if (!String(charge?.orderId ?? '').startsWith(PREFIXO_AVULSO) || !uuid.test(id)) return { ok: false, motivo: 'referencia' };
  const { rows: [r] } = await db.query('SELECT id, amount_cents, provider_order_id, status FROM sports.pix_avulso WHERE id = $1', [id]);
  if (!r) return { ok: false, motivo: 'nao_encontrada' };
  if (charge.method !== 'pix' || charge.currency !== 'BRL' || charge.amountCents !== r.amount_cents || (r.provider_order_id && r.provider_order_id !== charge.chargeId)) {
    log('pix_avulso.divergente', id);
    return { ok: false, motivo: 'divergente' };
  }
  const nova = SITUACAO[charge.status];
  // Pago nunca volta a pendente; só reembolso muda um pagamento confirmado.
  if (!nova || (r.status === 'paid' && nova !== 'refunded')) return { ok: true, situacao: r.status };
  await db.query(`UPDATE sports.pix_avulso SET status = $2, provider_order_id = coalesce(provider_order_id, $3),
    paid_at = CASE WHEN $2 = 'paid' THEN coalesce(paid_at, $4::timestamptz) ELSE paid_at END, updated_at = now() WHERE id = $1`,
  [id, nova, charge.chargeId, charge.paidAt ?? new Date().toISOString()]);
  return { ok: true, situacao: nova };
}

export function createPixAvulsoPainel({ db, client, verifyToken, allowedOrigins = [], log = () => {} }) {
  const router = express.Router();
  const origins = new Set(allowedOrigins.filter(Boolean));
  const base = '/api/painel/pix-avulso';
  const erro = (res, status, mensagem, extra = {}) => res.status(status).json({ erro: mensagem, ...extra });
  const pronto = Boolean(client?.createPix);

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
  router.use(base, rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: 'draft-8', legacyHeaders: false,
    handler: (_, res) => erro(res, 429, 'Muitas requisições. Aguarde um minuto.') }));
  router.use(base, express.json({ limit: '4kb' }));
  router.use(base, async (req, res, next) => {
    try {
      const token = /^Bearer ([\w.-]{1,3500})$/.exec(req.get('authorization') ?? '')?.[1];
      const subject = token ? await verifyToken(token) : null;
      if (!subject || !uuid.test(subject)) return erro(res, 401, 'Sessão expirada. Entre novamente no painel.');
      const { rows: [admin] } = await db.query('SELECT role::text AS role FROM sports.admins WHERE subject_id = $1 AND active', [subject]);
      const perfis = req.method === 'GET' && req.path === '/resumo' ? PERFIS_RESUMO_PIX : PERFIS_PIX_AVULSO;
      if (!admin || !perfis.includes(admin.role)) return erro(res, 403, 'Seu perfil não pode gerar cobranças Pix.');
      req.admin = { id: subject, role: admin.role };
      next();
    } catch (e) { next(e); }
  });

  const migracaoOk = async () => (await db.query("SELECT to_regclass('sports.pix_avulso') IS NOT NULL AS ok")).rows[0]?.ok === true;
  const manualOk = async () => (await db.query(`SELECT EXISTS (SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'sports' AND table_name = 'pix_avulso' AND column_name = 'received_key') AS ok`)).rows[0]?.ok === true;
  // Só gerar cobrança precisa do Mercado Pago; ver a lista e registrar Pix recebido por fora, não.
  const bloqueio = async (res, { gateway = false } = {}) => {
    if (gateway && !pronto) return erro(res, 409, 'O Mercado Pago não está configurado no servidor (MERCADOPAGO_PUBLIC_KEY e MERCADOPAGO_ACCESS_TOKEN).', { codigo: 'SEM_CHAVE' });
    if (!(await migracaoOk())) return erro(res, 409, 'Rode db/migrations/038_pix_avulso.sql no SQL Editor do Supabase.', { codigo: 'MIGRACAO' });
    return null;
  };
  const auditar = (req, acao, id) => db.query('INSERT INTO sports.admin_audit (actor_id, action, entity_id) VALUES ($1, $2, $3)', [req.admin.id, acao, String(id)]).catch(() => {});
  const comQr = async (r) => ({ ...linha(r), copiaECola: r.pix_code,
    qr: r.pix_code ? await QRCode.toDataURL(r.pix_code, { margin: 1, width: 280, errorCorrectionLevel: 'M' }) : null });

  router.get(base + '/estado', async (req, res, next) => {
    try { res.json({ configurado: pronto, migracao: await migracaoOk(), manual: await manualOk() }); } catch (e) { next(e); }
  });

  // Dashboard: Pix avulsos pagos (data do pagamento, horário de Brasília), como a receita dos pedidos em sc_relatorio.
  // Reembolsados não contam. Sem a migração 038, responde zero.
  router.get(base + '/resumo', async (req, res, next) => {
    try {
      const p = parsePeriodo(req.query);
      if (!p) return erro(res, 400, 'Período ou agrupamento inválido.');
      const vazio = { disponivel: false, recebido: 0, quantidade: 0, anterior: 0, serie: [], ultimos: [] };
      if (!(await migracaoOk())) return res.json(vazio);
      const tz = "'America/Sao_Paulo'";
      const janela = `paid_at >= ($1::date::timestamp AT TIME ZONE ${tz}) AND paid_at < (($2::date + 1)::timestamp AT TIME ZONE ${tz})`;
      const [tot, ant, serie, ultimos] = await Promise.all([
        db.query(`SELECT coalesce(sum(amount_cents), 0)::bigint AS recebido, count(*)::int AS quantidade FROM sports.pix_avulso WHERE status = 'paid' AND ${janela}`, [p.inicio, p.fim]),
        db.query(`SELECT coalesce(sum(amount_cents), 0)::bigint AS recebido FROM sports.pix_avulso WHERE status = 'paid' AND ${janela}`,
          [new Date(Date.parse(p.inicio + 'T12:00:00Z') - p.dias * 86_400_000).toISOString().slice(0, 10), new Date(Date.parse(p.inicio + 'T12:00:00Z') - 86_400_000).toISOString().slice(0, 10)]),
        db.query(`SELECT to_char(date_trunc($3, paid_at AT TIME ZONE ${tz}), 'YYYY-MM-DD') AS periodo, sum(amount_cents)::bigint AS recebido, count(*)::int AS pagamentos
          FROM sports.pix_avulso WHERE status = 'paid' AND ${janela} GROUP BY 1 ORDER BY 1`, [p.inicio, p.fim, p.agrupamento]),
        db.query("SELECT id, provider, description, payer_name, amount_cents, paid_at FROM sports.pix_avulso WHERE status = 'paid' ORDER BY paid_at DESC NULLS LAST LIMIT 8"),
      ]);
      res.json({ disponivel: true, recebido: Number(tot.rows[0].recebido), quantidade: tot.rows[0].quantidade, anterior: Number(ant.rows[0].recebido),
        serie: serie.rows.map((r) => ({ periodo: r.periodo, recebido: Number(r.recebido), pagamentos: r.pagamentos })),
        ultimos: ultimos.rows.map((r) => ({ id: r.id, descricao: r.description, nome: r.payer_name, centavos: r.amount_cents, pago: r.paid_at, provedor: r.provider })) });
    } catch (e) { next(e); }
  });

  router.get(base + '/cobrancas', async (req, res, next) => {
    try {
      if (await bloqueio(res)) return;
      // Registro manual usa a data do recebimento; os últimos digitados entram sempre, mesmo com data antiga.
      const { rows } = await db.query(`SELECT * FROM sports.pix_avulso WHERE id IN (SELECT id FROM sports.pix_avulso ORDER BY created_at DESC LIMIT 50)
        OR id IN (SELECT id FROM sports.pix_avulso WHERE provider = 'manual' ORDER BY updated_at DESC LIMIT 50) ORDER BY created_at DESC`);
      res.json(rows.map(linha));
    } catch (e) { next(e); }
  });

  // Pix recebido por fora: o cliente pagou direto numa chave da loja. Entra como pago na data informada.
  router.post(base + '/recebidos', async (req, res, next) => {
    try {
      if (await bloqueio(res)) return;
      if (!(await manualOk())) return erro(res, 409, 'Rode db/migrations/061_pix_recebido_manual.sql no SQL Editor do Supabase.', { codigo: 'MIGRACAO' });
      const { dados: d, erros } = validarRecebido(req.body);
      if (erros) return erro(res, 400, erros.join(' '), { erros });
      // Mesmo valor pago até 2 dias antes ou depois: pode já estar contado (pedido da loja, venda manual ou outro Pix).
      if (req.body.confirmarDuplicado !== true) {
        const { rows } = await db.query(`SELECT * FROM (
            SELECT 'pedido' AS tipo, o.order_number::text AS ref, p.paid_at FROM sports.payments p JOIN sports.orders o ON o.id = p.order_id
              WHERE p.status = 'paid' AND p.amount_cents = $1
            UNION ALL SELECT 'pix', description, paid_at FROM sports.pix_avulso WHERE status = 'paid' AND amount_cents = $1) x
          WHERE paid_at BETWEEN $2::timestamptz - interval '2 days' AND $2::timestamptz + interval '2 days' ORDER BY paid_at DESC LIMIT 5`, [d.cents, d.pago]);
        if (rows.length) {
          return erro(res, 409, 'Já existe pagamento com esse valor em data próxima.', { codigo: 'POSSIVEL_DUPLICADO',
            parecidos: rows.map((r) => ({ tipo: r.tipo, ref: r.ref, pago: r.paid_at })) });
        }
      }
      const { rows: [r] } = await db.query(`INSERT INTO sports.pix_avulso (provider, received_key, amount_cents, description, payer_name, status, paid_at, created_at, created_by)
        VALUES ('manual', $1, $2, $3, $4, 'paid', $5, $5, $6) RETURNING *`, [d.chave, d.cents, d.descricao, d.nome || null, d.pago, req.admin.id]);
      auditar(req, 'pix_avulso.registrar_recebido', r.id);
      res.status(201).json(linha(r));
    } catch (e) { next(e); }
  });

  router.post(base + '/recebidos/:id/cancelar', async (req, res, next) => {
    try {
      if (!PERFIS_CANCELAR_RECEBIDO.includes(req.admin.role)) return erro(res, 403, 'Só administrador ou gerente pode cancelar um Pix registrado.');
      if (await bloqueio(res)) return;
      if (!uuid.test(req.params.id)) return erro(res, 404, 'Registro não encontrado.');
      const { rows: [r] } = await db.query(`UPDATE sports.pix_avulso SET status = 'cancelled', updated_at = now()
        WHERE id = $1 AND provider = 'manual' AND status = 'paid' RETURNING *`, [req.params.id]);
      if (!r) return erro(res, 404, 'Registro não encontrado ou já cancelado.');
      auditar(req, 'pix_avulso.cancelar_recebido', r.id);
      res.json(linha(r));
    } catch (e) { next(e); }
  });

  router.post(base + '/cobrancas', async (req, res, next) => {
    try {
      if (await bloqueio(res, { gateway: true })) return;
      const { dados: d, erros } = validarCobranca(req.body);
      if (erros) return erro(res, 400, erros.join(' '), { erros });
      const { rows: [r] } = await db.query(`INSERT INTO sports.pix_avulso (amount_cents, description, payer_name, payer_email, created_by)
        VALUES ($1, $2, $3, $4, $5) RETURNING *`, [d.cents, d.descricao, d.nome || null, d.email, req.admin.id]);
      let pix;
      try {
        pix = await client.createPix({ amountCents: d.cents, reference: PREFIXO_AVULSO + r.id, description: d.descricao,
          customer: { name: d.nome, email: d.email, document: d.cpf }, expiresInMinutes: d.minutos });
      } catch (e) {
        await db.query("UPDATE sports.pix_avulso SET status = 'failed', updated_at = now() WHERE id = $1", [r.id]);
        log('pix_avulso.erro', e?.code ?? 'SEM_CODIGO', e?.detail ?? '');
        return erro(res, 502, e?.code === 'MP_HTTP_400'
          ? 'O Mercado Pago recusou os dados (' + (e.detail || 'confira e-mail e CPF') + '). Confira se a conta tem chave Pix cadastrada.'
          : 'Não foi possível gerar o Pix no Mercado Pago agora. Tente de novo em instantes.');
      }
      if (pix.amountCents !== d.cents) {
        await db.query("UPDATE sports.pix_avulso SET status = 'failed', updated_at = now() WHERE id = $1", [r.id]);
        return erro(res, 502, 'O Mercado Pago devolveu um valor diferente. A cobrança foi descartada.');
      }
      const { rows: [salvo] } = await db.query(`UPDATE sports.pix_avulso SET status = 'pending', provider_order_id = $2, pix_code = $3, expires_at = $4, updated_at = now()
        WHERE id = $1 RETURNING *`, [r.id, pix.chargeId, pix.pixCode, pix.expiresAt]);
      auditar(req, 'pix_avulso.gerar', r.id);
      res.status(201).json(await comQr(salvo));
    } catch (e) { next(e); }
  });

  router.get(base + '/cobrancas/:id', async (req, res, next) => {
    try {
      if (await bloqueio(res)) return;
      if (!uuid.test(req.params.id)) return erro(res, 404, 'Cobrança não encontrada.');
      const { rows: [r] } = await db.query('SELECT * FROM sports.pix_avulso WHERE id = $1', [req.params.id]);
      if (!r) return erro(res, 404, 'Cobrança não encontrada.');
      res.json(await comQr(r));
    } catch (e) { next(e); }
  });

  router.post(base + '/cobrancas/:id/atualizar', async (req, res, next) => {
    try {
      if (await bloqueio(res)) return;
      if (!uuid.test(req.params.id)) return erro(res, 404, 'Cobrança não encontrada.');
      const { rows: [r] } = await db.query('SELECT * FROM sports.pix_avulso WHERE id = $1', [req.params.id]);
      if (!r) return erro(res, 404, 'Cobrança não encontrada.');
      if (r.provider_order_id && pronto) {
        const charge = await client.findPayment(r.provider_order_id).catch((e) => { log('pix_avulso.consulta', e?.code ?? 'SEM_CODIGO'); return null; });
        if (charge) await aplicarPixAvulso(db, charge, { log });
      }
      const { rows: [atual] } = await db.query('SELECT * FROM sports.pix_avulso WHERE id = $1', [r.id]);
      res.json(await comQr(atual));
    } catch (e) { next(e); }
  });

  router.use(base, (error, _req, res, _next) => {
    log('pix_avulso.falha', error?.code ?? 'SEM_CODIGO');
    erro(res, 500, 'Não foi possível concluir. Tente de novo em instantes.');
  });
  return router;
}
