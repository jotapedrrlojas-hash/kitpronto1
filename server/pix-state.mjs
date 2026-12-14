// Pure policy. A caller must authenticate the notification and independently fetch
// the charge from its configured provider/merchant account. Never pass webhook JSON
// or client-provided fields as a verified provider snapshot.
const states = new Set(['pending', 'paid', 'expired', 'refused', 'cancelled', 'refunded']);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const positiveCents = n => Number.isSafeInteger(n) && n > 0 && n <= 2_147_483_647;
const token = value => typeof value === 'string' && /^[a-zA-Z0-9._:-]{1,200}$/.test(value);
const instant = value => {
  if (value instanceof Date) return value.getTime();
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return NaN;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value ? ms : NaN;
};

// Use the existing, persisted payment-attempt UUID for every retry of one charge.
// Allocate and persist a *new* UUID only for a deliberately new charge.
export function pixIdempotencyKey(attemptId) {
  if (typeof attemptId !== 'string' || !uuid.test(attemptId)) throw new TypeError('Invalid PIX payment-attempt UUID');
  return attemptId.toLowerCase();
}

const decision = (action, reason, changes = {}) => ({ action, reason, ...changes });
// Formas aceitas por provedor (o pagamento local já está amarrado ao id da cobrança daquele provedor).
const METHODS = { stripe: ['card'], mercadopago: ['card', 'pix'] };

/**
 * @param {{payment:object, order:object, charge:object, eventId:string,
 *          previousEvent?:{provider:string,eventId:string,chargeId:string}, now:Date|string}} state
 * Payment/order are locked, persisted rows mapped to this contract. charge is a
 * provider-authenticated lookup from server code. IDs are mapped to strings,
 * amounts to integer cents, and dates to Date or canonical UTC ISO strings.
 *
 * The future persistence adapter must atomically apply accepted decisions and
 * append the event under UNIQUE(provider,event_id), with locking/a second check.
 * For rejected snapshots do not consume the event ID; retries may be necessary.
 * Manual review never confirms or reopens fulfillment, touches inventory, or issues
 * a refund. A provider-confirmed full refund is recorded on the payment only here.
 */
export function decideVerifiedPixEvent({ payment, order, charge, eventId, previousEvent, now } = {}) {
  const expiry = instant(payment?.expiresAt), observed = instant(now);
  if (!token(eventId) || !token(payment?.provider) || !token(payment?.providerChargeId) ||
      !token(payment?.merchantId) || !token(order?.id) || !token(payment?.orderId) ||
      !positiveCents(order?.totalCents) || !positiveCents(payment?.amountCents) ||
      !states.has(payment?.status) || !Number.isFinite(expiry) || !Number.isFinite(observed)) {
    return decision('reject', 'invalid-local-state-or-event');
  }
  if (payment.orderId !== order.id || payment.amountCents !== order.totalCents) {
    return decision('reject', 'local-order-mismatch');
  }
  if (charge?.provider !== payment.provider || charge?.chargeId !== payment.providerChargeId ||
      charge?.merchantId !== payment.merchantId || charge?.orderId !== order.id ||
      // Pix nos gateways Pix; cartão pela Stripe e pelo Mercado Pago (mesmas regras de valor, moeda e prazo).
      !(METHODS[payment.provider] ?? ['pix']).includes(charge?.method)) {
    return decision('reject', 'charge-identity-mismatch');
  }
  if (payment.currency !== 'BRL' || charge.currency !== 'BRL') return decision('reject', 'currency-mismatch');
  if (charge.amountCents !== payment.amountCents) return decision('reject', 'amount-mismatch');
  if (!states.has(charge.status)) return decision('reject', 'unknown-charge-status');
  if (previousEvent) {
    if (previousEvent.provider !== charge.provider || previousEvent.eventId !== eventId ||
        previousEvent.chargeId !== charge.chargeId) return decision('reject', 'event-key-conflict');
    return decision('ignore', 'duplicate-event');
  }

  const event = { provider:charge.provider, eventId, chargeId:charge.chargeId, providerStatus:charge.status };
  const ignored = reason => decision('ignore', reason, { event });
  const review = reason => decision('review', reason, { event });
  const transition = status => decision('transition', 'verified-provider-state', { event, paymentStatus:status });

  if (charge.status === payment.status) return ignored('state-already-applied');
  if (payment.status === 'refunded') return ignored('refund-already-terminal');
  if (charge.status === 'pending') return ignored('stale-pending');
  if (charge.status === 'paid') {
    const paidAt = instant(charge.paidAt);
    if (!Number.isFinite(paidAt) || paidAt > observed) return decision('reject', 'invalid-provider-paid-time');
    // Vale a hora do pagamento no gateway, não a hora em que o aviso chegou: Pix pago dentro do prazo confirma mesmo
    // se o webhook (ou o "Já paguei") vier depois do vencimento. A reserva de estoque continua ativa enquanto a
    // cobrança local está pendente (sports.expire_unpaid_assembled_order não libera pedido com cobrança pendente).
    if (paidAt >= expiry || order.status !== 'awaiting_payment' ||
        order.canConfirmPayment !== true || payment.status !== 'pending') {
      return review('payment-not-eligible-for-automatic-fulfillment');
    }
    return {
      ...transition('paid'), paidAt:new Date(paidAt).toISOString(), orderStatus:'confirmed',
    };
  }
  if (charge.status === 'refunded') {
    if (charge.refundedAmountCents !== order.totalCents) return review('refund-amount-needs-reconciliation');
    // If notifications arrived out of order, don't synthesize a previous paid row
    // or mark a never-confirmed order refunded without reconciliation.
    if (payment.status !== 'paid') return review('refund-without-local-paid-state');
    return { ...transition('refunded'), requiresOrderReview:true };
  }
  if (payment.status === 'paid') return ignored('stale-unpaid-state');
  if (payment.status !== 'pending') return ignored('unpaid-terminal-state');
  if (charge.status === 'expired' && observed < expiry) return review('provider-expiry-before-local-expiry');
  return transition(charge.status);
}
