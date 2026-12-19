// Stripe Checkout (formulário incorporado, ui_mode "form") para pagar PEDIDOS da loja com cartão.
// O valor cobrado é sempre o total do pedido gravado no banco (itens, promoções, cupom e frete já
// calculados pela loja); o navegador nunca informa valor. Liga só com STRIPE_SECRET_KEY e STRIPE_PUBLISHABLE_KEY.
// A confirmação usa o mesmo caminho do Pix (applyVerifiedCharge): webhook assinado + nova consulta à Stripe.
import express from 'express';
import Stripe from 'stripe';
import { site } from './store-config.mjs';
import { rotuloVariacao } from './series.mjs';

/** Lê a configuração do ambiente. Sem as duas chaves, o pagamento com cartão fica desligado. */
export function stripeSettings(env) {
  const { STRIPE_SECRET_KEY: secretKey, STRIPE_PUBLISHABLE_KEY: publishableKey, STRIPE_WEBHOOK_SECRET: webhookSecret, APP_ORIGIN: origin } = env;
  if (!secretKey && !publishableKey) return { error: 'faltam STRIPE_SECRET_KEY e STRIPE_PUBLISHABLE_KEY' };
  if (!/^(sk|rk)_(test|live)_/.test(secretKey ?? '')) return { error: 'STRIPE_SECRET_KEY inválida' };
  if (!/^pk_(test|live)_/.test(publishableKey ?? '')) return { error: 'STRIPE_PUBLISHABLE_KEY inválida' };
  if (secretKey.split('_')[1] !== publishableKey.split('_')[1]) return { error: 'as chaves Stripe são de modos diferentes (test/live)' };
  if (webhookSecret && !webhookSecret.startsWith('whsec_')) return { error: 'STRIPE_WEBHOOK_SECRET inválida' };
  return { stripe: new Stripe(secretKey), publishableKey, webhookSecret: webhookSecret || null, origin: new URL(origin).origin };
}

/**
 * Parâmetros da Checkout Session para um pedido. Os fixed_by_ui do Checkout Studio vão como configurados;
 * line_items é o total do pedido em BRL numa linha só (a Stripe não aceita itens negativos, e o pedido já
 * traz descontos, brindes de R$ 0 e frete somados pelo banco).
 */
export function orderSessionParams({ order, items = [], email = '', origin, expiresAt }) {
  const summary = items.filter((i) => i.unit_price_cents > 0).map((i) => `${i.quantity}× ${i.name}${rotuloVariacao(i.size) ? ' (' + rotuloVariacao(i.size) + ')' : ''}`).join(', ');
  return {
    ui_mode: 'form',
    billing_address_collection: 'auto',
    phone_number_collection: { enabled: false },
    automatic_tax: { enabled: false },
    submit_type: 'auto',
    name_collection: { individual: { enabled: true } },
    integration_identifier: 'custom_embedded_web_0002',
    locale: 'pt-BR',
    mode: 'payment',
    return_url: `${origin}/pedido/${order.id}?session_id={CHECKOUT_SESSION_ID}`,
    line_items: [{
      quantity: 1,
      price_data: {
        currency: 'brl',
        unit_amount: order.total_cents,
        product_data: { name: `Pedido nº ${order.order_number} — ${site.name}`, ...(summary ? { description: summary.slice(0, 500) } : {}) },
      },
    }],
    client_reference_id: order.id,
    metadata: { order_id: order.id, order_number: String(order.order_number) },
    payment_intent_data: { metadata: { order_id: order.id, order_number: String(order.order_number) } },
    ...(email ? { customer_email: email } : {}),
    expires_at: Math.floor(expiresAt.getTime() / 1000),
  };
}

/** Converte a sessão (consultada na Stripe) no formato verificado usado pelo pedido. */
export function sessionSnapshot(session, observedAt = new Date()) {
  const paid = session.status === 'complete' && ['paid', 'no_payment_required'].includes(session.payment_status);
  const status = paid ? 'paid' : session.status === 'expired' ? 'expired' : 'pending';
  const charge = session.payment_intent?.latest_charge;
  const paidAt = paid ? new Date(Math.min(observedAt.getTime(), (charge?.created ?? Math.floor(observedAt.getTime() / 1000)) * 1000)).toISOString() : null;
  return {
    provider: 'stripe', merchantId: 'stripe', method: 'card', chargeId: session.id,
    orderId: session.metadata?.order_id ?? session.client_reference_id ?? null,
    currency: String(session.currency ?? '').toUpperCase(), amountCents: session.amount_total,
    status, paidAt, providerStatus: `${session.status}.${session.payment_status}`,
  };
}

/** Cliente usado pelo checkout da loja (mesmo papel dos clientes Pix). */
export function createStripeCardClient({ stripe, publishableKey, origin, now = () => new Date() }) {
  const retrieve = (id) => stripe.checkout.sessions.retrieve(id, { expand: ['payment_intent.latest_charge'] });
  return {
    provider: 'stripe',
    publishableKey,
    /**
     * Cria a sessão do pedido. Quem chama trava o pedido no banco e só cria se não houver cobrança atual.
     * Se a resposta se perder, a sessão órfã nunca chega ao navegador e expira sozinha sem cobrar.
     */
    async createSession({ order, items, email }) {
      const expiresAt = new Date(now().getTime() + 31 * 60_000); // mínimo da Stripe: 30 min
      const session = await stripe.checkout.sessions.create(orderSessionParams({ order, items, email, origin, expiresAt }));
      return { chargeId: session.id, amountCents: session.amount_total, currency: String(session.currency).toUpperCase(),
        expiresAt: new Date(session.expires_at * 1000).toISOString(), clientSecret: session.client_secret };
    },
    async clientSecret(sessionId) { return (await stripe.checkout.sessions.retrieve(sessionId)).client_secret; },
    /** Situação verificada de uma sessão (sempre consultada na Stripe, nunca lida do webhook). */
    async findBySession(sessionId) { return sessionSnapshot(await retrieve(sessionId), now()); },
    // Mesmo nome dos clientes Pix: a página do pedido passa o pagamento atual.
    async findByReference(_orderId, pay) { return pay?.provider_charge_id ? sessionSnapshot(await retrieve(pay.provider_charge_id), now()) : null; },
  };
}

/** Webhook POST /webhooks/stripe: confere a assinatura e reconsulta a sessão antes de mexer no pedido. */
export function createStripeWebhook({ stripe, secret, client, onVerifiedCharge, log = console.error }) {
  const router = express.Router();
  const events = new Set(['checkout.session.completed', 'checkout.session.async_payment_succeeded', 'checkout.session.async_payment_failed', 'checkout.session.expired']);
  router.post('/webhooks/stripe', express.raw({ type: '*/*', limit: '256kb' }), async (req, res) => {
    let event;
    try { event = stripe.webhooks.constructEvent(req.body, req.get('stripe-signature') ?? '', secret); }
    catch { return res.status(400).send('assinatura inválida'); }
    if (!events.has(event.type)) return res.sendStatus(200);
    try {
      const charge = await client.findBySession(event.data.object.id);
      if (!charge.orderId) return res.sendStatus(200);
      await onVerifiedCharge(charge, `stripe:${charge.chargeId}:${charge.providerStatus}`);
      res.sendStatus(200);
    } catch (error) {
      log('stripe.webhook.erro', error?.code ?? error?.message ?? '');
      res.sendStatus(500); // a Stripe reenvia
    }
  });
  return router;
}
