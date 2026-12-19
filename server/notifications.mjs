/**
 * Comunicações transacionais e de pós-venda.
 *
 * Os templates usam somente dados reais do pedido e cada evento só é elegível
 * quando o estado real permite (ex.: "pagamento confirmado" exige pagamento pago).
 * Nenhum provedor de e-mail ou WhatsApp Business está contratado: sem um `sender`
 * configurado, a mensagem fica registrada como "skipped" (channel_not_configured).
 * O link wa.me do site é atendimento iniciado pelo cliente, não automação.
 */
import { site } from './store-config.mjs';
import { rotuloVariacao } from './series.mjs';

const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const money = (cents) => brl.format(Number(cents) / 100);
const firstName = (name) => String(name ?? '').trim().split(/\s+/)[0] || 'cliente';
const shippedStates = new Set(['shipped', 'in_transit', 'delivered']);
const reviewDelayDays = 7;

export const notificationEvents = Object.freeze([
  'payment_confirmed', 'preparing', 'shipped', 'tracking_available', 'in_transit',
  'delivered', 'return_requested', 'support_requested', 'review_request',
]);

/** Regras de elegibilidade baseadas no estado real do pedido. */
export function isEligible(event, order, now = new Date()) {
  const paid = order?.payment_status === 'paid';
  switch (event) {
    case 'payment_confirmed': return paid && ['confirmed', 'preparing'].includes(order.status);
    case 'preparing': return paid && order.status === 'preparing';
    case 'shipped': return paid && shippedStates.has(order.status) && Boolean(order.shipped_at);
    case 'tracking_available': return paid && Boolean(order.tracking_code);
    case 'in_transit': return paid && order.status === 'in_transit' && Boolean(order.last_tracking_event);
    case 'delivered': return paid && order.status === 'delivered' && Boolean(order.delivered_at);
    case 'review_request': {
      if (!paid || order.status !== 'delivered' || !order.delivered_at) return false;
      return now.getTime() - new Date(order.delivered_at).getTime() >= reviewDelayDays * 86400000;
    }
    case 'return_requested': return Boolean(order.return_protocol);
    case 'support_requested': return Boolean(order.support_protocol);
    default: return false;
  }
}

const itemsText = (items = []) => items.map((i) => `• ${i.name}${rotuloVariacao(i.size) ? ' — ' + rotuloVariacao(i.size) : ''} × ${i.quantity}`).join('\n');
const trackUrl = (origin) => new URL('/rastrear-pedido', origin).href;

/** Retorna { subject, text } ou lança erro se faltar dado real necessário. */
export function renderNotification(event, order, { origin }) {
  if (!isEligible(event, order)) throw Error('Evento não elegível para o estado atual do pedido.');
  const name = firstName(order.buyer_name);
  const ref = `#${order.order_number}`;
  const help = 'Se precisar de ajuda, responda esta mensagem ou fale com o nosso atendimento.';
  switch (event) {
    case 'payment_confirmed': return {
      subject: `Pedido ${ref} confirmado`,
      text: `Olá, ${name}! Recebemos seu pedido ${ref}! Agora vamos preparar tudo para que sua nova chuteira chegue até você.\n\n${itemsText(order.items)}\nTotal: ${money(order.total_cents)}\n\nPrazo estimado: ${site.deliveryEstimate} após a confirmação do pagamento. Você poderá acompanhar as atualizações da entrega pela ${site.name}: ${trackUrl(origin)}`,
    };
    case 'preparing': return {
      subject: `Pedido ${ref} em preparação`,
      text: `Olá, ${name}! Seu pedido ${ref} está em separação e conferência de modelo e numeração. Avisaremos assim que ele for enviado.\n\n${help}`,
    };
    case 'shipped': return {
      subject: `Pedido ${ref} enviado`,
      text: `Olá, ${name}! Seu pedido ${ref} foi enviado.${order.tracking_code ? ` Código de rastreio: ${order.tracking_code}.` : ''} Rastrear meu pedido: ${trackUrl(origin)}\n\n${help}`,
    };
    case 'tracking_available': return {
      subject: `Código de rastreio do pedido ${ref}`,
      text: `Olá, ${name}! O código de rastreio do pedido ${ref} é ${order.tracking_code}. Acompanhe em ${trackUrl(origin)}.`,
    };
    case 'in_transit': return {
      subject: `Atualização da entrega do pedido ${ref}`,
      text: `Olá, ${name}! Última atualização da transportadora: ${order.last_tracking_event}. Acompanhe em ${trackUrl(origin)}.`,
    };
    case 'delivered': return {
      subject: `Pedido ${ref} entregue`,
      text: `Sua chuteira chegou! Obrigado por escolher a ${site.name}, ${name}. Esperamos que ela faça parte de grandes partidas. Se precisar de ajuda, nosso atendimento está à disposição.`,
    };
    case 'review_request': return {
      subject: 'Como foi sua experiência?',
      text: `Olá, ${name}! Já deu para estrear a chuteira do pedido ${ref}? Sua avaliação sobre o produto e a compra nos ajuda a melhorar. Se algo não saiu como esperado, fale com a gente.`,
    };
    case 'return_requested': return {
      subject: `Solicitação ${order.return_protocol} recebida`,
      text: `Olá, ${name}! Recebemos sua solicitação de troca/devolução do pedido ${ref} (protocolo ${order.return_protocol}). Enviaremos as instruções pelos canais de atendimento.`,
    };
    case 'support_requested': return {
      subject: `Atendimento ${order.support_protocol}`,
      text: `Olá, ${name}! Recebemos sua mensagem (protocolo ${order.support_protocol}). Responderemos ${site.support.hours ? 'no horário de atendimento: ' + site.support.hours : 'assim que possível'}.`,
    };
    default: throw Error('Evento desconhecido.');
  }
}

/**
 * senders: { email?: async ({to, subject, text}) => void, whatsapp?: async ({to, text}) => void }
 * outbox: { claim(orderId, event, channel) => boolean, finish(orderId, event, channel, state, reason) }
 * Mensagens promocionais (review_request) exigem `order.marketing_opt_in` para WhatsApp.
 */
export function createNotifier({ senders = {}, outbox, origin }) {
  return async function notify(event, order) {
    if (!notificationEvents.includes(event)) throw Error('Evento desconhecido.');
    if (!isEligible(event, order)) return [{ event, state: 'skipped', reason: 'not_eligible' }];
    const message = renderNotification(event, order, { origin });
    const results = [];
    for (const channel of ['email', 'whatsapp']) {
      const to = channel === 'email' ? order.buyer_email : order.buyer_phone;
      if (!to) continue;
      if (!(await outbox.claim(order.id, event, channel))) { results.push({ channel, state: 'duplicate' }); continue; }
      const sender = senders[channel];
      if (!sender) { await outbox.finish(order.id, event, channel, 'skipped', 'channel_not_configured'); results.push({ channel, state: 'skipped' }); continue; }
      if (channel === 'whatsapp' && event === 'review_request' && !order.marketing_opt_in) {
        await outbox.finish(order.id, event, channel, 'skipped', 'no_consent'); results.push({ channel, state: 'skipped' }); continue;
      }
      try {
        await sender(channel === 'email' ? { to, subject: message.subject, text: message.text } : { to, text: message.text });
        await outbox.finish(order.id, event, channel, 'sent', null);
        results.push({ channel, state: 'sent' });
      } catch {
        await outbox.finish(order.id, event, channel, 'failed', 'provider_error');
        results.push({ channel, state: 'failed' });
      }
    }
    return results;
  };
}

/** Outbox PostgreSQL (migration 012): a restrição UNIQUE impede reenvios. */
export function outboxRepository(db) {
  return {
    async claim(orderId, event, channel) {
      const { rows } = await db.query(`INSERT INTO sports.notification_outbox (order_id, event, channel) VALUES ($1, $2, $3)
        ON CONFLICT (order_id, event, channel) DO NOTHING RETURNING id`, [orderId, event, channel]);
      return rows.length === 1;
    },
    async finish(orderId, event, channel, state, reason) {
      await db.query(`UPDATE sports.notification_outbox SET state = $4, reason = $5, sent_at = CASE WHEN $4 = 'sent' THEN now() END
        WHERE order_id = $1 AND event = $2 AND channel = $3`, [orderId, event, channel, state, reason]);
    },
  };
}
