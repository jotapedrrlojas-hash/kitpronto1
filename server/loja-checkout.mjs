/**
 * Carrinho, finalização e pagamento Pix da loja publicada.
 * Gateways, em ordem de preferência: VizzionPay (principal, qualquer valor), OmegaPay (até R$ 200,00,
 * limite dela) e Paradise. O primeiro configurado que aceita o valor do pedido gera o Pix.
 *
 * Princípios:
 * - Preço, frete e total são sempre recalculados no servidor; o navegador só envia SKU e quantidade.
 * - O pedido é montado por sports.assemble_pending_order (migração 006), que é idempotente
 *   por (escopo do navegador, tentativa) — enviar o formulário duas vezes não duplica o pedido.
 * - O pedido só vira "confirmado" com um snapshot do gateway obtido pela API (webhook ou
 *   consulta da página do pedido), decidido por decideVerifiedPixEvent. O corpo do webhook
 *   nunca é usado como prova.
 * - O CPF é enviado ao gateway e gravado no banco só criptografado (CPF_ENCRYPTION_KEY, server/cpf-cripto.mjs).
 *   Sem a chave, o CPF não é gravado e a compra segue normalmente.
 */
import express from 'express';
import { randomUUID, createHmac, createHash } from 'node:crypto';
import { rateLimit } from 'express-rate-limit';
import { limitar } from './limite-banco.mjs';
import { orderAssemblyRepository, OrderAssemblyError } from './order-assembly.mjs';
import { decideVerifiedPixEvent } from './pix-state.mjs';
import { createParadiseClient } from './paradise.mjs';
import { createOmegaPayClient } from './omegapay.mjs';
import { createVizzionPayClient } from './vizzionpay.mjs';
import { encryptCpf } from './cpf-cripto.mjs';
import { MP_PLACEHOLDER, rejectionMessage, mercadoPagoSettings } from './mercadopago-card.mjs';
import { installmentText } from './parcelas.mjs';

class CheckoutPixError extends Error {
  constructor(code) { super('Pix: ' + code); this.code = code; }
}
import { esc, brl, icon, CANAL_MARCADOR } from './store-markup.mjs';
import { paymentBadges } from './pagamento-icones.mjs';
import { site, shippingOptions, whatsappLink, deliveryDaysText, pixRecipientName } from './store-config.mjs';
import { quoteShipping, validCep, shippingCalcBox, deliveryWindow, addDeliveryDays, todayInBrazil } from './frete.mjs';
import { attributionRecorder } from './atribuicao.mjs';
import { merchRepository, noBenefits } from './catalogo-comercial.mjs';
import { faltaTexto, progresso } from '../admin-web/regra-promocao.mjs';
import { savedCoupon, saveCoupon, forgetCoupon } from './cupom-salvo.mjs';
import { eventIdFrom } from './meta-conversoes.mjs';
import { rotuloVariacao } from './series.mjs';
/** "1º ao 5º ano · " antes da quantidade (vazio para item Único). */
const variante = (size) => { const v = rotuloVariacao(size); return v ? esc(v) + ' · ' : ''; };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SKU = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const MAX_LINES = 25;
const MAX_QTY = 10;
const CART = 'sc_cart';
const SCOPE = 'sc_ck';
const UFS = ['AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG', 'PA', 'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO'];
const digits = (v) => String(v ?? '').replace(/\D/g, '');
const text = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/**
 * Configuração a partir do ambiente. Retorna { error } quando algo obrigatório falta.
 * Cada gateway é opcional, mas se uma variável dele existir, todas as dele são exigidas.
 */
export function checkoutSettings(env = process.env, { fetchImpl } = {}) {
  const missing = ['CHECKOUT_ENABLED', 'APP_ORIGIN'].filter((k) => !env[k]);
  if (missing.length) return { error: 'faltam ' + missing.join(', ') };
  if (env.CHECKOUT_ENABLED !== 'true') return { error: 'CHECKOUT_ENABLED não é true' };
  // Sem opção de frete não há como fechar pedido nem prometer prazo (store-config.mjs → shippingOptionsFrom).
  if (!shippingOptions.length) return { error: 'faltam as opções de frete (FRETE_GRATIS_DIAS e/ou FRETE_EXPRESSO_DIAS + FRETE_EXPRESSO_VALOR)' };
  const origin = new URL(env.APP_ORIGIN);
  if (origin.protocol !== 'https:') return { error: 'APP_ORIGIN precisa ser HTTPS para receber o aviso do gateway' };
  const groups = {
    vizzionpay: ['VIZZIONPAY_PUBLIC_KEY', 'VIZZIONPAY_SECRET_KEY', 'VIZZIONPAY_WEBHOOK_TOKEN'],
    paradise: ['PARADISE_API_KEY', 'PARADISE_API_BASE_URL', 'PARADISE_STORE_ID', 'PARADISE_WEBHOOK_TOKEN'],
    omegapay: ['OMEGAPAY_PUBLIC_KEY', 'OMEGAPAY_SECRET_KEY', 'OMEGAPAY_WEBHOOK_TOKEN'],
  };
  const clients = {
    vizzionpay: () => createVizzionPayClient({ publicKey: env.VIZZIONPAY_PUBLIC_KEY, secretKey: env.VIZZIONPAY_SECRET_KEY, fetchImpl }),
    paradise: () => createParadiseClient({ apiKey: env.PARADISE_API_KEY, baseUrl: env.PARADISE_API_BASE_URL, storeId: env.PARADISE_STORE_ID, productHash: env.PARADISE_PRODUCT_HASH || '', fetchImpl }),
    omegapay: () => createOmegaPayClient({ publicKey: env.OMEGAPAY_PUBLIC_KEY, secretKey: env.OMEGAPAY_SECRET_KEY, fetchImpl }),
  };
  const gateways = {};
  for (const [name, keys] of Object.entries(groups)) {
    if (!keys.some((k) => env[k])) continue;
    const absent = keys.filter((k) => !env[k]);
    if (absent.length) return { error: 'faltam ' + absent.join(', ') };
    const tokenKey = keys.at(-1);
    if (env[tokenKey].length < 32) return { error: tokenKey + ' precisa de 32+ caracteres' };
    let client;
    try {
      client = clients[name]();
    } catch (error) { return { error: 'configuração de ' + name + ' inválida (' + (error.code ?? 'erro') + ')' }; }
    if (!client) return { error: 'chaves de ' + name + ' inválidas' };
    gateways[name] = { client, webhookToken: env[tokenKey] };
  }
  // Pix pelo Mercado Pago (PIX_MERCADOPAGO: principal | reserva | desligado; padrão principal quando as chaves existem).
  const pixMercadoPago = ['principal', 'reserva', 'desligado'].includes(env.PIX_MERCADOPAGO) ? env.PIX_MERCADOPAGO : 'principal';
  const mpPix = pixMercadoPago !== 'desligado' && !mercadoPagoSettings(env).error;
  if (!Object.keys(gateways).length && !mpPix) return { error: 'faltam as variáveis de um gateway (VIZZIONPAY_*, PARADISE_*, OMEGAPAY_* ou MERCADOPAGO_*)' };
  return { gateways, origin: origin.origin, pixMercadoPago };
}

/** Confere se o banco tem o que o checkout precisa (migrações 004, 006 e 013). */
export async function checkoutSchemaReady(db) {
  const { rows: [r] } = await db.query(`SELECT to_regclass('sports.checkout_catalog') IS NOT NULL AS catalogo,
    to_regprocedure('sports.assemble_pending_order(uuid,uuid,jsonb,jsonb)') IS NOT NULL AS montagem,
    EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='sports' AND table_name='payments' AND column_name='pix_code') AS pix`);
  return Boolean(r?.catalogo && r?.montagem && r?.pix);
}

/** Quantidade de itens no carrinho do navegador (para o contador do cabeçalho). */
export function cartItemCount(req) {
  return [...parseCart(readCookie(req, CART)).values()].reduce((a, b) => a + b, 0);
}

// ---------- cookies ----------
function readCookie(req, name) {
  const part = req.headers.cookie?.split(';').map((s) => s.trim()).find((s) => s.startsWith(name + '='));
  if (!part) return '';
  try { return decodeURIComponent(part.slice(name.length + 1)); } catch { return ''; }
}
export function parseCart(value) {
  const lines = new Map();
  for (const piece of String(value ?? '').split('~').slice(0, MAX_LINES)) {
    const [sku, qty] = piece.split('*');
    const n = Number(qty);
    if (SKU.test(sku ?? '') && Number.isInteger(n) && n >= 1 && n <= MAX_QTY) lines.set(sku, n);
  }
  return lines;
}
const serializeCart = (lines) => [...lines].slice(0, MAX_LINES).map(([s, q]) => `${s}*${q}`).join('~');

/** Transação no pg.Pool (produção) ou no PGlite (testes). */
async function inTransaction(db, fn) {
  if (typeof db.connect === 'function') {
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const out = await fn(client);
      await client.query('COMMIT');
      return out;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally { client.release(); }
  }
  return db.transaction(fn);
}

export function validCpf(value) {
  const d = digits(value);
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  for (const len of [9, 10]) {
    let sum = 0;
    for (let i = 0; i < len; i++) sum += Number(d[i]) * (len + 1 - i);
    if (((sum * 10) % 11) % 10 !== Number(d[len])) return false;
  }
  return true;
}

/** Valida o formulário de finalização. Retorna { buyer, errors }. */
export function parseBuyer(body = {}) {
  const b = {
    nome: text(body.nome, 120), email: text(body.email, 160).toLowerCase(), telefone: digits(body.telefone).slice(0, 13),
    cpf: digits(body.cpf).slice(0, 11), cep: digits(body.cep).slice(0, 8), rua: text(body.rua, 160), numero: text(body.numero, 20),
    complemento: text(body.complemento, 80), bairro: text(body.bairro, 80), cidade: text(body.cidade, 80), uf: text(body.uf, 2).toUpperCase(),
    aceite: body.aceite === 'on',
    // Nome da criança (opcional): dado de menor, só para identificar o kit e imprimir as etiquetas.
    crianca: text(body.crianca, 60), etiquetas: body.etiquetas === 'on',
  };
  if (b.telefone.length === 13 && b.telefone.startsWith('55')) b.telefone = b.telefone.slice(2);
  const errors = [];
  if (b.nome.length < 5 || !b.nome.includes(' ')) errors.push('Informe nome e sobrenome.');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(b.email)) errors.push('Informe um e-mail válido.');
  if (b.telefone.length < 10 || b.telefone.length > 11) errors.push('Informe o celular com DDD.');
  if (!validCpf(b.cpf)) errors.push('Informe um CPF válido.');
  if (b.cep.length !== 8) errors.push('Informe o CEP com 8 números.');
  if (b.rua.length < 2) errors.push('Informe a rua.');
  if (!b.numero) errors.push('Informe o número (ou "S/N").');
  if (b.bairro.length < 2) errors.push('Informe o bairro.');
  if (b.cidade.length < 2) errors.push('Informe a cidade.');
  if (!UFS.includes(b.uf)) errors.push('Escolha o estado.');
  if (!b.aceite) errors.push('Confirme que leu os Termos de Uso e a Política de Trocas.');
  if (b.etiquetas && !b.crianca) errors.push('Escreva o nome da criança para as etiquetas.');
  return { buyer: b, errors };
}

// Faixa de transportadora no passo "Entrega" do checkout (logo oficial dos Correios em /assets/correios.webp).
const correiosMark = '<img class="carrier-logo" src="/assets/correios.webp" width="70" height="48" alt="Correios" decoding="async">';
// O texto sai das opções de frete configuradas (FRETE_*): nada de "frete grátis" sem a opção grátis existir.
const carrierNote = (options) => !options.length ? '' : `<div class="carrier-note">${correiosMark}<p><strong>${esc(options[0].name)} para todo o Brasil</strong>` +
  (options[1] ? `<span>${esc(options[1].name)} com rastreio para todo o Brasil.</span>` : '<span>Com rastreio para todo o Brasil.</span>') + '</p></div>';

/**
 * @param {object} o
 * @param o.db           pg.Pool (ou PGlite nos testes)
 * @param o.gateways     { vizzionpay?, paradise?, omegapay?: { client, webhookToken } }
 * @param o.client       (compatibilidade) cliente Paradise sozinho — equivale a gateways.paradise
 * @param o.shipping     opções de frete [{ id, name, cents, days }] (padrão: store-config)
 * @param o.origin       origem pública HTTPS da loja (APP_ORIGIN)
 * @param o.webhookToken (compatibilidade) token do webhook da Paradise
 * @param o.render       (res, layoutOptions, status?) => envia a página com o layout da loja
 */
export function createLojaCheckout({ db, gateways, client, shipping = shippingOptions, origin, webhookToken, render, thumb = () => '', proof = async () => '', fetchImpl = fetch, now = () => new Date(), log = console.error, merch = null, card = null, cpfKey = null, onPaid = null, notify = null, installments = null, pixMercadoPago = 'principal', conversions = null }) {
  // Notificações do painel (push): nunca esperadas e nunca propagam erro para a compra.
  const avisar = (ev) => { if (!notify) return; try { Promise.resolve(notify(ev)).catch(() => {}); } catch { /* aviso é opcional */ } };
  // Campanhas de brinde/desconto (migração 020). Sem ela, nenhum benefício e o fluxo é o mesmo de antes.
  const promo = merch ?? merchRepository(db, { log });
  const recordAttribution = attributionRecorder(db, { log });
  const gw = {};
  for (const [provider, g] of Object.entries(gateways ?? (client ? { paradise: { client, webhookToken } } : {}))) {
    if (g?.client) gw[provider] = { provider, client: g.client, postback: `${origin}/webhooks/${provider}/${g.webhookToken}` };
  }
  // Cartão (Stripe ou Mercado Pago): só para consultar/confirmar; gatewayFor continua só com Pix.
  const cardProvider = card ? (card.provider ?? 'stripe') : null;
  if (card) gw[cardProvider] = { provider: cardProvider, client: card };
  const CARD_PROVIDERS = new Set(['stripe', 'mercadopago']);
  /**
   * Forma da cobrança (pix/cartao) na coluna sports.payments.method (migração 044). Sem a migração, não grava: o painel
   * deduz a forma pelo gateway e pelo código Pix. Consulta a existência da coluna uma vez por instância.
   */
  let methodColumn = null;
  const hasMethodColumn = (q) => (methodColumn ??= q.query(
    "SELECT 1 FROM information_schema.columns WHERE table_schema = 'sports' AND table_name = 'payments' AND column_name = 'method'")
    .then((r) => r.rows.length > 0, () => { methodColumn = null; return false; }));
  const setMethod = async (tx, orderId, providerChargeId, method) => {
    if (await hasMethodColumn(tx)) await tx.query('UPDATE sports.payments SET method = $3 WHERE order_id = $1 AND provider_charge_id = $2', [orderId, providerChargeId, method]);
  };
  const mpWaiting = (pay) => pay?.provider === 'mercadopago' && String(pay.provider_charge_id).startsWith(MP_PLACEHOLDER);
  /**
   * Ordem de preferência do Pix: VizzionPay, OmegaPay (até o limite dela) e Paradise. Com o Mercado Pago ligado,
   * ele entra como principal (padrão) ou como reserva, conforme PIX_MERCADOPAGO; "desligado" mantém só os outros.
   */
  const mpPix = cardProvider === 'mercadopago' && typeof card.createPix === 'function' && pixMercadoPago !== 'desligado';
  const PIX_ORDER = !mpPix ? ['vizzionpay', 'omegapay', 'paradise']
    : pixMercadoPago === 'reserva' ? ['vizzionpay', 'omegapay', 'paradise', 'mercadopago'] : ['mercadopago', 'vizzionpay', 'omegapay', 'paradise'];
  const limitOf = (g) => g.client.maxCents ?? Number.POSITIVE_INFINITY;
  /** Primeiro gateway configurado que aceita o valor. null = nenhum gateway aceita este valor. */
  const gatewayFor = (totalCents) => PIX_ORDER.map((p) => gw[p]).find((g) => g && totalCents <= limitOf(g)) ?? null;
  const pixMaxCents = () => Math.max(0, ...PIX_ORDER.map((p) => gw[p]).filter(Boolean).map(limitOf));
  const assembly = orderAssemblyRepository(db);
  const secure = origin.startsWith('https:');
  const cookie = (res, name, value, maxAge) => res.append('Set-Cookie',
    `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`);
  const scopeOf = (req, res) => {
    let scope = readCookie(req, SCOPE);
    if (!UUID.test(scope)) { scope = randomUUID(); cookie(res, SCOPE, scope, 60 * 60 * 24 * 90); }
    return scope.toLowerCase();
  };
  const price = (cents) => cents === 0 ? 'Grátis' : brl(cents);
  const optionByCents = (cents) => shipping.find((o) => o.cents === cents);
  // Prazo em dias de cada opção (o mesmo texto da cotação na página de produto).
  shipping = shipping.map((o) => (o.prazo ? o : { ...o, maxDays: o.maxDays ?? o.days, prazo: deliveryDaysText({ minDays: o.minDays, maxDays: o.maxDays ?? o.days }) }));

  // Cupons: só aparecem depois que a migração 015 rodou no banco (checado de novo a cada minuto enquanto faltar).
  let couponsOn = null;
  let couponsCheckedAt = 0;
  async function couponsReady() {
    if (couponsOn || Date.now() - couponsCheckedAt < 60_000) return Boolean(couponsOn);
    couponsCheckedAt = Date.now();
    const { rows: [r] } = await db.query("SELECT to_regprocedure('sports.apply_order_coupon(uuid,text)') IS NOT NULL AS ok").catch(() => ({ rows: [] }));
    couponsOn = Boolean(r?.ok);
    return couponsOn;
  }
  const couponCode = (value) => String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 30);
  const couponMessages = { invalido: 'Cupom inválido ou fora da validade.', esgotado: 'Este cupom atingiu o limite de usos.',
    ja_usado: 'Você já usou este cupom. Ele tem limite de usos por cliente.' };
  // Limite por cliente (migração 056): o banco reconhece o comprador por e-mail, celular ou CPF.
  let perCustomerOn = null; let perCustomerAt = 0;
  async function perCustomerReady() {
    if (perCustomerOn || Date.now() - perCustomerAt < 60_000) return Boolean(perCustomerOn);
    perCustomerAt = Date.now();
    const { rows: [r] } = await db.query("SELECT to_regprocedure('sports.apply_order_coupon(uuid,text,text[])') IS NOT NULL AS ok").catch(() => ({ rows: [] }));
    perCustomerOn = Boolean(r?.ok);
    return perCustomerOn;
  }
  // Carrinho abandonado (migração 057): só com o "pode me lembrar" marcado pelo cliente na finalização.
  let draftsOn = null; let draftsAt = 0;
  async function draftsReady() {
    if (draftsOn || Date.now() - draftsAt < 60_000) return Boolean(draftsOn);
    draftsAt = Date.now();
    const { rows: [r] } = await db.query("SELECT to_regclass('sports.checkout_drafts') IS NOT NULL AS ok").catch(() => ({ rows: [] }));
    draftsOn = Boolean(r?.ok);
    return draftsOn;
  }
  /** O cookie de escopo autoriza ver pedidos: no banco vai só o hash dele. */
  const scopeHash = (scope) => createHash('sha256').update('carrinho:' + scope).digest('hex');
  /** Liga o pedido criado ao contato guardado deste navegador (falha aqui nunca impede a compra). */
  async function linkDraft(scope, orderId) {
    if (!(await draftsReady())) return;
    await db.query('UPDATE sports.checkout_drafts SET order_id = $2, updated_at = now() WHERE scope_hash = $1', [scopeHash(scope), orderId])
      .catch((e) => log('checkout.lembrete.erro', e?.code ?? 'SEM_CODIGO'));
  }
  /** Dados do comprador para as chaves: e-mail e celular como digitados; o CPF só como HMAC (nunca aberto no banco). */
  const buyerKeyArgs = (buyer) => {
    const cpf = String(buyer?.cpf ?? '').replace(/\D/g, '');
    return [buyer?.email ?? null, buyer?.telefone ?? null, cpfKey && cpf.length === 11 ? createHmac('sha256', cpfKey).update('cupom:' + cpf).digest('hex').slice(0, 40) : null];
  };
  /** Desconto calculado pelo banco (nunca pelo navegador). { code, discount } ou { code, error }. Com buyer, confere o limite por cliente. */
  async function quoteCoupon(code, subtotal, buyer = null) {
    if (!code) return null;
    if (code.length < 3) return { code, error: couponMessages.invalido };
    const porCliente = buyer && (buyer.email || buyer.telefone) && await perCustomerReady();
    const { rows: [e] } = porCliente
      ? await db.query('SELECT * FROM sports.coupon_evaluate($1, $2, sports.chaves_cliente($3, $4, $5))', [code, subtotal, ...buyerKeyArgs(buyer)])
      : await db.query('SELECT * FROM sports.coupon_evaluate($1, $2)', [code, subtotal]);
    if (!e || e.reason === 'invalido') return { code, error: couponMessages.invalido };
    if (e.reason === 'minimo') return { code, error: `Este cupom vale para compras a partir de ${brl(e.min_subtotal_cents)} em produtos.` };
    if (e.reason) return { code, error: couponMessages[e.reason] ?? couponMessages.invalido };
    return { code: e.code, discount: e.discount_cents };
  }
  /**
   * Cupom guardado no navegador (pop-up de WhatsApp ou aplicado antes): { coupon } quando vale para este subtotal,
   * { hint } quando falta chegar ao mínimo (fica guardado e entra sozinho depois). Inválido/esgotado: esquece o cupom.
   */
  async function savedCouponFor(req, res, base, buyer = null) {
    const code = savedCoupon(req);
    if (!code || !(await couponsReady())) return {};
    const q = await quoteCoupon(code, base, buyer);
    if (q?.discount) return { coupon: q };
    const { rows: [c] } = await db.query('SELECT kind, value, min_subtotal_cents FROM sports.coupons WHERE code = $1', [code]);
    const { rows: [e] } = await db.query('SELECT reason FROM sports.coupon_evaluate($1, $2)', [code, base]);
    if (c && e?.reason === 'minimo') {
      const what = c.kind === 'percent' ? `de ${c.value}%` : `de ${brl(c.value)}`;
      return { hint: `Seu cupom ${what} (${code}) será aplicado em compras acima de ${brl(c.min_subtotal_cents)}.` };
    }
    forgetCoupon(req, res);
    return {};
  }

  async function priced(lines) {
    if (!lines.size) return { items: [], subtotal: 0, missing: 0, benefits: noBenefits() };
    const { rows } = await db.query(
      `SELECT c.sku, c.slug, c.product_name, c.size_label, c.color_label, c.unit_price_cents, c.unlimited_stock, c.available_quantity,
         (SELECT i.storage_key FROM sports.product_images i WHERE i.product_id = p.id ORDER BY i.position LIMIT 1) AS storage_key
       FROM sports.checkout_catalog c JOIN sports.products p ON p.slug = c.slug WHERE c.sku = ANY($1::text[])`, [[...lines.keys()]]);
    const bySku = new Map(rows.map((r) => [r.sku, r]));
    const items = [...lines].filter(([sku]) => bySku.has(sku)).map(([sku, quantity]) => ({ ...bySku.get(sku), quantity }));
    // Brindes e desconto de campanha: calculados pelo banco a cada tela (somem se a condição deixar de valer).
    const benefits = items.length ? await promo.cartBenefits(new Map(items.map((i) => [i.sku, i.quantity]))) : noBenefits();
    return { items, subtotal: items.reduce((s, i) => s + i.unit_price_cents * i.quantity, 0), missing: lines.size - items.length, benefits };
  }

  /**
   * Order bump do checkout (migração 063): o produto marcado como order_bump no painel (etiquetas com o nome da
   * criança), publicado e com uma variante ativa com preço e estoque. Sem isso (preço ainda não definido), não aparece.
   */
  async function orderBump() {
    const { rows: [b] } = await db.query(`SELECT c.sku, c.product_name, c.unit_price_cents
        FROM sports.checkout_catalog c JOIN sports.products p ON p.slug = c.slug
        WHERE p.order_bump AND c.unit_price_cents > 0 AND (c.unlimited_stock OR c.available_quantity > 0)
        ORDER BY c.unit_price_cents, c.sku LIMIT 1`).catch(() => ({ rows: [] }));
    return b ?? null;
  }
  /** Itens do carrinho mais o order bump, quando o cliente marcou e ele ainda não está no carrinho. */
  const withBump = (lines, bump, wanted) => {
    if (!wanted || !bump || lines.has(bump.sku)) return lines;
    return new Map([...lines, [bump.sku, 1]]);
  };

  /**
   * Aplica um snapshot verificado do gateway (webhook ou consulta).
   * aceitarRevisao (só pelo painel, por um administrador): um pagamento que o gateway confirma como pago, com o valor do
   * pedido, mas que caiu em revisão (ex.: pago depois do prazo local) confirma o pedido se ele ainda aguarda pagamento.
   */
  async function applyVerifiedCharge(charge, eventId, { aceitarRevisao = false } = {}) {
    let pago = null, revisao = null;
    const result = await inTransaction(db, async (tx) => {
      const lock = () => tx.query(
        `SELECT p.id AS payment_id, p.order_id, p.provider_charge_id, p.amount_cents, p.status AS payment_status, p.expires_at,
                o.status AS order_status, o.total_cents
         FROM sports.payments p JOIN sports.orders o ON o.id = p.order_id
         WHERE p.provider = $2 AND p.provider_charge_id = $1 FOR UPDATE OF p, o`, [charge.chargeId, charge.provider]);
      let { rows: [row] } = await lock();
      // Mercado Pago (cartão): a cobrança local nasce sem id; um pagamento aprovado/em análise do próprio pedido,
      // com o mesmo valor, assume essa cobrança (ex.: a resposta da criação se perdeu e chegou pelo webhook).
      if (!row && charge.provider === 'mercadopago' && charge.method === 'card' && ['paid', 'pending'].includes(charge.status) && UUID.test(charge.orderId ?? '')) {
        await tx.query(
          `UPDATE sports.payments SET provider_charge_id = $1 WHERE order_id = $2 AND provider = 'mercadopago' AND status = 'pending'
             AND provider_charge_id LIKE 'mp-pendente:%' AND amount_cents = $3`, [charge.chargeId, charge.orderId, charge.amountCents]);
        ({ rows: [row] } = await lock());
      }
      if (!row) return { action: 'ignore', reason: 'payment-not-found' };
      const { rows: [prev] } = await tx.query('SELECT event_id FROM sports.payment_events WHERE provider = $1 AND event_id = $2', [charge.provider, eventId]);
      let decision = decideVerifiedPixEvent({
        payment: { provider: charge.provider, providerChargeId: row.provider_charge_id, merchantId: charge.merchantId, orderId: row.order_id,
          amountCents: row.amount_cents, currency: 'BRL', status: row.payment_status, expiresAt: new Date(row.expires_at).toISOString() },
        order: { id: row.order_id, totalCents: row.total_cents, status: row.order_status, canConfirmPayment: row.order_status === 'awaiting_payment' },
        charge, eventId, now: now().toISOString(),
        previousEvent: prev ? { provider: charge.provider, eventId, chargeId: charge.chargeId } : undefined,
      });
      if (decision.action === 'reject') {
        log('checkout.pix.rejeitado', decision.reason);
        // Gateway diz "pago", mas valor, moeda ou pedido não batem: o pedido NÃO é confirmado e o painel é avisado uma vez
        // (evento próprio, separado do evento do gateway, que continua livre para uma nova tentativa).
        if (charge.status === 'paid' && ['amount-mismatch', 'currency-mismatch', 'charge-identity-mismatch'].includes(decision.reason)) {
          const { rowCount } = await tx.query(
            'INSERT INTO sports.payment_events (provider, event_id, payment_id, event_type) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING',
            [charge.provider, `divergente:${charge.chargeId}:${decision.reason}`.slice(0, 200), row.payment_id, `review:${decision.reason}`]);
          if (rowCount && row.order_status === 'awaiting_payment') revisao = row.order_id;
        }
        return decision;
      }
      if (!decision.event) return decision; // duplicado
      if (decision.action === 'review' && aceitarRevisao && charge.status === 'paid' && row.order_status === 'awaiting_payment' &&
          ['pending', 'expired'].includes(row.payment_status) && charge.amountCents === row.total_cents) {
        log('checkout.pix.revisao_aceita', decision.reason, row.order_id);
        decision = { ...decision, action: 'transition', reason: 'admin-accepted-review', paymentStatus: 'paid',
          paidAt: new Date(Math.min(Date.parse(charge.paidAt) || now().getTime(), now().getTime())).toISOString(), orderStatus: 'confirmed' };
      }
      if (decision.action === 'transition') {
        await tx.query('UPDATE sports.payments SET status = $2::sports.payment_status, paid_at = coalesce($3::timestamptz, paid_at) WHERE id = $1',
          [row.payment_id, decision.paymentStatus, decision.paidAt ?? null]);
        if (decision.orderStatus === 'confirmed') {
          await tx.query("UPDATE sports.orders SET status = 'confirmed' WHERE id = $1", [row.order_id]);
          pago = row.order_id;
          await tx.query("INSERT INTO sports.order_history (order_id, status) VALUES ($1, 'confirmed')", [row.order_id]);
          // Estoque finito (se houver): a reserva vira baixa definitiva.
          const { rows: reservations } = await tx.query(
            "UPDATE sports.stock_reservations SET state = 'consumed' WHERE order_id = $1 AND state = 'active' RETURNING variant_id, quantity", [row.order_id]);
          for (const r of reservations) {
            await tx.query('UPDATE sports.inventory SET on_hand = on_hand - $2, reserved = reserved - $2 WHERE variant_id = $1', [r.variant_id, r.quantity]);
            await tx.query("INSERT INTO sports.stock_movements (variant_id, order_id, quantity_delta, reason) VALUES ($1, $2, $3, 'sale') ON CONFLICT DO NOTHING",
              [r.variant_id, row.order_id, -r.quantity]);
          }
        }
      }
      const type = decision.action === 'transition' ? decision.paymentStatus : `${decision.action}:${decision.reason}`;
      await tx.query('INSERT INTO sports.payment_events (provider, event_id, payment_id, event_type) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING',
        [charge.provider, eventId, row.payment_id, type.slice(0, 80)]);
      if (decision.action === 'review') {
        log('checkout.pix.revisao', decision.reason, row.order_id);
        if (charge.status === 'paid' && row.order_status === 'awaiting_payment') revisao = row.order_id;
      }
      return decision;
    });
    if (revisao) avisar({ tipo: 'revisao', orderId: revisao });
    // Confirmação pelo WhatsApp só depois de gravar: uma falha no envio nunca desfaz o pagamento.
    if (pago && onPaid) await Promise.resolve().then(() => onPaid(pago)).catch(() => log('checkout.aviso_pago', 'SEM_CODIGO'));
    // API de Conversões da Meta: compra paga, uma vez por pedido (só de quem aceitou medição/publicidade).
    if (pago && conversions) await Promise.resolve().then(() => conversions.purchase(pago)).catch(() => log('meta.conversoes.compra', 'SEM_CODIGO'));
    return result;
  }

  /**
   * Painel: relê no gateway a cobrança mais recente do pedido e aplica o resultado (mesmas regras do webhook).
   * Serve de reserva quando o aviso do gateway não chegou e o cliente não voltou à página do pedido.
   * Resposta: { situacao: confirmado | revisao | pendente | expirado | recusado | cancelado | estornado | nao_encontrado
   *   | sem_cobranca | sem_gateway | ja_processado, pedido, pagamento, gateway, motivo }
   */
  // Migração 053: cada consulta ao gateway fica registrada (último retorno, quando e por quem). Nunca impede a consulta.
  let checksOk = null;
  async function registrarConsulta(orderId, paymentId, provider, origem, actorId, situacao, gatewayStatus) {
    try {
      if (checksOk === null) checksOk = (await db.query("SELECT to_regclass('sports.payment_checks') IS NOT NULL AS ok")).rows[0]?.ok === true;
      if (!checksOk) return;
      await db.query(`INSERT INTO sports.payment_checks (order_id, payment_id, origem, actor_id, provider, gateway_status, situacao)
        VALUES ($1, $2, $3, $4, $5, $6, $7)`, [orderId, paymentId ?? null, origem, actorId ?? null, provider ?? null,
        gatewayStatus == null ? null : String(gatewayStatus).slice(0, 60), String(situacao).slice(0, 30)]);
    } catch (error) { log('checkout.consulta.registro', error?.code ?? 'SEM_CODIGO'); }
  }

  async function recheckPayment(orderId, { aceitarRevisao = false, origem = 'painel', actorId = null } = {}) {
    const ler = async () => (await db.query(
      `SELECT o.status AS pedido, p.id, p.provider, p.provider_charge_id, p.status, p.created_at
       FROM sports.orders o LEFT JOIN LATERAL (SELECT * FROM sports.payments WHERE order_id = o.id ORDER BY created_at DESC LIMIT 1) p ON true
       WHERE o.id = $1`, [orderId])).rows[0];
    const antes = await ler();
    if (!antes) return { situacao: 'nao_encontrado' };
    if (!antes.id) return { situacao: 'sem_cobranca', pedido: antes.pedido };
    const base = { pedido: antes.pedido, pagamento: antes.status, provedor: antes.provider };
    if (antes.pedido !== 'awaiting_payment' || !['pending', 'expired'].includes(antes.status)) return { situacao: 'ja_processado', ...base };
    const g = gw[antes.provider];
    if (!g) return { situacao: 'sem_gateway', ...base };
    const charge = await g.client.findByReference(orderId, antes);
    if (!charge) { await registrarConsulta(orderId, antes.id, antes.provider, origem, actorId, 'nao_encontrado', null); return { situacao: 'nao_encontrado', ...base }; }
    const eventId = (aceitarRevisao ? `painel:${charge.chargeId}:revisao` : `${g.provider}:${charge.chargeId}:${charge.providerStatus}`).slice(0, 200);
    const r = await applyVerifiedCharge(charge, eventId, { aceitarRevisao });
    const depois = await ler();
    const NOMES = { pending: 'pendente', expired: 'expirado', refused: 'recusado', cancelled: 'cancelado', refunded: 'estornado' };
    const situacao = depois.pedido === 'confirmed' && depois.status === 'paid' ? 'confirmado'
      : charge.status === 'paid' ? 'revisao' : NOMES[charge.status] ?? 'pendente';
    await registrarConsulta(orderId, antes.id, antes.provider, origem, actorId, situacao, charge.providerStatus ?? charge.status);
    return { situacao, pedido: depois.pedido, pagamento: depois.status, provedor: antes.provider, gateway: charge.providerStatus ?? charge.status, motivo: r?.reason ?? null };
  }

  /**
   * Painel (lista de pedidos): confere de uma vez os pedidos dos últimos 3 dias ainda aguardando pagamento.
   * No máximo a cada 2 minutos; VizzionPay/OmegaPay ficam de fora (bloqueiam consultas repetidas).
   */
  let lastSweep = 0;
  async function recheckPending({ limit = 15 } = {}) {
    if (Date.now() - lastSweep < 2 * 60_000) return { conferidos: 0, confirmados: [] };
    lastSweep = Date.now();
    const { rows } = await db.query(
      `SELECT o.id, o.order_number::text AS numero FROM sports.orders o
       JOIN LATERAL (SELECT provider, status FROM sports.payments WHERE order_id = o.id ORDER BY created_at DESC LIMIT 1) p ON true
       WHERE o.status = 'awaiting_payment' AND p.status = 'pending' AND p.provider NOT IN ('vizzionpay', 'omegapay')
         AND o.created_at > now() - interval '3 days'
       ORDER BY o.created_at DESC LIMIT $1`, [limit]);
    const confirmados = [];
    for (const o of rows) {
      try { if ((await recheckPayment(o.id, { origem: 'automatico' })).situacao === 'confirmado') confirmados.push(o.numero); }
      catch (error) { log('checkout.pix.conferencia', error?.code ?? 'SEM_CODIGO'); }
    }
    return { conferidos: rows.length, confirmados };
  }

  /** Garante uma cobrança Pix pendente para o pedido (no máximo uma). */
  async function ensurePix(order, buyer) {
    return inTransaction(db, async (tx) => {
      await tx.query('SELECT id FROM sports.orders WHERE id = $1 FOR UPDATE', [order.order_id]);
      const { rows: [current] } = await tx.query(
        "SELECT status FROM sports.payments WHERE order_id = $1 AND status IN ('pending', 'paid') LIMIT 1", [order.order_id]);
      if (current) return { reused: true };
      const g = gatewayFor(order.total_cents);
      if (!g) throw new CheckoutPixError('NO_GATEWAY_FOR_AMOUNT');
      const { rows: lines } = await tx.query(
        // Brindes (preço zero) não vão para o gateway: ele não aceita item sem valor e o total não muda.
        'SELECT sku_snapshot AS id, product_snapshot AS name, quantity, unit_price_cents AS "unitCents" FROM sports.order_items WHERE order_id = $1 AND unit_price_cents > 0 ORDER BY sku_snapshot', [order.order_id]);
      const { rows: [totals] } = await tx.query('SELECT shipping_cents FROM sports.orders WHERE id = $1', [order.order_id]);
      let pix;
      try {
        pix = await g.client.createPix({
          items: lines, shippingCents: totals?.shipping_cents,
          amountCents: order.total_cents, reference: order.order_id,
          description: `Pedido ${order.order_number} ${site.name}`,
          customer: { name: buyer.nome, email: buyer.email, document: buyer.cpf, phone: buyer.telefone },
          address: { street: buyer.rua, number: buyer.numero, complement: buyer.complemento, neighborhood: buyer.bairro, city: buyer.cidade, state: buyer.uf, zipcode: buyer.cep },
          postbackUrl: g.postback,
        });
      } catch (error) {
        if (!error?.retryable) throw error;
        // A cobrança pode ter sido criada mesmo sem resposta: nunca criar outra às cegas.
        const found = await g.client.findByReference(order.order_id).catch(() => null);
        if (!found) throw error;
        pix = { chargeId: found.chargeId, amountCents: found.amountCents, pixCode: null, qrCodeDataUri: null, expiresAt: null };
      }
      if (pix.amountCents !== order.total_cents) throw new CheckoutPixError('AMOUNT_MISMATCH');
      const expires = pix.expiresAt ?? new Date(now().getTime() + 30 * 60_000).toISOString();
      await tx.query(
        `INSERT INTO sports.payments (order_id, provider, provider_charge_id, idempotency_key, amount_cents, status, expires_at, pix_code, pix_qr_data_uri)
         VALUES ($1, $8, $2, $3, $4, 'pending', $5, $6, $7)`,
        [order.order_id, pix.chargeId, randomUUID(), pix.amountCents, expires, pix.pixCode, pix.qrCodeDataUri, g.provider]);
      await setMethod(tx, order.order_id, pix.chargeId, 'pix');
      return { reused: false };
    });
  }

  /**
   * Garante uma sessão de cartão (Stripe) pendente para o pedido (no máximo uma cobrança atual por pedido).
   * O valor é o total gravado no pedido; a Stripe precisa devolver exatamente esse valor em BRL.
   */
  async function ensureCard(order, email) {
    if (!card) throw new CheckoutPixError('NO_CARD_GATEWAY');
    return inTransaction(db, async (tx) => {
      const { rows: [o] } = await tx.query('SELECT id, order_number::text, total_cents FROM sports.orders WHERE id = $1 FOR UPDATE', [order.order_id]);
      const { rows: [current] } = await tx.query(
        "SELECT status FROM sports.payments WHERE order_id = $1 AND status IN ('pending', 'paid') LIMIT 1", [o.id]);
      if (current) return { reused: true };
      if (cardProvider === 'mercadopago') {
        const placeholder = MP_PLACEHOLDER + randomUUID();
        // Mercado Pago: o pagamento só existe quando o cliente envia o cartão. Esta cobrança local reserva o pedido
        // por 30 min e recebe o id real do pagamento aprovado (POST /pedido/:id/cartao/pagar).
        await tx.query(
          `INSERT INTO sports.payments (order_id, provider, provider_charge_id, idempotency_key, amount_cents, status, expires_at)
           VALUES ($1, 'mercadopago', $2, $3, $4, 'pending', $5)`,
          [o.id, placeholder, randomUUID(), o.total_cents, new Date(now().getTime() + 30 * 60_000).toISOString()]);
        await setMethod(tx, o.id, placeholder, 'cartao');
        return { reused: false };
      }
      const { rows: items } = await tx.query(
        'SELECT product_snapshot AS name, size_snapshot AS size, quantity, unit_price_cents FROM sports.order_items WHERE order_id = $1 ORDER BY product_snapshot', [o.id]);
      const s = await card.createSession({ order: o, items, email });
      if (s.amountCents !== o.total_cents || s.currency !== 'BRL') throw new CheckoutPixError('AMOUNT_MISMATCH');
      await tx.query(
        `INSERT INTO sports.payments (order_id, provider, provider_charge_id, idempotency_key, amount_cents, status, expires_at)
         VALUES ($1, 'stripe', $2, $3, $4, 'pending', $5)`, [o.id, s.chargeId, randomUUID(), s.amountCents, s.expiresAt]);
      await setMethod(tx, o.id, s.chargeId, 'cartao');
      return { reused: false };
    });
  }

  const router = express.Router();
  const form = express.urlencoded({ extended: false, limit: '8kb', parameterLimit: 30 });
  // Com nome: contagem no banco, compartilhada entre instâncias (pagamento e finalização). Sem nome: memória (navegação).
  const limiter = (limit, nome) => (nome ? (o) => limitar(nome, o) : rateLimit)({ windowMs: 60_000, limit, standardHeaders: 'draft-8', legacyHeaders: false,
    handler: (_req, res) => res.status(429).type('text').send('Muitas tentativas. Aguarde um minuto.') });
  // Formulários só valem quando enviados pela própria loja.
  const sameOrigin = (req, res, next) => req.get('origin') === origin ? next() : res.status(403).type('text').send('Envie o formulário pela loja.');

  router.post('/carrinho/adicionar', limiter(60), sameOrigin, form, async (req, res, next) => {
    try {
      const slug = text(req.body.slug, 100);
      const [size, ...color] = String(req.body.variante ?? '').split('|');
      const qty = Math.min(MAX_QTY, Math.max(1, Number.parseInt(req.body.quantidade, 10) || 1));
      const { rows: [v] } = await db.query(
        'SELECT sku, unit_price_cents, unlimited_stock, available_quantity FROM sports.checkout_catalog WHERE slug = $1 AND size_label = $2 AND color_label = $3',
        [slug, size, color.join('|')]);
      // Numeração inexistente ou esgotada: volta ao produto (a reserva definitiva acontece ao criar o pedido).
      if (!v || (!v.unlimited_stock && !(Number(v.available_quantity) > 0))) return res.redirect(303, '/produto/' + encodeURIComponent(slug) + '?erro=numeracao');
      const lines = parseCart(readCookie(req, CART));
      lines.set(v.sku, Math.min(MAX_QTY, (lines.get(v.sku) ?? 0) + qty));
      cookie(res, CART, serializeCart(lines), 60 * 60 * 24 * 30);
      // Meta (servidor): mesmo event_id do Pixel no navegador (campo evento_id do formulário). Em segundo plano.
      conversions?.pageEvent(req, { name: 'AddToCart', eventId: eventIdFrom(req.body.evento_id, 'cart'), url: `${origin}/produto/${encodeURIComponent(slug)}`,
        custom: { currency: 'BRL', value: (v.unit_price_cents * qty) / 100, content_type: 'product', content_ids: [slug], contents: [{ id: slug, quantity: qty, item_price: v.unit_price_cents / 100 }], num_items: qty } });
      // "Comprar agora": mesmo carrinho validado, direto para a finalização.
      res.redirect(303, req.body.destino === 'finalizar' ? '/finalizar' : '/carrinho');
    } catch (error) { next(error); }
  });

  router.post('/carrinho/atualizar', limiter(60), sameOrigin, form, (req, res) => {
    const lines = parseCart(readCookie(req, CART));
    const sku = String(req.body.sku ?? '');
    const qty = Number.parseInt(req.body.quantidade, 10);
    if (lines.has(sku)) {
      if (!qty || qty < 1) lines.delete(sku); else lines.set(sku, Math.min(MAX_QTY, qty));
    }
    cookie(res, CART, serializeCart(lines), 60 * 60 * 24 * 30);
    res.redirect(303, '/carrinho');
  });

  const steps = (current) => '<ol class="checkout-steps" aria-label="Etapas da compra">' +
    ['Carrinho', 'Dados', 'Entrega', 'Pagamento', 'Confirmação'].map((label, i) =>
      `<li data-label="${label}"${i < current ? ' class="is-done"' : ''}${i === current ? ' aria-current="step"' : ''}><span class="sr-only">${label}</span></li>`).join('') + '</ol>';
  const safe = '<ul class="summary-safe">' +
    `<li>${icon('lock', 16)} ${card ? 'Pix ou cartão, com confirmação do pagamento' : 'Pagamento via Pix, confirmado pelo banco'}</li>` +
    `<li>${icon('shield', 16)} Preços e frete conferidos pela loja antes da cobrança</li>` +
    `<li>${icon('swap', 16)} <span>Troca de numeração conforme a <a href="/trocas-e-devolucoes">política de trocas</a></span></li></ul>` +
    paymentBadges({ card, className: 'pay-badges--sm' });
  /** Linhas de brinde (preço zero) e avisos de "quanto falta" para ganhar um benefício. */
  // Brinde: linha a R$ 0,00 (o pedido grava o item com preço zero; sports.apply_order_campaigns).
  const giftLines = (benefits) => (benefits?.gifts ?? []).map((g) =>
    `<li class="gift-line"><span>${icon('box', 14)} <b>Brinde:</b> ${esc(g.product_name)} <small>${g.size ? esc(g.size) + ' · ' : ''}1× · ${esc(g.campaign)}</small></span><b>R$ 0,00</b></li>`).join('');
  // "Quanto falta" das outras promoções (a principal aparece em destaque no topo do carrinho). Texto de admin-web/regra-promocao.mjs.
  const hintsBox = (benefits) => {
    const list = (benefits?.hints ?? []).filter((h) => !h.featured && faltaTexto(h, brl)).slice(0, 2);
    if (!list.length) return '';
    return '<ul class="benefit-hints">' + list.map((h) => `<li>${icon('tag', 16)} <span>${esc(faltaTexto(h, brl))} <small>(${esc(h.campaign)})</small></span></li>`).join('') + '</ul>';
  };
  /** Promoção principal no topo do carrinho: "Falta 1 item para ganhar a Society" com barra, ou o brinde já ganho. */
  const promoProgress = (benefits) => {
    const won = (benefits?.gifts ?? []).find((g) => g.featured);
    if (won) return `<div class="promo-progress is-done" role="status" data-gift-won="${esc(won.sku)}">${icon('check', 20)}<p><b>Você ganhou ${esc(won.gift || won.product_name)}!</b> <span>Já está no seu carrinho por R$ 0,00.</span></p></div>`;
    const h = (benefits?.hints ?? []).find((x) => x.featured && faltaTexto(x, brl));
    if (!h) return '';
    return `<div class="promo-progress" role="status">${icon('gift', 20)}<p><b>${esc(faltaTexto(h, brl))}</b> <span>O brinde entra sozinho no carrinho, por R$ 0,00.</span></p>` +
      `<progress max="100" value="${progresso(h)}" aria-label="Progresso até o brinde">${progresso(h)}%</progress></div>`;
  };
  /** Total = produtos − desconto da campanha − cupom + frete (o mesmo cálculo que o banco faz no pedido). */
  const summary = (items, subtotal, option = null, coupon = null, extra = '', benefits = noBenefits()) => {
    const campaign = benefits?.discount_cents ?? 0;
    return '<aside class="checkout-summary"><h2>Resumo do pedido</h2><ul class="summary-lines">' +
    items.map((i) => `<li><span>${esc(i.product_name)} <small>${variante(i.size_label)}${i.quantity}×</small></span><b>${esc(brl(i.unit_price_cents * i.quantity))}</b></li>`).join('') +
    giftLines(benefits) +
    `</ul><dl class="totals"><div><dt>Subtotal</dt><dd>${esc(brl(subtotal))}</dd></div>` +
    (campaign ? `<div class="discount"><dt>${esc(benefits.discount?.campaign ?? 'Promoção')}</dt><dd>− ${esc(brl(campaign))}</dd></div>` : '') +
    (coupon?.discount ? `<div class="discount"><dt>Cupom ${esc(coupon.code)}</dt><dd>− ${esc(brl(coupon.discount))}</dd></div>` : '') +
    `${option ? `<div><dt data-shipping-name>${esc(option.name)}</dt><dd data-shipping-price>${esc(price(option.cents))}</dd></div>` : `<div><dt>Frete</dt><dd>${esc(shipping.map((o) => price(o.cents)).join(' ou '))}</dd></div>`}` +
    `<div class="total"><dt>Total${option ? '' : ' sem frete'}</dt><dd${option ? ' data-checkout-total' : ''}>${esc(brl(subtotal - campaign - (coupon?.discount ?? 0) + (option?.cents ?? 0)))}</dd></div></dl>` +
    (campaign || coupon?.discount ? `<p class="summary-saving">${icon('tag', 16)} Você economiza <b>${esc(brl(campaign + (coupon?.discount ?? 0)))}</b> nesta compra</p>` : '') +
    hintsBox(benefits) +
    (option ? '' : `<p class="muted">${shipping.map((o) => `${esc(o.name)}: entrega em ${esc(o.prazo)}${o.cents ? ' (' + esc(brl(o.cents)) + ')' : ''}`).join('. ')}. Escolha na finalização.</p>`) + extra + safe + '</aside>';
  };

  router.get('/carrinho', async (req, res, next) => {
    try {
      const { items, subtotal, missing, benefits } = await priced(parseCart(readCookie(req, CART)));
      const saved = items.length ? await savedCouponFor(req, res, subtotal - (benefits.discount_cents ?? 0)) : {};
      const savedNote = saved.coupon ? `<p class="coupon-saved is-ok">${icon('tag', 16)} <span>Cupom <b>${esc(saved.coupon.code)}</b> aplicado ✅</span></p>`
        : saved.hint ? `<p class="coupon-saved">${icon('tag', 16)} <span>${esc(saved.hint)}</span></p>` : '';
      const giftCards = (benefits.gifts ?? []).map((g) =>
        `<article class="cart-line cart-line--gift"><span class="cart-thumb" aria-hidden="true">${thumb({ storage_key: g.storage_key, alt_text: '' })}</span><div><p class="gift-flag">${icon('box', 14)} Brinde da promoção ${esc(g.campaign)}</p><strong>${esc(g.product_name)}</strong>` +
        `<p class="muted">${g.size ? 'Tamanho ' + esc(g.size) + ' · ' : ''}${esc(g.color ?? '')} · 1 unidade</p><p class="price"><b>R$ 0,00</b> <small class="gift-free">Brinde</small></p></div>` +
        '<div class="cart-line-actions"><small class="muted">Incluído automaticamente enquanto a compra cumprir a condição.</small></div></article>').join('');
      const social = items.length ? await proof().catch(() => '') : '';
      const body = !items.length
        ? `<section class="wrap block"><div class="empty">${icon('bag', 40)}<h1 class="page-title">Seu carrinho está vazio</h1><p>Escolha sua chuteira por tipo de campo, marca ou numeração.</p><p><a class="button button--primary button--lg" href="/catalogo">Ver chuteiras ${icon('arrow')}</a></p></div></section>`
        : '<section class="wrap block checkout-page">' + steps(0) +
          `<div class="checkout-head"><h1 class="page-title">Seu carrinho <small class="muted">(${items.reduce((n, i) => n + i.quantity, 0)})</small></h1><a class="continue" href="/catalogo">${icon('back', 18)} Continuar comprando</a></div>` +
          (missing ? '<p class="notice">Algum item saiu do catálogo e foi removido do carrinho.</p>' : '') +
          '<div class="checkout-grid"><div class="cart-lines">' + promoProgress(benefits) + items.map((i) =>
            `<article class="cart-line"><a class="cart-thumb" href="/produto/${esc(i.slug)}" tabindex="-1" aria-hidden="true">${thumb({ storage_key: i.storage_key, alt_text: '' })}</a><div><a href="/produto/${esc(i.slug)}"><strong>${esc(i.product_name)}</strong></a>` +
            `<p class="muted">${esc([rotuloVariacao(i.size_label), i.color_label === 'Única' ? '' : i.color_label].filter(Boolean).join(' · ') || '1 unidade')}</p><p class="price"><b>${esc(brl(i.unit_price_cents * i.quantity))}</b>${i.quantity > 1 ? ` <small class="muted">${i.quantity} × ${esc(brl(i.unit_price_cents))}</small>` : ''}</p></div>` +
            '<div class="cart-line-actions">' +
            `<form method="post" action="/carrinho/atualizar" class="qty-form"><input type="hidden" name="sku" value="${esc(i.sku)}">` +
            `<span class="stepper"><button type="button" class="icon-btn" data-step="-1" aria-label="Diminuir quantidade">${icon('minus', 16)}</button>` +
            `<input type="number" name="quantidade" min="0" max="${MAX_QTY}" value="${i.quantity}" inputmode="numeric" aria-label="Quantidade de ${esc(i.product_name)}">` +
            `<button type="button" class="icon-btn" data-step="1" aria-label="Aumentar quantidade">${icon('plus', 16)}</button></span>` +
            '<noscript><button class="button button--ghost">Atualizar</button></noscript></form>' +
            `<form method="post" action="/carrinho/atualizar" class="remove-form"><input type="hidden" name="sku" value="${esc(i.sku)}"><input type="hidden" name="quantidade" value="0"><button class="link-button">Remover</button></form></div></article>`).join('') +
          giftCards + '</div>' + summary(items, subtotal, null, saved.coupon ?? null,
            savedNote + shippingCalcBox({ origem: 'carrinho' }) + `<p class="checkout-actions"><a class="button button--buy button--lg" href="/finalizar">Finalizar compra ${icon('arrow')}</a></p>` +
            social, benefits) + '</div></section>' +
          // Barra fixa do celular (ui.js mostra quando o botão do resumo sai da tela; sem JS fica oculta).
          `<div class="buybar cartbar" data-cartbar hidden><div class="wrap"><span><small data-cartbar-label>Total</small><b data-cartbar-total></b></span><a class="button button--buy" href="/finalizar">Finalizar compra ${icon('arrow')}</a></div></div>`;
      render(res, { title: 'Carrinho', description: `Seu carrinho na ${site.name}.`, body, robots: 'noindex' });
    } catch (error) { next(error); }
  });

  // Validade da cotação: fixada quando o formulário é aberto, para que reenviar o mesmo
  // formulário (duplo clique, botão voltar) gere exatamente a mesma tentativa e o mesmo pedido.
  // Usa o relógio real (o banco confere com clock_timestamp()).
  const freshValidity = () => new Date(Math.floor(Date.now() / 1000) * 1000 + 25 * 60_000).toISOString();
  const keptValidity = (value) => {
    const ms = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.000Z$/.test(value) ? Date.parse(value) : NaN;
    return ms > Date.now() + 15_000 && ms <= Date.now() + 30 * 60_000 ? value : null;
  };
  const field = (name, label, b, extra = '') => `<label>${label}<input name="${name}" value="${esc(b?.[name] ?? '')}" ${extra}></label>`;
  function checkoutForm(res, { items, subtotal, buyer = {}, errors = [], attempt, validity = freshValidity(), coupon = null, couponsOn = false, benefits = noBenefits(), couponHint = '', social = '', eventId = '', remind = false, bump = null }) {
    const chosen = shipping.find((o) => o.id === buyer.frete) ?? shipping[0];
    const discount = (coupon?.discount ?? 0) + (benefits?.discount_cents ?? 0);
    render(res, {
      title: 'Finalizar compra', description: card ? 'Dados para entrega e pagamento via Pix ou cartão.' : 'Dados para entrega e pagamento via Pix.',
      minimal: true, robots: 'noindex',
      // Início de checkout medido na abertura desta página (vale para o carrinho e para "Comprar agora").
      analyticsEvent: errors.length ? null : { name: 'begin_checkout', payload: { currency: 'BRL', value: Math.max(0, subtotal - discount) / 100, ...(eventId ? { event_id: eventId } : {}) } },
      body: '<section class="wrap block checkout-page checkout-page--min">' + steps(1) +
        `<div class="checkout-head"><h1 class="page-title">Finalizar compra</h1><a class="continue" href="/carrinho">${icon('back', 18)} Voltar ao carrinho</a></div>` +
        (errors.length ? `<div class="notice notice--error" role="alert"><strong>Confira os dados:</strong><ul>${errors.map((e) => `<li>${esc(e)}</li>`).join('')}</ul></div>` : '') +
        `<div class="checkout-grid checkout-grid--finalizar"><form method="post" action="/finalizar" class="checkout-form" data-subtotal="${subtotal - discount}">` +
        `<input type="hidden" name="tentativa" value="${esc(attempt)}"><input type="hidden" name="validade" value="${esc(validity)}">` +
        // Enter num campo envia o pedido (primeiro botão do formulário), não o "Aplicar" do cupom.
        (couponsOn ? `<button class="sr-only" tabindex="-1" aria-hidden="true">${card ? 'Finalizar pedido' : 'Gerar Pix'}</button>` : '') +
        '<fieldset><legend><span class="step-n">1</span>Seus dados</legend>' +
        field('nome', 'Nome completo', buyer, 'required maxlength="120" autocomplete="name"').replace('<label>', '<label class="wide">') +
        field('email', 'E-mail', buyer, 'type="email" required maxlength="160" autocomplete="email"') +
        field('telefone', 'Celular com DDD', buyer, 'type="tel" required maxlength="20" autocomplete="tel-national" inputmode="tel"') +
        field('cpf', 'CPF', buyer, 'required maxlength="14" inputmode="numeric"') + '</fieldset>' +
        '<fieldset><legend><span class="step-n">2</span>Endereço de entrega</legend>' +
        field('cep', 'CEP', buyer, 'placeholder="Digite o CEP e o endereço se preenche" required maxlength="9" inputmode="numeric" autocomplete="postal-code"') +
        field('rua', 'Rua', buyer, 'required maxlength="160" autocomplete="address-line1"').replace('<label>', '<label class="wide">') +
        field('numero', 'Número', buyer, 'required maxlength="20"') +
        field('complemento', 'Complemento (opcional)', buyer, 'maxlength="80" autocomplete="address-line2"') +
        field('bairro', 'Bairro', buyer, 'required maxlength="80"') +
        field('cidade', 'Cidade', buyer, 'required maxlength="80" autocomplete="address-level2"') +
        `<label>Estado<select name="uf" required><option value="">Escolha</option>${UFS.map((u) => `<option${buyer.uf === u ? ' selected' : ''}>${u}</option>`).join('')}</select></label></fieldset>` +
        '<fieldset class="shipping-choice"><legend><span class="step-n">3</span>Entrega</legend>' + carrierNote(shipping) + shipping.map((o) =>
          `<label class="check"><input type="radio" name="frete" value="${esc(o.id)}" data-cents="${o.cents}" data-name="${esc(o.name)}"${(buyer.frete ?? shipping[0].id) === o.id ? ' checked' : ''} required><span><strong>${esc(o.name)}</strong> — ${esc(price(o.cents))} · ${esc(o.prazo)}<br><small class="ship-eta">${esc(deliveryWindow(o, now()).texto)} pagando hoje</small><br><small>Total: ${esc(brl(subtotal - discount + o.cents))}</small></span></label>`).join('') + '</fieldset>' +
        childFields(buyer, bump && !items.some((i) => i.sku === bump.sku) ? bump : null) +
        (couponsOn ? couponField(coupon, couponHint) : '') +
        (card
          ? '<fieldset class="pay-choice"><legend><span class="step-n">4</span>Pagamento</legend>' +
            `<label class="check pay-option"><input type="radio" name="pagamento" value="pix"${buyer.pagamento !== 'cartao' ? ' checked' : ''} required>${icon('pix')}<span><strong>Pix</strong><br><small class="muted">O QR Code aparece na próxima tela. O pedido é confirmado assim que o banco aprovar o pagamento.</small></span></label>` +
            `<label class="check pay-option"><input type="radio" name="pagamento" value="cartao"${buyer.pagamento === 'cartao' ? ' checked' : ''}>${icon('lock')}<span><strong>Cartão de crédito</strong><br><small class="muted">Na próxima tela, em ambiente seguro ${cardProvider === 'mercadopago' ? `do Mercado Pago. À vista ou em até ${installments?.max ?? 12}x` : 'da Stripe. O valor é o total do pedido'}.</small></span></label></fieldset>`
          : `<fieldset><legend><span class="step-n">4</span>Pagamento</legend><div class="pay-option">${icon('pix')}<p><strong>Pix</strong><br><small class="muted">O QR Code aparece na próxima tela. O pedido é confirmado assim que o banco aprovar o pagamento.</small></p></div></fieldset>`) +
        (remind ? `<label class="check check--lembrete"><input type="checkbox" name="lembrete" data-lembrete${buyer.lembrete ? ' checked' : ''}><span>Se eu não terminar agora, pode me lembrar deste carrinho pelo WhatsApp ou e-mail. <small class="muted">Guardamos nome, contato e itens por até 30 dias; desmarque para apagar.</small></span></label>` : '') +
        `<label class="check"><input type="checkbox" name="aceite"${buyer.aceite ? ' checked' : ''} required><span>Li e aceito os <a href="/termos" target="_blank">Termos de Uso</a> e a <a href="/trocas-e-devolucoes" target="_blank">Política de Trocas</a>.</span></label>` +
        '<p class="muted">Seus dados são usados para entrega, emissão da cobrança e atendimento, conforme a <a href="/privacidade" target="_blank">Política de Privacidade</a>.</p>' +
        `<p class="pay-total">Total a pagar <strong data-checkout-total>${esc(brl(subtotal - discount + chosen.cents))}</strong></p>` +
        `<button class="button button--primary button--lg">${icon('lock', 18)} ${card ? 'Finalizar pedido' : 'Gerar Pix e finalizar'}</button></form>` + summary(items, subtotal, chosen, coupon?.discount ? coupon : null, social, benefits) + '</div></section>',
    }, errors.length ? 422 : 200);
  }
  /**
   * Etiquetas com o nome da criança (order bump) e o campo opcional do nome. A caixa só aparece com o produto
   * publicado e com preço; o valor exibido é informativo (o servidor soma o item e recalcula o total no pedido).
   */
  const childFields = (buyer, bump) => '<fieldset class="order-bump"><legend>Para a criança</legend>' +
    (bump ? `<label class="check bump-option"><input type="checkbox" name="etiquetas" data-bump data-cents="${bump.unit_price_cents}"${buyer.etiquetas ? ' checked' : ''}>` +
      `<span><strong>${esc(bump.product_name)}</strong> <b class="bump-price">+ ${esc(brl(bump.unit_price_cents))}</b><br><small class="muted">Etiquetas com o nome da criança para identificar o material.</small></span></label>` : '') +
    `<label>Nome da criança <small class="muted">(opcional${bump ? '; obrigatório com as etiquetas' : ''})</small><input name="crianca" value="${esc(buyer.crianca ?? '')}" maxlength="60" autocomplete="off" spellcheck="false"${buyer.etiquetas ? ' required' : ''}></label>` +
    '<p class="muted">Usado só para separar o pedido e imprimir as etiquetas.</p></fieldset>';
  // "Aplicar" e "Remover" recarregam a tela sem criar pedido (formnovalidate: não exige o resto do formulário).
  const couponField = (coupon, hint = '') => '<fieldset class="coupon-field"><legend>Cupom de desconto</legend>' +
    (hint && !coupon?.discount ? `<p class="coupon-saved">${icon('tag', 16)} <span>${esc(hint)}</span></p>` : '') +
    (coupon?.discount
      ? `<p class="coupon-ok">Cupom <strong>${esc(coupon.code)}</strong> aplicado: − ${esc(brl(coupon.discount))} nos produtos.</p><input type="hidden" name="cupom" value="${esc(coupon.code)}">` +
        '<button class="link-button" name="acao" value="remover_cupom" formnovalidate>Remover cupom</button>'
      : '<div class="coupon-row"><label>Código do cupom<input name="cupom" maxlength="30" autocomplete="off" autocapitalize="characters" spellcheck="false" value="' + esc(coupon?.code ?? '') + '"' +
        (coupon?.error ? ' aria-invalid="true" aria-describedby="cupom-erro"' : '') + '></label>' +
        '<button class="button button--ghost" name="acao" value="cupom" formnovalidate>Aplicar</button></div>' +
        (coupon?.error ? `<p class="field-error" id="cupom-erro" role="alert">${esc(coupon.error)}</p>` : '')) +
    '</fieldset>';

  // CEP → endereço, consultado pelo servidor (o navegador não fala com terceiros). Só preenche campos vazios.
  /** Endereço do CEP (ViaCEP): { endereco } | { inexistente: true } | { falha: true }. */
  async function lookupCep(cep) {
    try {
      const r = await fetchImpl(`https://viacep.com.br/ws/${cep}/json/`, { headers: { Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(4000) });
      if (r.status === 400) return { inexistente: true };
      const d = r.ok ? await r.json() : null;
      if (!d) return { falha: true };
      if (d.erro) return { inexistente: true };
      const uf = String(d.uf ?? '').toUpperCase();
      return { endereco: { rua: text(d.logradouro, 160), bairro: text(d.bairro, 80), cidade: text(d.localidade, 80), uf: UFS.includes(uf) ? uf : '' } };
    } catch { return { falha: true }; }
  }
  router.get('/cep/:cep', limiter(30), async (req, res) => {
    const cep = digits(req.params.cep);
    if (cep.length !== 8) return res.status(400).json({ erro: true });
    const found = await lookupCep(cep);
    if (found.inexistente) return res.status(404).json({ erro: true });
    if (found.falha) return res.status(502).json({ erro: true });
    res.set('Cache-Control', 'public, max-age=86400').json(found.endereco);
  });

  /**
   * Cotação pública de entrega (página de produto e carrinho), sem login e sem endereço completo.
   *   GET /frete/cotacao?cep=00000-000&slug=…&variante=40|Preto&quantidade=1   (produto; variante opcional)
   *   GET /frete/cotacao?cep=00000-000&origem=carrinho                          (itens reais do carrinho)
   * Só leitura: não cria pedido, cobrança, reserva nem envio, e não grava cookie. Preço e prazo vêm da mesma
   * tabela que a finalização usa (server/frete.mjs).
   */
  router.get('/frete/cotacao', limiter(30), async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const fail = (status, erro, mensagem) => res.status(status).json({ erro, mensagem });
    try {
      const cep = validCep(typeof req.query.cep === 'string' ? req.query.cep : '');
      if (!cep) return fail(400, 'cep', 'Digite um CEP com 8 números.');
      let items;
      if (req.query.origem === 'carrinho') {
        ({ items } = await priced(parseCart(readCookie(req, CART))));
        if (!items.length) return fail(409, 'itens', 'Seu carrinho está vazio.');
      } else {
        const slug = text(req.query.slug, 100);
        const quantity = Number.parseInt(req.query.quantidade ?? '1', 10);
        if (!slug) return fail(400, 'itens', 'Produto não informado.');
        if (!(quantity >= 1 && quantity <= MAX_QTY)) return fail(400, 'itens', `Escolha de 1 a ${MAX_QTY} unidades.`);
        const variante = typeof req.query.variante === 'string' ? req.query.variante.slice(0, 200) : '';
        const [size, ...color] = variante.split('|');
        const { rows } = await db.query(
          `SELECT sku, size_label, unlimited_stock, available_quantity FROM sports.checkout_catalog
            WHERE slug = $1 AND ($2 = '' OR (size_label = $2 AND color_label = $3))`, [slug, variante ? size : '', color.join('|')]);
        const open = rows.filter((v) => v.unlimited_stock || Number(v.available_quantity) > 0);
        if (!rows.length) return fail(404, 'itens', variante ? 'Esta numeração não está mais à venda.' : 'Produto não encontrado.');
        if (!open.length) return fail(409, 'itens', variante ? 'Esta numeração está sem estoque.' : 'Este produto está sem estoque.');
        items = [{ sku: variante ? open[0].sku : null, size_label: variante ? open[0].size_label : null, quantity }];
      }
      const quote = quoteShipping({ cep, items, options: shipping, now: now() });
      if (quote.error) return fail(400, quote.error, 'Não foi possível calcular a entrega.');
      const found = await lookupCep(cep);
      if (found.inexistente) return fail(404, 'cep', 'CEP não encontrado. Confira os números.');
      res.json({
        ...quote,
        local: found.endereco?.cidade ? { cidade: found.endereco.cidade, uf: found.endereco.uf } : null,
        itens: items.map((i) => ({ sku: i.sku, numeracao: i.size_label, quantidade: i.quantity })),
      });
    } catch (error) { next(error); }
  });

  /**
   * "Pode me lembrar deste carrinho" (migração 057). O navegador manda nome, e-mail e celular quando o cliente marca
   * a opção; desmarcar apaga. Itens e preços vêm do carrinho no servidor, nunca do navegador.
   */
  router.post('/finalizar/lembrete', limiter(30, 'lembrete'), sameOrigin, express.json({ limit: '2kb' }), async (req, res, next) => {
    try {
      if (!(await draftsReady())) return res.status(204).end();
      const hash = scopeHash(scopeOf(req, res));
      if (req.body?.lembrete !== true) {
        await db.query('DELETE FROM sports.checkout_drafts WHERE scope_hash = $1 AND order_id IS NULL', [hash]);
        return res.status(204).end();
      }
      let tel = String(req.body.telefone ?? '').replace(/\D/g, '').slice(0, 13);
      if ((tel.length === 12 || tel.length === 13) && tel.startsWith('55')) tel = tel.slice(2);
      if (tel.length !== 10 && tel.length !== 11) return res.status(422).json({ ok: false, motivo: 'telefone' });
      const email = String(req.body.email ?? '').trim().toLowerCase().slice(0, 160);
      const nome = String(req.body.nome ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
      const lines = parseCart(readCookie(req, CART));
      const { items, subtotal } = await priced(lines);
      if (!items.length) return res.status(204).end();
      const resumo = items.map((i) => ({ produto: i.product_name, tamanho: i.size_label, quantidade: i.quantity, preco: i.unit_price_cents }));
      await db.query("DELETE FROM sports.checkout_drafts WHERE updated_at < now() - interval '30 days'");
      await db.query(
        `INSERT INTO sports.checkout_drafts (scope_hash, buyer_name, buyer_email, buyer_phone, cart, items, subtotal_cents)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
         ON CONFLICT (scope_hash) DO UPDATE SET buyer_name = excluded.buyer_name, buyer_email = excluded.buyer_email,
           buyer_phone = excluded.buyer_phone, cart = excluded.cart, items = excluded.items, subtotal_cents = excluded.subtotal_cents,
           updated_at = now(), order_id = NULL,
           -- Carrinho novo depois de um pedido: volta a ser um contato em aberto.
           contacted_at = CASE WHEN sports.checkout_drafts.order_id IS NULL THEN sports.checkout_drafts.contacted_at END,
           created_at = CASE WHEN sports.checkout_drafts.order_id IS NULL THEN sports.checkout_drafts.created_at ELSE now() END`,
        [hash, nome, /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ? email : '', tel, serializeCart(lines), JSON.stringify(resumo), subtotal]);
      res.status(204).end();
    } catch (error) { next(error); }
  });

  /** Link do WhatsApp/e-mail da recuperação: refaz o carrinho (e o cupom, se veio no link) e abre o carrinho. */
  router.get('/carrinho/recuperar/:id', limiter(30, 'recuperar'), async (req, res, next) => {
    try {
      if (!UUID.test(req.params.id) || !(await draftsReady())) return res.redirect(303, '/carrinho');
      const { rows: [d] } = await db.query('SELECT cart FROM sports.checkout_drafts WHERE id = $1', [req.params.id.toLowerCase()]);
      const lines = parseCart(d?.cart);
      if (lines.size) {
        // Junta com o que já estiver no carrinho deste navegador.
        const atual = parseCart(readCookie(req, CART));
        for (const [sku, q] of lines) atual.set(sku, Math.min(MAX_QTY, Math.max(q, atual.get(sku) ?? 0)));
        cookie(res, CART, serializeCart(atual), 60 * 60 * 24 * 30);
      }
      const code = couponCode(req.query.cupom);
      if (code.length >= 3 && await couponsReady()) saveCoupon(req, res, code);
      res.redirect(303, '/carrinho');
    } catch (error) { next(error); }
  });

  router.get('/finalizar', async (req, res, next) => {
    try {
      scopeOf(req, res);
      const { items, subtotal, benefits } = await priced(parseCart(readCookie(req, CART)));
      if (!items.length) return res.redirect(303, '/carrinho');
      const saved = await savedCouponFor(req, res, subtotal - (benefits.discount_cents ?? 0));
      const eventId = conversions ? eventIdFrom(null, 'ini') : '';
      if (conversions) {
        const value = Math.max(0, subtotal - (benefits.discount_cents ?? 0) - (saved.coupon?.discount ?? 0)) / 100;
        conversions.pageEvent(req, { name: 'InitiateCheckout', eventId, url: origin + '/finalizar', custom: { currency: 'BRL', value, content_type: 'product',
          content_ids: [...new Set(items.map((i) => i.slug))], contents: items.map((i) => ({ id: i.slug, quantity: i.quantity, item_price: i.unit_price_cents / 100 })),
          num_items: items.reduce((n, i) => n + i.quantity, 0) } });
      }
      checkoutForm(res, { items, subtotal, benefits, bump: await orderBump(), attempt: randomUUID(), couponsOn: await couponsReady(), coupon: saved.coupon ?? null, couponHint: saved.hint ?? '', social: await proof().catch(() => ''), eventId, remind: await draftsReady() });
    } catch (error) { next(error); }
  });

  /** Mesmos benefícios que o cliente viu? (desconto da campanha e SKUs dos brindes) */
  const sameBenefits = (quoted, applied) => (quoted?.discount_cents ?? 0) === (applied?.discount_cents ?? 0) &&
    JSON.stringify((quoted?.gifts ?? []).map((g) => g.sku).sort()) === JSON.stringify([...(applied?.gifts ?? [])].sort());

  router.post('/finalizar', limiter(10, 'finalizar'), sameOrigin, form, async (req, res, next) => {
    try {
      const scope = scopeOf(req, res);
      const cartLines = parseCart(readCookie(req, CART));
      const shown = await priced(cartLines);
      if (!shown.items.length) return res.redirect(303, '/carrinho');
      // Etiquetas marcadas: entram como item do pedido, com preço e estoque conferidos como qualquer outro.
      const bump = await orderBump();
      const orderLines = withBump(cartLines, bump, req.body.etiquetas === 'on');
      const { items, subtotal, benefits } = orderLines === cartLines ? shown : await priced(orderLines);
      let attempt = UUID.test(req.body.tentativa ?? '') ? req.body.tentativa.toLowerCase() : randomUUID();
      let validity = keptValidity(req.body.validade);
      if (!validity) { validity = freshValidity(); attempt = randomUUID(); }
      const { buyer, errors } = parseBuyer(req.body);
      const option = shipping.find((o) => o.id === req.body.frete);
      buyer.frete = option?.id;
      const byCard = Boolean(card) && req.body.pagamento === 'cartao';
      buyer.pagamento = byCard ? 'cartao' : 'pix';
      const couponsOn = await couponsReady();
      const action = req.body.acao;
      // O cupom vale sobre o valor dos produtos já com o desconto da campanha (mesma regra do banco).
      const campaignCents = benefits.discount_cents ?? 0;
      let coupon = couponsOn && action !== 'remover_cupom' ? await quoteCoupon(couponCode(req.body.cupom), subtotal - campaignCents, buyer) : null;
      // Cupom guardado no navegador (pop-up): entra quando o campo veio vazio e ele vale para esta compra.
      let couponHint = '';
      if (couponsOn && !coupon && action !== 'remover_cupom' && action !== 'cupom') {
        const saved = await savedCouponFor(req, res, subtotal - campaignCents, buyer);
        coupon = saved.coupon ?? null; couponHint = saved.hint ?? '';
      }
      if (action === 'remover_cupom') forgetCoupon(req, res);
      else if (action === 'cupom' && coupon?.discount) saveCoupon(req, res, coupon.code);
      const remind = await draftsReady();
      buyer.lembrete = req.body.lembrete === 'on';
      const again = (extra) => checkoutForm(res, { items: shown.items, subtotal: shown.subtotal, benefits: shown.benefits, bump, buyer: { ...buyer, cpf: '' }, couponsOn, couponHint, remind, ...extra });
      if (action === 'cupom' || action === 'remover_cupom') {
        // Só atualiza a tela; nova tentativa para o pedido refletir o cupom escolhido.
        return again({ attempt: randomUUID(), coupon });
      }
      if (coupon?.error) errors.push(coupon.error + ' Remova o cupom ou use outro.');
      const discount = (coupon?.discount ?? 0) + campaignCents;
      if (!option) errors.push('Escolha o tipo de entrega.');
      else if (!byCard && !gatewayFor(subtotal - discount + option.cents)) errors.push(Number.isFinite(pixMaxCents()) && pixMaxCents() > 0
        ? 'No momento o Pix está disponível para pedidos de até ' + brl(pixMaxCents()) + '. Divida a compra em pedidos menores ou fale com o atendimento.'
        : 'O Pix está indisponível no momento. Fale com o atendimento.');
      if (errors.length) return again({ errors, attempt, validity, coupon: coupon?.error ? { code: coupon.code } : coupon });
      const quote = () => ({
        items: items.map((i) => ({ sku: i.sku, quantity: i.quantity, unitPriceCents: i.unit_price_cents })),
        shipping: { offerId: option.id, costCents: option.cents, expiresAt: validity },
      });
      let order;
      for (let tries = 0; !order; tries++) {
        try {
          order = await assembly.assemble({ checkoutScope: scope, attemptId: attempt, acceptedQuote: quote() });
        } catch (error) {
          const retry = error instanceof OrderAssemblyError && ['IDEMPOTENCY_CONFLICT', 'SHIPPING_QUOTE_EXPIRED'].includes(error.code);
          if (!retry || tries) {
            log('checkout.pedido.erro', error?.code ?? 'SEM_CODIGO');
            const message = error.code === 'OUT_OF_STOCK' ? 'Um dos itens acabou. Revise o carrinho.'
              : error.code === 'PRICE_CHANGED' ? 'O preço de um item mudou. Revise o carrinho.' : 'Não foi possível criar o pedido agora. Tente novamente.';
            return again({ errors: [message], attempt: randomUUID(), coupon });
          }
          attempt = randomUUID();
          validity = freshValidity();
        }
      }
      if (await promo.isReady()) {
        // Brindes e desconto de campanha: o banco confere tudo de novo e reserva o estoque do brinde.
        try {
          const { rows: [r] } = await db.query('SELECT sports.apply_order_campaigns($1::uuid) AS r', [order.order_id]);
          order = { ...order, discount_cents: r.r.discount_cents, total_cents: r.r.total_cents };
          if (!sameBenefits(benefits, r.r)) {
            // A promoção mudou entre a tela e o pedido (terminou, começou ou o brinde acabou). O pedido sem
            // cobrança expira sozinho; o cliente confere as novas condições antes de pagar.
            log('checkout.campanha.mudou', order.order_id);
            const fresh = await priced(cartLines);
            return checkoutForm(res, { ...fresh, bump, buyer: { ...buyer, cpf: '' }, couponsOn, remind, attempt: randomUUID(), coupon: coupon?.code ? { code: coupon.code } : null,
              errors: ['As condições da promoção mudaram agora há pouco. Confira o resumo atualizado e finalize de novo.'] });
          }
        } catch (error) {
          log('checkout.campanha.erro', error?.code ?? 'SEM_CODIGO');
          return again({ errors: ['Não foi possível aplicar a promoção agora. Tente novamente.'], attempt: randomUUID(), coupon });
        }
      }
      if (coupon?.discount) {
        // O banco confere o cupom de novo (validade, mínimo, limite de usos) antes de qualquer cobrança.
        try {
          const { rows: [r] } = await perCustomerReady()
            ? await db.query('SELECT sports.apply_order_coupon($1::uuid, $2, sports.chaves_cliente($3, $4, $5)) AS r', [order.order_id, coupon.code, ...buyerKeyArgs(buyer)])
            : await db.query('SELECT sports.apply_order_coupon($1::uuid, $2) AS r', [order.order_id, coupon.code]);
          order = { ...order, discount_cents: r.r.discount_cents, total_cents: r.r.total_cents };
        } catch (error) {
          log('checkout.cupom.erro', error?.code ?? 'SEM_CODIGO');
          if (error?.code === 'P0111' && error?.message === 'ja_usado') {
            return again({ attempt: randomUUID(), coupon: { code: coupon.code, error: couponMessages.ja_usado }, errors: ['O cupom não pôde ser aplicado. Remova-o para continuar.'] });
          }
          // O pedido sem desconto fica sem cobrança e expira sozinho; o cliente refaz com outro cupom.
          return again({ attempt: randomUUID(),
            coupon: { code: coupon.code, error: 'O cupom deixou de valer agora há pouco (limite ou validade).' }, errors: ['O cupom não pôde ser aplicado. Remova-o ou tente outro.'] });
        }
      }
      await db.query(
        `INSERT INTO sports.order_private_details (order_id, buyer_name, buyer_email, buyer_phone, postal_code, street, street_number, complement, neighborhood, city, state, cpf_ciphertext)
         VALUES ($1,$2,$3,$4,$5,$6,$7,nullif($8,''),$9,$10,$11,$12) ON CONFLICT (order_id) DO NOTHING`,
        [order.order_id, buyer.nome, buyer.email, buyer.telefone, buyer.cep, buyer.rua, buyer.numero, buyer.complemento, buyer.bairro, buyer.cidade, buyer.uf,
          cpfKey ? encryptCpf(buyer.cpf, cpfKey) : null]);
      // Nome da criança (migração 063): gravado à parte para não travar a compra num banco ainda sem a coluna.
      if (buyer.crianca) {
        await db.query('UPDATE sports.order_private_details SET child_name = $2 WHERE order_id = $1', [order.order_id, buyer.crianca])
          .catch((error) => log('checkout.crianca.erro', error?.code ?? 'SEM_CODIGO', order.order_id));
      }
      await saveCustomer(order.order_id);
      await linkDraft(scope, order.order_id);
      try {
        // Cartão: a sessão da Stripe é criada aqui, com o total final do pedido (itens, promoções, cupom e frete).
        const cobranca = byCard ? await ensureCard(order, buyer.email) : await ensurePix(order, buyer);
        if (cobranca && !cobranca.reused) avisar({ tipo: 'pagamento', orderId: order.order_id, metodo: byCard ? 'cartao' : 'pix' });
      } catch (error) {
        log(byCard ? 'checkout.cartao.erro' : 'checkout.pix.erro', error?.code ?? error?.type ?? 'SEM_CODIGO', error?.detail || '', order.order_id);
        // O pedido existe; a página dele mostra a situação e permite refazer o pedido.
      }
      await recordAttribution(order.order_id, req);
      if (conversions) await conversions.rememberOrder(order.order_id, req);
      cookie(res, CART, '', 0);
      // Cupom usado neste pedido não volta sozinho na próxima compra.
      if (coupon?.discount) forgetCoupon(req, res);
      res.redirect(303, '/pedido/' + order.order_id);
    } catch (error) { next(error); }
  });

  // Cliente do painel (migração 034): cria ou atualiza o cadastro pelo e-mail do pedido e liga o pedido a ele.
  // Sem a migração, não faz nada; uma falha aqui nunca impede a compra.
  let customerFn = null; let customerFnAt = 0;
  async function saveCustomer(orderId) {
    try {
      if (customerFn === null || (!customerFn && Date.now() - customerFnAt > 60_000)) {
        customerFnAt = Date.now();
        const { rows: [r] } = await db.query("SELECT to_regprocedure('sports.salvar_cliente_do_pedido(uuid)') IS NOT NULL AS ok");
        customerFn = Boolean(r?.ok);
      }
      if (customerFn) await db.query('SELECT sports.salvar_cliente_do_pedido($1)', [orderId]);
    } catch (error) {
      log('checkout.cliente', /^[A-Z0-9_]{1,40}$/.test(error?.code ?? '') ? error.code : 'SEM_CODIGO');
    }
  }

  // VizzionPay e OmegaPay (mesma plataforma) bloqueiam consultas repetidas: só como reserva,
  // se o aviso não chegou em 2 min, e no máximo a cada 2 min.
  const lastCheck = new Map();
  /**
   * Aviso da tela do Pix do Mercado Pago. O nome do recebedor só aparece quando confirmado pela loja
   * (MERCADOPAGO_PIX_RECEBEDOR); nunca é deduzido do QR Code.
   */
  const pixProcessorNotice = () => pixRecipientName
    ? `Seu Pix é processado pelo Mercado Pago. No app do banco, o recebedor pode aparecer como <b>${esc(pixRecipientName)}</b>. Confira o valor antes de pagar.`
    : 'Seu Pix é processado pelo Mercado Pago. Confira o valor antes de pagar.';

  function shouldCheck(pay) {
    if (pay.provider !== 'omegapay' && pay.provider !== 'vizzionpay') return true;
    const t = Date.now(); // relógio real: created_at vem do banco
    if (t - new Date(pay.created_at).getTime() < 2 * 60_000 || t - (lastCheck.get(pay.id) ?? 0) < 2 * 60_000) return false;
    if (lastCheck.size > 5000) lastCheck.clear();
    lastCheck.set(pay.id, t);
    return true;
  }

  async function loadOrder(req, id) {
    if (!UUID.test(id)) return null;
    const scope = readCookie(req, SCOPE);
    if (!UUID.test(scope)) return null;
    const { rows: [o] } = await db.query(
      `SELECT o.id, o.order_number::text, o.status, o.subtotal_cents, o.discount_cents, o.shipping_cents, o.total_cents
       FROM sports.orders o JOIN sports.order_assembly_requests a ON a.order_id = o.id
       WHERE o.id = $1 AND a.checkout_scope = $2`, [id, scope.toLowerCase()]);
    if (!o) return null;
    const merchOn = await promo.isReady();
    const { rows: items } = await db.query(
      `SELECT sku_snapshot AS sku, product_snapshot AS name, size_snapshot AS size, quantity, unit_price_cents, ${merchOn ? 'is_gift' : 'false AS is_gift'}
       FROM sports.order_items WHERE order_id = $1 ORDER BY is_gift, product_snapshot`, [id]);
    const { rows: [pay] } = await db.query(
      'SELECT id, provider, provider_charge_id, status, amount_cents, pix_code, pix_qr_data_uri, expires_at, created_at FROM sports.payments WHERE order_id = $1 ORDER BY created_at DESC LIMIT 1', [id]);
    // Descontos gravados no pedido: campanha (migração 020) e o restante é do cupom.
    const { rows: campaigns } = merchOn
      ? await db.query("SELECT campaign_name, discount_cents FROM sports.order_campaigns WHERE order_id = $1 AND benefit = 'discount'", [id])
      : { rows: [] };
    return { ...o, items, pay, campaigns };
  }

  /**
   * Pós-venda: dados reais do pedido pago para a página de acompanhamento (histórico, envio, rastreio, endereço e fotos).
   * Só é chamado para o navegador dono do pedido (loadOrder confere o cookie do checkout).
   */
  async function afterSale(o) {
    const [history, shipment, events, buyer, products] = await Promise.all([
      db.query('SELECT status, min(created_at) AS at FROM sports.order_history WHERE order_id = $1 GROUP BY status', [o.id]).then((r) => r.rows),
      db.query('SELECT carrier, service_label, tracking_code, shipped_at, estimated_business_days FROM sports.shipments WHERE order_id = $1', [o.id]).then((r) => r.rows[0] ?? null),
      db.query('SELECT description, occurred_at FROM sports.tracking_events WHERE order_id = $1 ORDER BY occurred_at DESC LIMIT 3', [o.id]).then((r) => r.rows),
      db.query('SELECT buyer_name, street, street_number, complement, neighborhood, city, state, postal_code FROM sports.order_private_details WHERE order_id = $1', [o.id]).then((r) => r.rows[0] ?? null),
      db.query(`SELECT DISTINCT ON (p.id) p.slug, p.name, (SELECT im.storage_key FROM sports.product_images im WHERE im.product_id = p.id ORDER BY im.position LIMIT 1) AS storage_key
         FROM sports.order_items i JOIN sports.variants v ON v.id = i.variant_id JOIN sports.products p ON p.id = v.product_id
         WHERE i.order_id = $1 AND i.unit_price_cents > 0 ORDER BY p.id`, [o.id]).then((r) => r.rows),
    ]);
    return { at: Object.fromEntries(history.map((h) => [h.status, h.at])), shipment, events, buyer, products };
  }

  const dayMonth = (d) => new Date(d).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit' });
  // Dias com o calendário da cotação (todos os dias, menos feriados nacionais), a partir da data em São Paulo.
  const deliveryDate = (from, n) => new Date(addDeliveryDays(todayInBrazil(new Date(from)), n) + 'T12:00:00Z');

  /** Página de pós-venda (pedido pago): confirmação, etapas reais, entrega, rastreio, ajuda e próximos passos. */
  function afterSaleView(o, a) {
    const ship = optionByCents(o.shipping_cents);
    const viaCard = CARD_PROVIDERS.has(o.pay?.provider) && !o.pay?.pix_code;
    const paidAt = a.at.confirmed ?? o.pay?.created_at ?? now();
    const sent = ['shipped', 'in_transit', 'delivered'].includes(o.status);
    const delivered = o.status === 'delivered';
    // Etapas: só as datas gravadas no histórico do pedido; nada é estimado como se já tivesse acontecido.
    const stages = [
      ['Pagamento confirmado', 'check', true, paidAt],
      ['Em separação', 'box', o.status !== 'confirmed', a.at.preparing],
      ['Enviado', 'truck', sent, a.at.shipped ?? a.shipment?.shipped_at ?? a.at.in_transit],
      ['Entregue', 'medal', delivered, a.at.delivered],
    ];
    const current = stages.findLastIndex((st) => st[2]);
    const timeline = '<ol class="after-steps" aria-label="Andamento do pedido">' + stages.map(([label, ic, done, at], i) =>
      `<li class="${done ? 'is-done' : ''}${i === current ? ' is-current' : ''}"${i === current ? ' aria-current="step"' : ''}><span class="after-dot">${icon(ic, 18)}</span>` +
      `<span class="after-label">${esc(label)}${done && at ? `<small>${esc(dayMonth(at))}</small>` : ''}</span></li>`).join('') + '</ol>';
    // Previsão: com o envio registrado, prazo da transportadora; antes disso, o prazo do frete escolhido.
    const eta = a.shipment?.shipped_at && a.shipment.estimated_business_days ? deliveryDate(a.shipment.shipped_at, a.shipment.estimated_business_days)
      : ship ? deliveryDate(paidAt, ship.maxDays ?? ship.days) : null;
    const b = a.buyer;
    const address = b ? `${esc(b.street)}, ${esc(b.street_number)}${b.complement ? ' · ' + esc(b.complement) : ''}<br>${esc(b.neighborhood)} · ${esc(b.city)}/${esc(b.state)} · CEP ${esc(b.postal_code.replace(/^(\d{5})(\d{3})$/, '$1-$2'))}` : '';
    const firstName = String(b?.buyer_name ?? '').trim().split(/\s+/)[0] ?? '';
    const tracking = a.shipment?.tracking_code
      ? `<div class="after-card"><h2>${icon('truck', 20)} Rastreio</h2><p class="after-code"><span>${esc(a.shipment.carrier)}${a.shipment.service_label ? ' · ' + esc(a.shipment.service_label) : ''}</span><b>${esc(a.shipment.tracking_code)}</b></p>` +
        (a.events.length ? '<ul class="after-events">' + a.events.map((e) => `<li><time datetime="${esc(new Date(e.occurred_at).toISOString())}">${esc(new Date(e.occurred_at).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' }))}</time> ${esc(e.description)}</li>`).join('') + '</ul>' : '') +
        '<p><a class="link-button" href="/rastrear-pedido">Ver o rastreio completo</a></p></div>'
      : `<div class="after-card"><h2>${icon('truck', 20)} Rastreio</h2><p>Assim que o pedido for postado, o código de rastreio aparece aqui nesta página e em <a href="/rastrear-pedido">Rastrear pedido</a>.</p></div>`;
    const wa = whatsappLink(`Olá! Fiz o pedido nº ${o.order_number} no site da ${site.name} e tenho uma dúvida.`);
    const waPhoto = whatsappLink(`Olá! Recebi meu pedido nº ${o.order_number} da ${site.name}. Segue a foto com a chuteira!`);
    const review = delivered && a.products.length
      ? `<div class="after-card after-card--review"><h2>${icon('star', 20)} Como foi a sua chuteira?</h2><p>Sua avaliação ajuda outros jogadores a escolher a numeração e o modelo. Com o nº do pedido e o e-mail da compra, ela recebe o selo de compra verificada.</p><ul class="after-products">` +
        a.products.map((p) => `<li><span class="cart-thumb" aria-hidden="true">${thumb({ storage_key: p.storage_key, alt_text: '' })}</span><span>${esc(p.name)}</span><a class="button button--ghost" href="/produto/${esc(p.slug)}?pedido=${esc(o.order_number)}#avaliacoes">Avaliar</a></li>`).join('') + '</ul></div>'
      : '';
    return {
      title: delivered ? 'Pedido entregue!' : sent ? 'Seu pedido está a caminho!' : (firstName ? `Obrigado pela compra, ${firstName}!` : 'Obrigado pela compra!'),
      body:
        `<div class="after-hero"><span class="after-badge">${icon('check', 28)}</span><div><h2>${delivered ? 'Entregue' : 'Pagamento confirmado'}</h2>` +
        `<p>${viaCard ? 'Pagamento com cartão aprovado.' : 'Recebemos seu Pix.'} ${delivered ? 'Bom jogo com a chuteira nova!' : sent ? 'Seu pedido já saiu para entrega.' : 'Agora separamos e enviamos seu pedido.'}</p>` +
        `<p class="after-meta"><span>Pedido <b>nº ${esc(o.order_number)}</b></span><span>Total <b>${esc(brl(o.total_cents))}</b></span><span>${viaCard ? icon('card', 14) + ' Cartão' : icon('pix', 14) + ' Pix'}</span></p></div></div>` +
        timeline +
        '<div class="after-grid">' +
        `<div class="after-card"><h2>${icon('clock', 20)} Entrega</h2>` +
        (delivered ? `<p>Entregue${a.at.delivered ? ' em <b>' + esc(dayMonth(a.at.delivered)) + '</b>' : ''}.</p>`
          : eta ? `<p class="after-eta">Previsão: <b>até ${esc(dayMonth(eta))}</b></p><p class="muted">${esc(a.shipment?.shipped_at ? 'Prazo da transportadora a partir da postagem.' : (ship?.name ?? 'Frete') + ': ' + ship.prazo + ' após a confirmação do pagamento.')}</p>` : '') +
        (address ? `<p class="after-address">${address}</p>` : '') + '<p><a href="/entrega">Prazos e envio</a></p></div>' +
        tracking + '</div>' +
        review +
        `<div class="after-card after-card--help"><h2>${icon('chat', 20)} Precisa de ajuda?</h2><ul class="after-links">` +
        (wa ? `<li><a class="button button--primary" href="${esc(wa)}" target="_blank" rel="noopener">${icon('whatsapp', 18)} Falar no WhatsApp</a></li>` : '') +
        `<li><a href="/trocas-e-devolucoes">${icon('swap', 16)} Trocas de numeração e devoluções</a></li><li><a href="/rastrear-pedido">${icon('truck', 16)} Rastrear pedido</a></li></ul>` +
        (delivered && waPhoto ? `<p class="muted">Mande uma foto com a chuteira pelo <a href="${esc(waPhoto)}" target="_blank" rel="noopener">WhatsApp</a>: com a sua autorização, ela pode aparecer em <a href="/clientes">Clientes que receberam</a>.</p>` : '') + '</div>' +
        CANAL_MARCADOR.pedido +
        `<p class="after-continue"><a class="button button--ghost" href="/catalogo">Continuar comprando</a></p>`,
    };
  }

  router.get('/pedido/:id', limiter(60), async (req, res, next) => {
    try {
      let o = await loadOrder(req, req.params.id);
      if (!o) return res.status(404).type('text').send('Pedido não encontrado neste navegador.');
      const g = gw[o.pay?.provider];
      // "Já paguei" recarrega esta página: a consulta ao gateway acontece aqui, no servidor, a cada abertura.
      let gatewayPaid = false;
      if (o.status === 'awaiting_payment' && o.pay?.status === 'pending' && g && shouldCheck(o.pay)) {
        // Não depende só do webhook: consulta o gateway ao abrir a página (VizzionPay/OmegaPay: com intervalo, bloqueiam polling).
        try {
          const charge = await g.client.findByReference(o.id, o.pay);
          if (charge) await applyVerifiedCharge(charge, `${g.provider}:${charge.chargeId}:${charge.providerStatus}`.slice(0, 200));
          gatewayPaid = charge?.status === 'paid';
          o = await loadOrder(req, req.params.id);
        } catch (error) { log('checkout.pix.consulta', error?.code ?? 'SEM_CODIGO'); }
      }
      const paid = o.pay?.status === 'paid' && ['confirmed', 'preparing', 'shipped', 'in_transit', 'delivered'].includes(o.status);
      const pending = o.status === 'awaiting_payment' && o.pay?.status === 'pending' && new Date(o.pay.expires_at) > now();
      const campaignCents = o.campaigns.reduce((s, c) => s + c.discount_cents, 0);
      const couponCents = o.discount_cents - campaignCents;
      const lines = '<ul class="summary-lines">' + o.items.map((i) => i.is_gift
        ? `<li class="gift-line"><span>${icon('box', 14)} ${esc(i.name)} <small>${i.size ? esc(i.size) + ' · ' : ''}${i.quantity}×</small></span><b>Grátis</b></li>`
        : `<li><span>${esc(i.name)} <small>${variante(i.size)}${i.quantity}×</small></span><b>${esc(brl(i.unit_price_cents * i.quantity))}</b></li>`).join('') + '</ul>' +
        `<dl class="totals"><div><dt>Subtotal</dt><dd>${esc(brl(o.subtotal_cents))}</dd></div>` +
        o.campaigns.map((c) => `<div class="discount"><dt>${esc(c.campaign_name)}</dt><dd>− ${esc(brl(c.discount_cents))}</dd></div>`).join('') +
        (couponCents > 0 ? `<div class="discount"><dt>Desconto do cupom</dt><dd>− ${esc(brl(couponCents))}</dd></div>` : '') +
        `<div><dt>${esc(optionByCents(o.shipping_cents)?.name ?? 'Frete')}</dt><dd>${esc(price(o.shipping_cents))}</dd></div><div class="total"><dt>Total</dt><dd>${esc(brl(o.total_cents))}</dd></div></dl>`;
      let main;
      let after = null;
      if (paid) {
        after = afterSaleView(o, await afterSale(o));
        main = after.body;
      } else if (gatewayPaid && o.status === 'awaiting_payment') {
        // O gateway diz "pago", mas o pedido não pôde ser confirmado sozinho (valor divergente, pago após o prazo etc.):
        // o painel já foi avisado. Nunca mandar o cliente pagar de novo nem refazer o pedido.
        main = '<div class="pix-box pix-box--review"><h2>Pagamento em conferência</h2>' +
          '<p>Recebemos a informação do seu pagamento e a loja está conferindo. <b>Não pague de novo.</b> Assim que for confirmado, esta página mostra o pedido aprovado.</p>' +
          (whatsappLink() ? `<p><a class="button button--ghost" href="${esc(whatsappLink(`Olá! Paguei o pedido nº ${o.order_number} e ele está em conferência.`))}" target="_blank" rel="noopener">Falar com o atendimento</a></p>` : '') +
          `<meta http-equiv="refresh" content="30"><p><a class="button button--ghost" href="/pedido/${esc(o.id)}">Atualizar</a></p></div>`;
      } else if (pending && o.pay.provider === 'stripe' && card) {
        // Formulário da Stripe (iframe): o cartão não passa pela loja. A sessão já tem o total deste pedido.
        main = '<div class="pix-box card-box"><h2>Pagamento</h2>' +
          `<p class="card-total"><span>Total do pedido</span><strong>${esc(brl(o.total_cents))}</strong></p>` +
          `<div id="checkout-form" data-stripe-key="${esc(card.publishableKey)}" data-endpoint="/pedido/${esc(o.id)}/cartao"></div>` +
          '<p class="notice notice--error" data-stripe-erro hidden>Não foi possível carregar o pagamento com cartão. Atualize a página ou fale com o atendimento.</p>' +
          `<p class="card-secure">${icon('lock', 14)} Pagamento criptografado e processado pela Stripe. Válido até ${esc(new Date(o.pay.expires_at).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' }))}.</p>` +
          '<script src="https://js.stripe.com/dahlia/stripe.js"></script><script src="/assets/stripe-form.js"></script></div>';
      } else if (pending && mpWaiting(o.pay) && cardProvider === 'mercadopago') {
        // Card Payment Brick do Mercado Pago: os campos do cartão são iframes do Mercado Pago; a loja recebe só o token.
        const { rows: [b] } = await db.query('SELECT buyer_email FROM sports.order_private_details WHERE order_id = $1', [o.id]);
        const max = installments?.max ?? 12;
        const q = installments ? await installments.quote(o.total_cents, { waitMs: 1500 }) : null;
        const parcela = installmentText(q, brl);
        main = '<div class="pix-box card-box"><h2>Pagamento com cartão</h2>' +
          `<p class="card-total"><span>Total do pedido</span><strong>${esc(brl(o.total_cents))}</strong></p>` +
          // Parcelas: o Brick só mostra a escolha depois do número do cartão e do CPF; avisamos antes.
          `<p class="card-installments">${icon('card', 16)} <span>À vista ou em até <b>${esc(parcela || max + 'x')}</b>` +
          (q?.last && !q.last.interestFree && q.last.n > 1 ? ` (total ${esc(brl(q.last.totalCents))}, com juros do cartão)` : '') +
          '. Escolha as parcelas logo abaixo, depois de digitar o número do cartão e o CPF.</span></p>' +
          `<div id="mp-card" data-max="${esc(String(max))}" data-mp-key="${esc(card.publicKey)}" data-amount="${esc((o.total_cents / 100).toFixed(2))}" data-email="${esc(b?.buyer_email ?? '')}" data-endpoint="/pedido/${esc(o.id)}/cartao/pagar"></div>` +
          '<p class="notice notice--error" data-mp-erro role="alert" hidden></p>' +
          `<p class="card-secure">${icon('lock', 14)} Pagamento criptografado e processado pelo Mercado Pago; os dados do cartão não passam pela loja. Válido até ${esc(new Date(o.pay.expires_at).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' }))}.</p>` +
          '<script src="https://sdk.mercadopago.com/js/v2"></script><script src="/assets/mercadopago-card.js"></script></div>';
      } else if (pending && o.pay.provider === 'mercadopago' && !o.pay.pix_code) {
        main = '<div class="pix-box"><h2>Pagamento em processamento</h2><p>O Mercado Pago está confirmando o pagamento com o seu cartão. Esta página se atualiza sozinha.</p>' +
          `<meta http-equiv="refresh" content="15"><p><a class="button button--ghost" href="/pedido/${esc(o.id)}">Atualizar</a></p></div>`;
      } else if (pending && o.pay.pix_code) {
        // Celular primeiro: valor, aviso e "Copiar código Pix" antes do QR Code (quem paga no próprio celular não lê o QR).
        // No computador o QR Code fica ao lado (store.css, .pix-box--pix).
        main = '<div class="pix-box pix-box--pix"><h2>Pague com Pix</h2>' +
          `<p class="pix-amount"><span>Valor do Pix</span><strong>${esc(brl(o.pay.amount_cents ?? o.total_cents))}</strong></p>` +
          (o.pay.provider === 'mercadopago' ? `<p class="pix-processor">${icon('shield', 18)} <span>${pixProcessorNotice()}</span></p>` : '') +
          // O botão só aparece com JavaScript (ui.js); sem ele o código continua selecionável no campo.
          `<button type="button" class="button button--primary button--lg pix-copy" data-copy-pix aria-controls="pix-code" hidden>${icon('check', 18)} <span data-copy-label>Copiar código Pix</span></button>` +
          `<label class="pix-code-field">Pix copia e cola<textarea id="pix-code" readonly rows="4">${esc(o.pay.pix_code)}</textarea></label>` +
          (o.pay.pix_qr_data_uri?.startsWith('data:image/png;base64,') ? `<figure class="pix-qr-wrap"><img class="pix-qr" src="${esc(o.pay.pix_qr_data_uri)}" alt="QR Code Pix do pedido ${esc(o.order_number)}" width="240" height="240"><figcaption>Pagando de outro aparelho? Leia o QR Code no app do banco.</figcaption></figure>` : '') +
          `<p class="muted">Válido até ${esc(new Date(o.pay.expires_at).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' }))}. Esta página se atualiza sozinha.</p>` +
          `<meta http-equiv="refresh" content="15"><p><a class="button button--ghost" href="/pedido/${esc(o.id)}">Já paguei — atualizar</a></p></div>`;
      } else if (pending) {
        main = '<div class="pix-box"><h2>Cobrança criada</h2><p>Não conseguimos exibir o QR Code agora. Atualize em alguns instantes ou fale com o atendimento informando o número do pedido.</p>' +
          `<meta http-equiv="refresh" content="20"><p><a class="button button--ghost" href="/pedido/${esc(o.id)}">Atualizar</a></p></div>`;
      } else if (o.status === 'awaiting_payment') {
        const viaCard = CARD_PROVIDERS.has(o.pay?.provider) && !o.pay?.pix_code;
        main = `<div class="pix-box"><h2>${viaCard ? 'Pagamento não disponível' : 'Pix não disponível'}</h2><p>` +
          (viaCard ? 'O prazo para pagar este pedido com cartão terminou ou o pagamento não foi aprovado.'
            : o.pay ? 'O Pix deste pedido expirou ou não foi aprovado.' : 'Não foi possível gerar a cobrança deste pedido.') +
          ' Você pode montar o carrinho de novo com os mesmos itens.</p>' +
          `<form method="post" action="/pedido/${esc(o.id)}/refazer"><button class="button button--primary">Refazer pedido</button></form></div>`;
      } else {
        main = '<div class="pix-box"><h2>Pedido encerrado</h2><p>Se tiver dúvidas, fale com o atendimento informando o número do pedido.</p></div>';
      }
      render(res, {
        title: `Pedido ${o.order_number}`, description: 'Acompanhe o pagamento do seu pedido.',
        analyticsEvent: paid ? { name: 'purchase', payload: { transaction_id: o.order_number, currency: 'BRL', value: o.total_cents / 100, event_id: 'compra-' + o.order_number } } : null,
        minimal: true, robots: 'noindex',
        body: `<section class="wrap block checkout-page checkout-page--min">${steps(paid ? 5 : 3)}<p class="kicker">Pedido nº ${esc(o.order_number)}</p><h1 class="page-title">${esc(after?.title ?? 'Falta pouco')}</h1>` +
          `<div class="checkout-grid${paid ? ' checkout-grid--after' : ''}"><div>${main}</div><aside class="checkout-summary"><h2>Itens</h2>${lines}</aside></div>` +
          '<p class="muted">Guarde o número do pedido. Esta página fica disponível neste navegador.</p></section>',
      });
    } catch (error) { next(error); }
  });

  // client_secret da sessão de cartão do pedido (só para o próprio navegador do pedido, pedido aguardando pagamento).
  router.post('/pedido/:id/cartao', limiter(30, 'cartao'), sameOrigin, async (req, res) => {
    try {
      const o = cardProvider === 'stripe' ? await loadOrder(req, req.params.id) : null;
      const pay = o?.pay;
      if (!o || o.status !== 'awaiting_payment' || pay?.provider !== 'stripe' || pay.status !== 'pending' || new Date(pay.expires_at) <= now()) {
        return res.status(404).json({ erro: 'Pagamento com cartão indisponível para este pedido.' });
      }
      const secret = await card.clientSecret(pay.provider_charge_id);
      if (!secret) return res.status(409).json({ erro: 'Sessão de pagamento encerrada.' });
      res.set('Cache-Control', 'no-store').json({ client_secret: secret });
    } catch (error) {
      log('checkout.cartao.sessao', error?.code ?? error?.type ?? 'SEM_CODIGO');
      res.status(502).json({ erro: 'Não foi possível abrir o pagamento agora.' });
    }
  });

  /** Dados do Card Payment Brick. Valor, pedido e e-mail nunca vêm do navegador. */
  function cardForm(body) {
    const b = body && typeof body === 'object' ? body : {};
    const token = String(b.token ?? ''), method = String(b.payment_method_id ?? ''), issuer = String(b.issuer_id ?? '');
    const installments = Number(b.installments);
    const doc = b.payer?.identification;
    const type = String(doc?.type ?? '').toUpperCase(), number = String(doc?.number ?? '').replace(/\D/g, '');
    if (!/^[A-Za-z0-9]{16,64}$/.test(token) || !/^[a-z_]{2,30}$/.test(method) || (issuer && !/^\d{1,12}$/.test(issuer)) ||
        !Number.isInteger(installments) || installments < 1 || installments > 24) return null;
    if (!((type === 'CPF' && number.length === 11) || (type === 'CNPJ' && number.length === 14))) return null;
    const kind = b.payment_type_id === 'debit_card' ? 'debit_card' : 'credit_card';
    return { token, payment_method_id: method, payment_type_id: kind, issuer_id: issuer || null, installments, payer: { identification: { type, number } } };
  }

  // Pagamento com cartão (Mercado Pago): recebe o token do Brick e cobra o total gravado do pedido.
  router.post('/pedido/:id/cartao/pagar', limiter(12, 'cartao-pagar'), sameOrigin, express.json({ limit: '4kb' }), async (req, res) => {
    const reply = (status, json) => res.status(status).set('Cache-Control', 'no-store').json(json);
    try {
      if (cardProvider !== 'mercadopago') return reply(404, { erro: 'Pagamento com cartão indisponível.' });
      const form = cardForm(req.body);
      if (!form) return reply(400, { erro: 'Confira os dados do cartão e o CPF do titular.' });
      const o = await loadOrder(req, req.params.id);
      if (!o || o.status !== 'awaiting_payment' || !mpWaiting(o.pay) || o.pay.status !== 'pending' || new Date(o.pay.expires_at) <= now()) {
        return reply(409, { erro: 'Este pedido não está mais aguardando pagamento com cartão. Atualize a página.' });
      }
      const { rows: [b] } = await db.query(
        'SELECT buyer_name, buyer_email, buyer_phone, postal_code, street, street_number, city, state FROM sports.order_private_details WHERE order_id = $1', [o.id]);
      const buyer = { name: b?.buyer_name, email: b?.buyer_email, phone: b?.buyer_phone,
        address: b ? { zipcode: b.postal_code, street: b.street, number: b.street_number, city: b.city, state: b.state } : null };
      const charge = await inTransaction(db, async (tx) => {
        // Trava o pedido: dois envios ao mesmo tempo não geram duas cobranças.
        await tx.query('SELECT id FROM sports.orders WHERE id = $1 FOR UPDATE', [o.id]);
        const { rows: [pay] } = await tx.query('SELECT id, provider_charge_id, status FROM sports.payments WHERE id = $1 FOR UPDATE', [o.pay.id]);
        if (pay?.status !== 'pending' || !String(pay.provider_charge_id).startsWith(MP_PLACEHOLDER)) return { status: 'already' };
        let c;
        try {
          c = await card.createPayment({ order: o, items: o.items, buyer, form, idempotencyKey: randomUUID() });
        } catch (error) {
          if (!error?.retryable) throw error;
          // A cobrança pode ter sido feita mesmo sem resposta: procura pelo pedido antes de dizer que falhou.
          c = (await card.searchByOrder(o.id).catch(() => [])).find((x) => x.method === 'card' && ['paid', 'pending'].includes(x.status));
          if (!c) throw error;
        }
        if (c.orderId !== o.id || c.currency !== 'BRL' || c.amountCents !== o.total_cents) {
          log('checkout.cartao.divergente', c.chargeId, o.id);
          return { status: 'mismatch' };
        }
        if (c.status === 'paid' || c.status === 'pending') {
          await tx.query('UPDATE sports.payments SET provider_charge_id = $2 WHERE id = $1', [pay.id, c.chargeId]);
        }
        return c;
      });
      if (charge.status === 'already') return reply(200, { status: 'processado' });
      if (charge.status === 'mismatch') return reply(502, { erro: 'Não foi possível confirmar o pagamento. Fale com o atendimento informando o número do pedido.' });
      if (charge.status === 'paid' || charge.status === 'pending') {
        await applyVerifiedCharge(charge, `mercadopago:${charge.chargeId}:${charge.providerStatus}`.slice(0, 200));
        return reply(200, { status: charge.status === 'paid' ? 'aprovado' : 'em_analise' });
      }
      log('checkout.cartao.recusado', charge.statusDetail || charge.status, o.id);
      return reply(402, { status: 'recusado', erro: rejectionMessage(charge.statusDetail) });
    } catch (error) {
      log('checkout.cartao.erro', error?.code ?? 'SEM_CODIGO', error?.detail || '', req.params.id);
      // 400: dados do cartão/token; 401/403 é credencial ou conta (não é culpa do cliente).
      const invalid = error?.code === 'MP_HTTP_400';
      reply(invalid ? 400 : 502, { erro: invalid ? 'Confira os dados do cartão e tente de novo.' : 'Não foi possível processar o pagamento agora. Tente de novo em instantes.' });
    }
  });

  router.post('/pedido/:id/refazer', limiter(20, 'refazer-pix'), sameOrigin, async (req, res, next) => {
    try {
      const o = await loadOrder(req, req.params.id);
      if (!o) return res.redirect(303, '/carrinho');
      const lines = parseCart(readCookie(req, CART));
      // Brinde não volta como item comprado: ele é recalculado pelo carrinho.
      for (const i of o.items) if (!i.is_gift) lines.set(i.sku, Math.min(MAX_QTY, i.quantity));
      cookie(res, CART, serializeCart(lines), 60 * 60 * 24 * 30);
      res.redirect(303, '/carrinho');
    } catch (error) { next(error); }
  });

  return { router, applyVerifiedCharge, recheckPayment, recheckPending, cartCount: (req) => [...parseCart(readCookie(req, CART)).values()].reduce((a, b) => a + b, 0) };
}
