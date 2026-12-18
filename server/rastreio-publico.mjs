/**
 * Rastreio público do pedido — só com dados reais registrados pela loja.
 *
 * O cliente informa número do pedido + e-mail da compra. A tela mostra:
 * - etapas do pedido vindas do histórico (order_history): recebido, pago, em preparação,
 *   enviado, em trânsito, entregue — com data só quando a etapa foi de fato registrada;
 * - transportadora e código de rastreio cadastrados no painel (sports.shipments);
 * - movimentações da transportadora apenas quando marcadas como tal (carrier_public_status).
 * Nunca gera eventos, horários ou previsões. Não mostra nome, endereço, telefone nem CPF.
 * Mensagem igual para pedido inexistente e e-mail errado (não revela quais pedidos existem).
 */
import express from 'express';
import { limitar } from './limite-banco.mjs';
import { esc } from './store-markup.mjs';

const ORDER = /^[1-9][0-9]{0,17}$/;
const EMAIL = /^[^@\s]{1,64}@[^@\s]{1,190}\.[^@\s]{2,}$/;

const carrierEvents = Object.freeze({
  posted: 'Postado na transportadora',
  in_transit: 'Em trânsito',
  out_for_delivery: 'Saiu para entrega',
  delivery_attempted: 'Tentativa de entrega',
  delivered: 'Entregue',
  returning: 'Em devolução',
  returned: 'Devolvido ao remetente',
  exception: 'Ocorrência na entrega',
});

/** Links oficiais conhecidos. Para as demais, o cliente usa o código no site da transportadora. */
const officialTracking = (carrier) => /^correios$/i.test(String(carrier).trim()) ? 'https://rastreamento.correios.com.br/app/index.php' : null;

const when = (value) => value ? new Date(value).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' }) : '';

export function trackingForm({ pedido = '', email = '', error = '' } = {}) {
  return `<form class="tracking-form" method="post" action="/rastrear-pedido" novalidate>
    ${error ? `<p class="notice notice--error" role="alert">${esc(error)}</p>` : ''}
    <label>Número do pedido<input name="pedido" inputmode="numeric" maxlength="18" required autocomplete="off" value="${esc(pedido)}" placeholder="Ex.: 1024"></label>
    <label>E-mail usado na compra<input name="email" type="email" maxlength="200" required autocomplete="email" value="${esc(email)}"></label>
    <button class="button button--primary">Consultar pedido</button>
    <p class="muted">O número do pedido aparece na página de confirmação da compra.</p>
  </form>`;
}

/** Monta as etapas a partir do que foi registrado. Etapa sem data só aparece como concluída se uma posterior aconteceu. */
export function trackingSteps({ createdAt, history, shipment, events }) {
  const at = (status) => history.find((h) => h.status === status)?.at ?? null;
  const carrierAt = (status) => events.find((e) => e.status === status)?.at ?? null;
  const steps = [
    { key: 'received', label: 'Pedido recebido', at: at('awaiting_payment') ?? createdAt },
    { key: 'paid', label: 'Pagamento confirmado', at: at('confirmed') },
    { key: 'preparing', label: 'Em preparação', at: at('preparing') },
    { key: 'shipped', label: 'Enviado', at: at('shipped') ?? shipment?.shipped_at ?? null },
    { key: 'in_transit', label: 'Em trânsito', at: at('in_transit') ?? carrierAt('in_transit') },
    { key: 'out_for_delivery', label: 'Saiu para entrega', at: carrierAt('out_for_delivery'), optional: true },
    { key: 'delivered', label: 'Entregue', at: at('delivered') ?? carrierAt('delivered') },
  ];
  let reached = -1;
  steps.forEach((s, i) => { if (s.at) reached = i; });
  // "Saiu para entrega" só existe se a transportadora informou; as demais ficam como próximas etapas.
  return steps.map((s, i) => ({ ...s, done: Boolean(s.at) || i < reached })).filter((s) => !s.optional || s.at);
}

export function createPublicTracking({ db, render, limit = 10 }) {
  const router = express.Router();
  const form = express.urlencoded({ extended: false, limit: '2kb', parameterLimit: 4 });
  const limiter = limitar('rastreio', { windowMs: 60_000, limit, standardHeaders: 'draft-8', legacyHeaders: false,
    handler: (_req, res) => page(res, trackingForm({ error: 'Muitas consultas seguidas. Aguarde um minuto e tente de novo.' }), 429) });

  function page(res, inner, status = 200) {
    res.set('Cache-Control', 'private, no-store');
    render(res, {
      title: 'Acompanhe seu pedido',
      description: 'Consulte a situação e a entrega do seu pedido.',
      body: '<article class="wrap block page"><nav class="crumb" aria-label="Você está em"><a href="/">Início</a><span>/</span><span>Acompanhe seu pedido</span></nav>' +
        `<h1 class="page-title">ACOMPANHE SEU PEDIDO</h1><div class="tracking-shell" aria-live="polite">${inner}</div></article>`,
    }, status);
  }

  router.post('/rastrear-pedido', limiter, form, async (req, res, next) => {
    const pedido = String(req.body?.pedido ?? '').replace(/\D/g, '').slice(0, 18);
    const email = String(req.body?.email ?? '').trim().toLowerCase().slice(0, 200);
    if (!ORDER.test(pedido) || !EMAIL.test(email)) {
      return page(res, trackingForm({ pedido, email, error: 'Informe o número do pedido e o e-mail usado na compra.' }), 422);
    }
    try {
      const { rows: [o] } = await db.query(
        `SELECT o.id, o.order_number::text AS numero, o.status, o.created_at
         FROM sports.orders o JOIN sports.order_private_details d ON d.order_id = o.id
         WHERE o.order_number = $1::bigint AND lower(d.buyer_email) = $2`, [pedido, email]);
      if (!o) return page(res, trackingForm({ pedido, email, error: 'Não encontramos um pedido com esse número e e-mail. Confira os dados.' }), 404);
      const [{ rows: history }, { rows: [shipment] }, { rows: events }] = await Promise.all([
        db.query('SELECT status::text, min(created_at) AS at FROM sports.order_history WHERE order_id = $1 GROUP BY status', [o.id]),
        db.query('SELECT carrier, tracking_code, shipped_at FROM sports.shipments WHERE order_id = $1 AND shipped_at IS NOT NULL', [o.id]),
        db.query(`SELECT carrier_public_status::text AS status, occurred_at AS at FROM sports.tracking_events
                  WHERE order_id = $1 AND carrier_public_status IS NOT NULL AND occurred_at <= now() ORDER BY occurred_at DESC LIMIT 50`, [o.id]),
      ]);
      page(res, result({ o, history, shipment, events }) + '<p><a class="link-button" href="/rastrear-pedido">Consultar outro pedido</a></p>');
    } catch (error) {
      console.error('rastreio.erro', error?.code ?? 'SEM_CODIGO');
      page(res, trackingForm({ pedido, email, error: 'Não foi possível consultar agora. Tente novamente em instantes.' }), 503);
    }
  });
  return router;
}

function result({ o, history, shipment, events }) {
  const head = `<p class="kicker">Pedido nº ${esc(o.numero)}</p>`;
  if (o.status === 'cancelled' || o.status === 'refunded') {
    return head + `<div class="notice"><strong>${o.status === 'cancelled' ? 'Pedido cancelado' : 'Pedido reembolsado'}</strong><p>Se tiver dúvidas, fale com o atendimento informando o número do pedido.</p></div>`;
  }
  if (o.status === 'awaiting_payment') {
    return head + '<div class="notice"><strong>Aguardando pagamento</strong><p>O pedido segue para preparação assim que o pagamento for confirmado. Se o prazo para pagar terminou, você pode refazer o pedido pela página da compra.</p></div>';
  }
  const steps = trackingSteps({ createdAt: o.created_at, history, shipment, events });
  const current = [...steps].reverse().find((s) => s.done);
  const link = shipment && officialTracking(shipment.carrier);
  return head + `<h2 class="tracking-status">${esc(current?.label ?? 'Pedido recebido')}</h2>` +
    '<ol class="tracking-steps">' + steps.map((s) =>
      `<li class="${s.done ? 'is-done' : ''}"><span class="dot" aria-hidden="true"></span><div><strong>${esc(s.label)}</strong>${s.at ? `<small>${esc(when(s.at))}</small>` : ''}</div></li>`).join('') + '</ol>' +
    (shipment ? `<div class="tracking-shipment"><p><span>Transportadora</span><strong>${esc(shipment.carrier)}</strong></p>` +
      `<p><span>Código de rastreio</span><strong class="code">${esc(shipment.tracking_code)}</strong></p>` +
      (link ? `<p><a class="button button--ghost" href="${esc(link)}" target="_blank" rel="noopener">Ver no site dos Correios</a></p>` :
        '<p class="muted">Use o código no site da transportadora para ver as movimentações detalhadas.</p>') + '</div>'
      : '<p class="muted">O código de rastreio aparece aqui assim que o pedido for enviado.</p>') +
    (events.length ? '<h3>Movimentações da transportadora</h3><ul class="tracking-events">' + events.map((e) =>
      `<li><strong>${esc(carrierEvents[e.status] ?? 'Atualização')}</strong><small>${esc(when(e.at))}</small></li>`).join('') + '</ul>' : '');
}
