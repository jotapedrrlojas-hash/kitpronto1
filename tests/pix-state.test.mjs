import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decideVerifiedPixEvent, pixIdempotencyKey } from '../server/pix-state.mjs';

const expiresAt = '2026-12-03T13:00:00.000Z';
const paidAt = '2026-12-03T12:45:00.000Z';
function fixture() {
  return {
    now: '2026-12-03T12:50:00.000Z', eventId:'evt_123',
    payment: {
      provider:'demo-pay', providerChargeId:'charge_42', merchantId:'store-1',
      orderId:'order-7', status:'pending', currency:'BRL', amountCents:16890, expiresAt,
    },
    order: { id:'order-7', status:'awaiting_payment', canConfirmPayment:true, totalCents:16890 },
    charge: {
      provider:'demo-pay', chargeId:'charge_42', merchantId:'store-1', orderId:'order-7',
      method:'pix', currency:'BRL', amountCents:16890, status:'paid', paidAt,
    },
  };
}
const expect = (input, action, reason) => {
  const result = decideVerifiedPixEvent(input);
  assert.equal(result.action,action);
  assert.equal(result.reason,reason);
  return result;
};

test('persisted payment attempt id remains stable across retries and differs for new charge', () => {
  const id = 'B8EF2913-CB5F-45D9-ABBE-670A0948073E';
  assert.equal(pixIdempotencyKey(id), id.toLowerCase());
  assert.equal(pixIdempotencyKey(id), pixIdempotencyKey(id.toLowerCase()));
  assert.notEqual(pixIdempotencyKey(id), pixIdempotencyKey('968f289e-e5a9-4ec7-8d60-43776adc38f1'));
  assert.throws(()=>pixIdempotencyKey('order-7'), TypeError);
});

test('authoritative charge confirms a matching, eligible order once', () => {
  const data=fixture();
  const result=expect(data,'transition','verified-provider-state');
  assert.deepEqual(result.event,{provider:'demo-pay',eventId:'evt_123',chargeId:'charge_42',providerStatus:'paid'});
  assert.equal(result.paymentStatus,'paid');
  assert.equal(result.paidAt, paidAt);
  assert.equal(result.orderStatus,'confirmed');
  assert.equal(data.payment.status,'pending', 'input is never mutated');
  assert.equal(data.order.status,'awaiting_payment');
  data.previousEvent=result.event;
  assert.deepEqual(expect(data,'ignore','duplicate-event'),{action:'ignore',reason:'duplicate-event'});
  data.previousEvent={...result.event,chargeId:'another-charge'};
  expect(data,'reject','event-key-conflict');
});

test('authoritative amount, currency, account, method and order identity must match', () => {
  for(const [key,value,reason] of [
    ['amountCents',16891,'amount-mismatch'], ['amountCents','16890','amount-mismatch'], ['amountCents',168.9,'amount-mismatch'],
    ['currency','USD','currency-mismatch'], ['currency',undefined,'currency-mismatch'],
    ['merchantId','store-2','charge-identity-mismatch'], ['orderId','order-8','charge-identity-mismatch'],
    ['chargeId','other-charge','charge-identity-mismatch'], ['provider','another-pay','charge-identity-mismatch'],
    ['method','card','charge-identity-mismatch'],
  ]) {
    const data=fixture(); data.charge[key]=value;
    assert.equal(expect(data,'reject',reason).event, undefined);
  }
  const data=fixture(); data.order.totalCents=1;
  expect(data,'reject','local-order-mismatch');
  const missingCurrency=fixture(); delete missingCurrency.payment.currency;
  expect(missingCurrency,'reject','currency-mismatch');
});

test('Pix paid before the deadline confirms even when the notice arrives after it', () => {
  const data=fixture(); data.now=expiresAt;
  const result=expect(data,'transition','verified-provider-state');
  assert.equal(result.orderStatus,'confirmed');
  assert.equal(result.paymentStatus,'paid');
});

test('expiry, invalid dates and released/cancelled order require review, never re-open', () => {
  for(const mutate of [
    d=>{d.now='2026-12-03T13:15:00.000Z';d.charge.paidAt='2026-12-03T13:05:00.000Z'},
    d=>{d.order.status='cancelled'}, d=>{d.order.canConfirmPayment=false}, d=>{d.payment.status='expired'},
    d=>{d.payment.status='refused'}, d=>{d.payment.status='cancelled'},
  ]) {
    const data=fixture(); mutate(data);
    const result=expect(data,'review','payment-not-eligible-for-automatic-fulfillment');
    assert.equal(result.orderStatus,undefined);
    assert.equal(result.paymentStatus,undefined);
  }
  for(const invalid of ['2026-12-03T12:57:00.000Z', '2026-11-31T12:41:00.000Z', '12:42', undefined]) {
    const data=fixture(); data.charge.paidAt=invalid;
    expect(data,'reject','invalid-provider-paid-time');
  }
});

test('late negative or pending snapshots cannot regress a paid payment', () => {
  for(const status of ['pending','refused','cancelled','expired']) {
    const data=fixture(); data.payment.status='paid'; data.charge.status=status;
    const result=decideVerifiedPixEvent(data);
    assert.equal(result.action,'ignore');
    assert.equal(result.paymentStatus,undefined);
  }
  const replay=fixture(); replay.payment.status='paid';
  expect(replay,'ignore','state-already-applied');
});

test('full refunds affect payment only and out-of-order or partial refunds need review', () => {
  const data=fixture(); data.charge.status='refunded'; data.charge.refundedAmountCents=16890;
  expect(data,'review','refund-without-local-paid-state');
  data.payment.status='paid'; data.charge.refundedAmountCents=2500;
  expect(data,'review','refund-amount-needs-reconciliation');
  data.charge.refundedAmountCents=16890;
  const result=expect(data,'transition','verified-provider-state');
  assert.equal(result.paymentStatus,'refunded');
  assert.equal(result.orderStatus,undefined);
  assert.equal(result.requiresOrderReview,true);
  data.payment.status='refunded'; data.charge.status='paid';
  expect(data,'ignore','refund-already-terminal');
});

test('declines are payment-only and inconsistent provider expiry does not affect the order', () => {
  const data=fixture(); data.charge.status='refused';
  const result=expect(data,'transition','verified-provider-state');
  assert.equal(result.paymentStatus,'refused');
  assert.equal(result.orderStatus,undefined);
  data.charge.status='expired';
  expect(data,'review','provider-expiry-before-local-expiry');
  data.now=expiresAt;
  assert.equal(expect(data,'transition','verified-provider-state').paymentStatus,'expired');
  data.charge.status='unmapped';
  expect(data,'reject','unknown-charge-status');
});
