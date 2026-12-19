import test from 'node:test';
import assert from 'node:assert/strict';
import { stripeSettings, orderSessionParams, sessionSnapshot } from '../server/stripe-checkout.mjs';

const origin = 'https://loja.example.test';
const order = { id: '11111111-1111-4111-8111-111111111111', order_number: '1042', total_cents: 35000 };

test('stripe settings: off without keys, rejects malformed or mixed-mode keys', () => {
  assert.match(stripeSettings({ APP_ORIGIN: origin }).error, /STRIPE_SECRET_KEY/);
  assert.match(stripeSettings({ APP_ORIGIN: origin, STRIPE_SECRET_KEY: 'abc', STRIPE_PUBLISHABLE_KEY: 'pk_test_1' }).error, /SECRET_KEY inválida/);
  assert.match(stripeSettings({ APP_ORIGIN: origin, STRIPE_SECRET_KEY: 'sk_test_1', STRIPE_PUBLISHABLE_KEY: 'x' }).error, /PUBLISHABLE_KEY inválida/);
  assert.match(stripeSettings({ APP_ORIGIN: origin, STRIPE_SECRET_KEY: 'sk_live_1', STRIPE_PUBLISHABLE_KEY: 'pk_test_1' }).error, /modos diferentes/);
  assert.match(stripeSettings({ APP_ORIGIN: origin, STRIPE_SECRET_KEY: 'sk_test_1', STRIPE_PUBLISHABLE_KEY: 'pk_test_1', STRIPE_WEBHOOK_SECRET: 'abc' }).error, /WEBHOOK_SECRET/);
  const ok = stripeSettings({ APP_ORIGIN: origin + '/', STRIPE_SECRET_KEY: 'sk_test_1', STRIPE_PUBLISHABLE_KEY: 'pk_test_1', STRIPE_WEBHOOK_SECRET: 'whsec_1' });
  assert.equal(ok.error, undefined);
  assert.equal(ok.origin, origin);
  assert.equal(ok.webhookSecret, 'whsec_1');
});

test('session params: Checkout Studio fields exactly, one BRL line with the order total', () => {
  const p = orderSessionParams({
    order, email: 'c@example.test', origin, expiresAt: new Date('2026-12-06T14:00:00.000Z'),
    items: [{ name: 'Chuteira X', size: '40', quantity: 3, unit_price_cents: 11000 }, { name: 'Meião', size: null, quantity: 1, unit_price_cents: 0 }],
  });
  const { mode, return_url, line_items, client_reference_id, metadata, payment_intent_data, customer_email, expires_at, ...fixed } = p;
  assert.deepEqual(fixed, {
    ui_mode: 'form', billing_address_collection: 'auto', phone_number_collection: { enabled: false }, automatic_tax: { enabled: false },
    submit_type: 'auto', name_collection: { individual: { enabled: true } }, integration_identifier: 'custom_embedded_web_0002', locale: 'pt-BR',
  });
  assert.equal(mode, 'payment');
  assert.equal(return_url, `${origin}/pedido/${order.id}?session_id={CHECKOUT_SESSION_ID}`);
  assert.deepEqual(line_items, [{ quantity: 1, price_data: { currency: 'brl', unit_amount: 35000,
    product_data: { name: 'Pedido nº 1042 — Kit Pronto', description: '3× Chuteira X (Tam. 40)' } } }]);
  assert.equal(client_reference_id, order.id);
  assert.deepEqual(metadata, { order_id: order.id, order_number: '1042' });
  assert.deepEqual(payment_intent_data.metadata, metadata);
  assert.equal(customer_email, 'c@example.test');
  assert.equal(expires_at, Date.parse('2026-12-06T14:00:00.000Z') / 1000);
});

test('session snapshot: paid only when complete and paid; paid time never in the future', () => {
  const now = new Date('2026-12-06T13:10:00.000Z');
  const base = { id: 'cs_test_1', currency: 'brl', amount_total: 35000, metadata: { order_id: order.id } };
  assert.equal(sessionSnapshot({ ...base, status: 'open', payment_status: 'unpaid' }, now).status, 'pending');
  assert.equal(sessionSnapshot({ ...base, status: 'complete', payment_status: 'unpaid' }, now).status, 'pending');
  assert.equal(sessionSnapshot({ ...base, status: 'expired', payment_status: 'unpaid' }, now).status, 'expired');
  const paid = sessionSnapshot({ ...base, status: 'complete', payment_status: 'paid',
    payment_intent: { latest_charge: { created: Date.parse('2026-12-06T13:20:00.000Z') / 1000 } } }, now);
  assert.deepEqual(paid, { provider: 'stripe', merchantId: 'stripe', method: 'card', chargeId: 'cs_test_1', orderId: order.id,
    currency: 'BRL', amountCents: 35000, status: 'paid', paidAt: now.toISOString(), providerStatus: 'complete.paid' });
});
