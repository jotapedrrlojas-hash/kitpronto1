/**
 * Integração de servidor com a Rastrocode (criação de pedidos para logística/rastreio).
 *
 * Contrato confirmado pela documentação da RastroCode (enviada pelo lojista em 08/12/2026):
 *   POST {base}/api/v1/orders · cabeçalhos "X-API-Key: <chave>" e "Content-Type: application/json"
 *   (NÃO usar Authorization Bearer). Corpo: transaction_id único, paid_at ISO-8601, customer
 *   {name,email,phone,document}, address {street,number,complement,neighborhood,city,state,zipcode},
 *   products [{name,quantity,price}] e total = soma de price × quantity. Ver mapRastrocodeOrder.
 *   GET {base}/api/v1/balance: consulta de saldo (somente leitura).
 * Resposta observada em produção (08/12/2026): { success: true, data: { status, tracking_code,
 *   transaction_id, awaiting_credit } }. O tracking_code é registrado no pedido (trackingFromResponse);
 *   com awaiting_credit = true o código não é usado (conta sem crédito). Webhooks e limites: não documentados.
 *
 * A chave existe só no servidor (RASTROCODE_API_KEY) e nunca é registrada em log.
 */
import { rotuloVariacao } from './series.mjs';

export class RastrocodeContractPendingError extends Error {
  constructor() {
    super('Contrato do JSON de pedidos da Rastrocode ainda não confirmado.');
    this.code = 'CONTRACT_PENDING';
  }
}

/** Padrão seguro: sem contrato confirmado, não monta nenhum corpo. */
export function pendingContractMapper() {
  throw new RastrocodeContractPendingError();
}

const keyShape = /^[\x21-\x7e]{16,512}$/;

/** Reduz a resposta do provedor a um JSON pequeno e sem dados de transporte. */
function compactResponse(value) {
  if (value == null || typeof value !== 'object') return null;
  const text = JSON.stringify(value);
  return text.length <= 4000 ? value : { truncated: true };
}

export function createRastrocodeClient({ apiKey, baseUrl = 'https://app.rastrocode.site', fetchImpl = fetch, timeoutMs = 10000 } = {}) {
  if (!apiKey || !keyShape.test(apiKey)) return null;
  const origin = new URL(baseUrl);
  if (origin.protocol !== 'https:' || origin.username || origin.password) throw Error('RASTROCODE_API_BASE_URL deve ser HTTPS, sem credenciais.');
  const endpoint = new URL('/api/v1/orders', origin.origin).href;
  const balanceEndpoint = new URL('/api/v1/balance', origin.origin).href;

  return {
    endpoint,
    /**
     * Somente leitura: serve para validar a chave sem criar pedidos.
     * O formato da resposta não é documentado; ela é devolvida reduzida, sem interpretação.
     */
    async balance() {
      let res;
      try {
        res = await fetchImpl(balanceEndpoint, {
          method: 'GET',
          headers: { 'X-API-Key': apiKey, Accept: 'application/json' },
          redirect: 'error',
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        return { ok: false, status: null, code: error?.name === 'TimeoutError' ? 'TIMEOUT' : 'NETWORK_ERROR' };
      }
      let response = null;
      try { response = compactResponse(await res.json()); } catch { response = null; }
      return res.ok ? { ok: true, status: res.status, response } : { ok: false, status: res.status, code: 'HTTP_' + res.status };
    },
    /**
     * Retorna { outcome, status, response }:
     *  - accepted: HTTP 2xx
     *  - retry: 429 ou 503 (o provedor sinaliza que não processou)
     *  - rejected: demais 4xx (dados recusados; reenviar igual não resolve)
     *  - needs_review: timeout, rede ou outros 5xx — o pedido pode ter sido criado
     */
    async createOrder(body) {
      let res;
      try {
        res = await fetchImpl(endpoint, {
          method: 'POST',
          headers: { 'X-API-Key': apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(body),
          redirect: 'error',
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        return { outcome: 'needs_review', status: null, code: error?.name === 'TimeoutError' ? 'TIMEOUT' : 'NETWORK_ERROR' };
      }
      let response = null;
      try { response = compactResponse(await res.json()); } catch { response = null; }
      if (res.ok) return { outcome: 'accepted', status: res.status, response };
      if (res.status === 429 || res.status === 503) return { outcome: 'retry', status: res.status, code: 'HTTP_' + res.status };
      if (res.status >= 400 && res.status < 500) return { outcome: 'rejected', status: res.status, code: 'HTTP_' + res.status, response };
      return { outcome: 'needs_review', status: res.status, code: 'HTTP_' + res.status };
    },
  };
}

/** Repositório PostgreSQL (migration 012). Todas as transições são atômicas. */
export function dispatchRepository(db) {
  let aceite = null;
  const temAceite = async () => {
    if (aceite === null) {
      const { rows: [r] } = await db.query(`SELECT EXISTS (SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'sports' AND table_name = 'shipments' AND column_name = 'aceito_em') AS ok`).catch(() => ({ rows: [] }));
      aceite = Boolean(r?.ok);
    }
    return aceite;
  };
  return {
    /** Enfileira apenas pedidos pagos (a preparar, em preparação ou já postados); repetir a chamada não duplica. */
    async enqueue(orderId) {
      const { rows } = await db.query(`
        INSERT INTO sports.shipping_dispatches (order_id)
        SELECT o.id FROM sports.orders o
        WHERE o.id = $1 AND o.status IN ('confirmed','preparing','shipped','in_transit')
          AND EXISTS (SELECT 1 FROM sports.payments p WHERE p.order_id = o.id AND p.status = 'paid')
        ON CONFLICT (order_id) DO NOTHING
        RETURNING order_id`, [orderId]);
      return rows.length === 1;
    },
    /** Reserva o envio: só um processo consegue passar de pending/retry para sending. */
    async claim(orderId, now) {
      const { rows } = await db.query(`
        UPDATE sports.shipping_dispatches SET state = 'sending', attempts = attempts + 1, updated_at = $2
        WHERE order_id = $1 AND state IN ('pending','retry') AND next_attempt_at <= $2
        RETURNING attempts`, [orderId, now]);
      return rows[0] ?? null;
    },
    async release(orderId, { state, code = null, response = null, nextAttemptAt = null, now }) {
      await db.query(`
        UPDATE sports.shipping_dispatches
        SET state = $2, last_error_code = $3, provider_response = COALESCE($4::jsonb, provider_response),
            next_attempt_at = COALESCE($5, next_attempt_at), updated_at = $6,
            accepted_at = CASE WHEN $2 = 'accepted' THEN $6 ELSE accepted_at END
        WHERE order_id = $1 AND state = 'sending'`,
      [orderId, state, code, response == null ? null : JSON.stringify(response), nextAttemptAt, now]);
    },
    async status(orderId) {
      const { rows } = await db.query('SELECT state, attempts, last_error_code, provider_response FROM sports.shipping_dispatches WHERE order_id = $1', [orderId]);
      return rows[0] ?? null;
    },
    /**
     * Registra o código de rastreio no pedido, como o "Registrar envio" do painel (sc_envio 'enviar'):
     * grava sports.shipments, passa o pedido a "enviado" e anota no histórico. Não sobrescreve um código
     * diferente já registrado. Uma única instrução SQL (atômica). Retorna true se gravou.
     */
    async registerTracking(orderId, { code, carrier, actorId = null }) {
      // Migração 053: aceito pela RastroCode NÃO é postado. Grava o código e a data de aceite; o pedido fica "em preparação"
      // até a equipe marcar a postagem (Pedidos → Aceito, falta postar). Sem a 053, segue o comportamento antigo.
      if (await temAceite()) {
        const { rows } = await db.query(`
          WITH o AS (
            SELECT id, status, shipping_cents FROM sports.orders
            WHERE id = $1 AND status IN ('confirmed','preparing','shipped') FOR UPDATE),
          s AS (
            INSERT INTO sports.shipments (order_id, service_label, carrier, estimated_business_days, tracking_code, aceito_em)
            SELECT id, CASE WHEN shipping_cents > 0 THEN 'Frete expresso' ELSE 'Frete grátis' END, $3,
                   CASE WHEN shipping_cents > 0 THEN 3 ELSE 10 END, $2, now() FROM o
            ON CONFLICT (order_id) DO UPDATE SET carrier = excluded.carrier, tracking_code = excluded.tracking_code,
                   aceito_em = COALESCE(sports.shipments.aceito_em, excluded.aceito_em)
            WHERE sports.shipments.tracking_code IS NULL OR sports.shipments.tracking_code = excluded.tracking_code
            RETURNING order_id),
          u AS (
            UPDATE sports.orders SET status = 'preparing'
            WHERE id IN (SELECT order_id FROM s) AND status = 'confirmed' RETURNING id),
          h AS (
            INSERT INTO sports.order_history (order_id, status, actor_id) SELECT id, 'preparing', $4 FROM u RETURNING id)
          SELECT (SELECT count(*) FROM s)::int AS gravado`, [orderId, code, carrier, actorId]);
        return rows[0]?.gravado === 1;
      }
      const { rows } = await db.query(`
        WITH o AS (
          SELECT id, status, shipping_cents FROM sports.orders
          WHERE id = $1 AND status IN ('confirmed','preparing','shipped') FOR UPDATE),
        s AS (
          INSERT INTO sports.shipments (order_id, service_label, carrier, estimated_business_days, tracking_code, shipped_at)
          SELECT id, CASE WHEN shipping_cents > 0 THEN 'Frete expresso' ELSE 'Frete grátis' END, $3,
                 CASE WHEN shipping_cents > 0 THEN 3 ELSE 10 END, $2, now() FROM o
          ON CONFLICT (order_id) DO UPDATE SET carrier = excluded.carrier, tracking_code = excluded.tracking_code,
                 shipped_at = COALESCE(sports.shipments.shipped_at, excluded.shipped_at)
          WHERE sports.shipments.tracking_code IS NULL OR sports.shipments.tracking_code = excluded.tracking_code
          RETURNING order_id),
        u AS (
          UPDATE sports.orders SET status = 'shipped'
          WHERE id IN (SELECT order_id FROM s) AND status <> 'shipped' RETURNING id),
        h AS (
          INSERT INTO sports.order_history (order_id, status, actor_id) SELECT id, 'shipped', $4 FROM u RETURNING id)
        SELECT (SELECT count(*) FROM s)::int AS gravado, (SELECT count(*) FROM h)::int AS historico`, [orderId, code, carrier, actorId]);
      return rows[0]?.gravado === 1;
    },
    /** Carrega os dados do pedido necessários para o mapeamento (o CPF não é gravado na loja). */
    async orderForDispatch(orderId) {
      const { rows } = await db.query(`
        SELECT o.id, o.order_number::text AS order_number, o.status,
               (SELECT max(p.paid_at) FROM sports.payments p WHERE p.order_id = o.id AND p.status = 'paid') AS paid_at,
               o.subtotal_cents, o.shipping_cents, o.discount_cents, o.total_cents,
               d.buyer_name, d.buyer_email, d.buyer_phone, d.postal_code, d.street, d.street_number, d.complement,
               d.neighborhood, d.city, d.state,
               COALESCE((SELECT json_agg(json_build_object('sku', i.sku_snapshot, 'name', i.product_snapshot, 'size', i.size_snapshot,
                 'color', i.color_snapshot, 'quantity', i.quantity, 'unit_price_cents', i.unit_price_cents, 'is_gift', i.is_gift) ORDER BY i.sku_snapshot)
                 FROM sports.order_items i WHERE i.order_id = o.id), '[]'::json) AS items
        FROM sports.orders o JOIN sports.order_private_details d ON d.order_id = o.id
        WHERE o.id = $1`, [orderId]);
      return rows[0] ?? null;
    },
    async orderIdByNumber(numero) {
      const { rows } = await db.query('SELECT id FROM sports.orders WHERE order_number::text = $1', [String(numero)]);
      return rows[0]?.id ?? null;
    },
    /** Pedidos pagos com a situação do envio à RastroCode (dados pessoais mínimos: nome e cidade). */
    async list({ busca = '', situacao = '' } = {}) {
      const { rows } = await db.query(`
        SELECT o.order_number::text AS numero, o.status, o.created_at AS criado, o.total_cents AS centavos,
               d.buyer_name AS cliente, d.city AS cidade, d.state AS uf, (d.cpf_ciphertext IS NOT NULL) AS tem_cpf,
               s.tracking_code AS rastreio, s.carrier AS transportadora,
               COALESCE(x.state, 'nao_enviado') AS envio, x.attempts AS tentativas, x.last_error_code AS erro,
               x.accepted_at AS aceito_em, x.updated_at AS atualizado_em, x.provider_response AS resposta,
               (SELECT count(*)::int FROM sports.order_items i WHERE i.order_id = o.id) AS itens
        FROM sports.orders o
        JOIN sports.order_private_details d ON d.order_id = o.id
        LEFT JOIN sports.shipments s ON s.order_id = o.id
        LEFT JOIN sports.shipping_dispatches x ON x.order_id = o.id
        WHERE o.status IN ('confirmed','preparing','shipped','in_transit','delivered')
          AND EXISTS (SELECT 1 FROM sports.payments p WHERE p.order_id = o.id AND p.status = 'paid')
          AND ($1 = '' OR o.order_number::text = $1 OR d.buyer_name ILIKE '%' || $1 || '%' OR s.tracking_code ILIKE $1)
          AND ($2 = '' OR COALESCE(x.state, 'nao_enviado') = $2)
        ORDER BY o.created_at DESC LIMIT 100`, [busca, situacao]);
      return rows;
    },
    /** Volta para a fila um envio recusado (dados corrigidos) ou incerto (conferido no painel da RastroCode). */
    async requeue(orderId, fromStates, now) {
      const { rows } = await db.query(`
        UPDATE sports.shipping_dispatches SET state = 'pending', next_attempt_at = $3, last_error_code = NULL, updated_at = $3
        WHERE order_id = $1 AND state = ANY($2::text[]) RETURNING order_id`, [orderId, fromStates, now]);
      return rows.length === 1;
    },
  };
}

/** Código de rastreio da resposta da RastroCode, ou null (sem código, formato inesperado ou aguardando crédito). */
export function trackingFromResponse(response) {
  const data = response?.data ?? response;
  if (!data || typeof data !== 'object' || data.awaiting_credit === true) return null;
  const code = typeof data.tracking_code === 'string' ? data.tracking_code.trim().toUpperCase() : '';
  return /^[A-Z0-9][A-Z0-9-]{2,63}$/.test(code) ? code : null;
}

export class RastrocodeValidationError extends Error {
  constructor(problemas) {
    super('Dados do pedido incompletos para a RastroCode.');
    this.code = 'INVALID';
    this.problemas = problemas;
  }
}

const onlyDigits = (v) => String(v ?? '').replace(/\D/g, '');
const UFS = ['AC','AL','AP','AM','BA','CE','DF','ES','GO','MA','MT','MS','MG','PA','PB','PR','PE','PI','RJ','RN','RS','RO','RR','SC','SP','SE','TO'];

function validCpf(d) {
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  for (const len of [9, 10]) {
    let sum = 0;
    for (let i = 0; i < len; i++) sum += Number(d[i]) * (len + 1 - i);
    if (((sum * 10) % 11) % 10 !== Number(d[len])) return false;
  }
  return true;
}
function validCnpj(d) {
  if (d.length !== 14 || /^(\d)\1{13}$/.test(d)) return false;
  for (const len of [12, 13]) {
    let sum = 0;
    for (let i = 0; i < len; i++) sum += Number(d[i]) * [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2].slice(13 - len)[i];
    const r = sum % 11;
    if ((r < 2 ? 0 : 11 - r) !== Number(d[len])) return false;
  }
  return true;
}
/** CPF (11 dígitos) ou CNPJ (14 dígitos), com dígitos verificadores. */
export const validDocument = (value) => { const d = onlyDigits(value); return validCpf(d) || validCnpj(d); };

/** Data com o fuso de Brasília (UTC−03:00, sem horário de verão desde 2019), como no exemplo da documentação. */
export function brasiliaIso(value) {
  const t = new Date(value).getTime();
  if (!Number.isFinite(t)) return null;
  return new Date(t - 3 * 3600000).toISOString().slice(0, 19) + '-03:00';
}

const text = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/**
 * Monta o corpo de POST /api/v1/orders a partir do pedido gravado + CPF/CNPJ informado no painel
 * (a loja não guarda CPF). Lança RastrocodeValidationError com a lista do que falta corrigir.
 * total = soma de price × quantity dos produtos (regra da RastroCode); frete e desconto não entram.
 * Brindes (is_gift, preço R$ 0 por regra do banco) ficam fora da lista: a documentação da RastroCode
 * não diz que aceita produto de preço zero, e o total já não os inclui.
 */
export function mapRastrocodeOrder(order, { document } = {}) {
  const problemas = [];
  const doc = onlyDigits(document);
  if (!validDocument(doc)) problemas.push('Informe um CPF (11 dígitos) ou CNPJ (14 dígitos) válido do cliente.');
  let phone = onlyDigits(order.buyer_phone);
  if ((phone.length === 12 || phone.length === 13) && phone.startsWith('55')) phone = phone.slice(2);
  if (phone.length < 10 || phone.length > 11) problemas.push('Telefone do cliente sem DDD ou inválido.');
  const zipcode = onlyDigits(order.postal_code);
  if (zipcode.length !== 8) problemas.push('CEP do pedido não tem 8 dígitos.');
  const state = text(order.state, 2).toUpperCase();
  if (!UFS.includes(state)) problemas.push('UF do endereço inválida.');
  const name = text(order.buyer_name, 120), email = text(order.buyer_email, 160).toLowerCase();
  if (name.length < 2) problemas.push('Pedido sem nome do cliente.');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) problemas.push('E-mail do cliente inválido.');
  const address = {
    street: text(order.street, 160), number: text(order.street_number, 20), complement: text(order.complement, 80),
    neighborhood: text(order.neighborhood, 80), city: text(order.city, 80), state, zipcode,
  };
  if (!address.street || !address.number || !address.neighborhood || !address.city) problemas.push('Endereço de entrega incompleto (rua, número, bairro ou cidade).');
  const paidAt = order.paid_at ? brasiliaIso(order.paid_at) : null;
  if (!paidAt) problemas.push('Pedido sem pagamento confirmado.');
  const items = (Array.isArray(order.items) ? order.items : []).filter((i) => i?.is_gift !== true);
  if (!items.length) problemas.push('Pedido sem produtos.');
  let totalCents = 0;
  const products = items.map((i) => {
    const quantity = Number(i.quantity), cents = Number(i.unit_price_cents);
    if (!Number.isInteger(quantity) || quantity <= 0 || !Number.isInteger(cents) || cents <= 0) problemas.push('Produto com quantidade ou preço inválido.');
    totalCents += quantity * cents;
    const detalhe = [text(rotuloVariacao(i.size), 30), text(i.color, 40)].filter(Boolean).join(' · ');
    return { name: text(i.name, 160) + (detalhe ? ' — ' + detalhe : ''), quantity, price: cents / 100 };
  });
  if (problemas.length) throw new RastrocodeValidationError([...new Set(problemas)]);
  return {
    transaction_id: 'SC-' + order.order_number,
    paid_at: paidAt,
    customer: { name, email, phone, document: doc },
    address,
    products,
    total: totalCents / 100,
  };
}

const backoffMinutes = [1, 5, 15, 60, 180];

/**
 * Envia um pedido já enfileirado. Nunca altera o status do pedido para "enviado":
 * isso depende de confirmação real (rastreio/postagem) registrada pela operação.
 */
export function createDispatcher({ repo, client, mapOrder = pendingContractMapper, now = () => new Date(), log = () => {} }) {
  return async function dispatch(orderId) {
    if (!client) return { state: 'not_configured' };
    const order = await repo.orderForDispatch(orderId);
    if (!order) return { state: 'not_found' };
    let body;
    try {
      body = mapOrder(order);
    } catch (error) {
      if (error instanceof RastrocodeContractPendingError) return { state: 'contract_pending' };
      if (error instanceof RastrocodeValidationError) return { state: 'invalid', problemas: error.problemas };
      throw error;
    }
    const at = now();
    const claim = await repo.claim(orderId, at);
    if (!claim) return { state: (await repo.status(orderId))?.state ?? 'not_queued', skipped: true };

    const result = await client.createOrder(body);
    const done = now();
    if (result.outcome === 'retry' && claim.attempts < backoffMinutes.length) {
      const next = new Date(done.getTime() + backoffMinutes[claim.attempts - 1] * 60000);
      await repo.release(orderId, { state: 'retry', code: result.code, nextAttemptAt: next, now: done });
    } else {
      const state = result.outcome === 'retry' ? 'needs_review' : result.outcome;
      await repo.release(orderId, { state, code: result.code ?? null, response: result.response ?? null, now: done });
    }
    // Log sem dados pessoais nem credenciais: apenas identificador interno e resultado.
    log('rastrocode.dispatch', { order: String(orderId).slice(0, 8), outcome: result.outcome, status: result.status });
    const state = result.outcome === 'retry' && claim.attempts < backoffMinutes.length ? 'retry' : (result.outcome === 'retry' ? 'needs_review' : result.outcome);
    return { state, status: result.status, code: result.code ?? null, response: result.response ?? null };
  };
}
