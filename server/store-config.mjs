/**
 * Configuração pública da loja, lida apenas do ambiente do servidor.
 * Nenhum valor sensível (chaves, tokens) é exposto no HTML: aqui ficam somente
 * dados de marca, contato público e identificadores de medição condicionados
 * ao consentimento. Ver docs/PENDENCIAS.md para o que ainda precisa ser preenchido.
 */

const clean = (value, max = 200) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const digits = (value) => clean(value, 20).replace(/\D/g, '');
const env = (name) => clean(process.env[name], 500);

/** Número no formato wa.me: DDI 55 + DDD + número (10 ou 11 dígitos após o 55). */
function whatsappNumber(raw) {
  const value = digits(raw);
  if (!value) return null;
  if (/^55\d{10,11}$/.test(value)) return value;
  if (/^\d{10,11}$/.test(value)) return '55' + value;
  return null;
}

function httpsUrl(value) {
  try {
    const url = new URL(clean(value, 300));
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

function pixelId(value, pattern) {
  const id = clean(value, 64);
  return pattern.test(id) ? id : '';
}

const legalName = env('COMPANY_LEGAL_NAME');
const cnpj = digits(process.env.COMPANY_CNPJ);
const email = env('COMPANY_EMAIL');
const dpo = env('DPO_EMAIL');

export const consentMode = (() => {
  const value = env('COOKIE_CONSENT').toLowerCase();
  return ['on', 'off', 'auto'].includes(value) ? value : 'auto';
})();

const PIXEL_FORMAT = { metaPixel: /^\d{6,20}$/, tiktokPixel: /^[A-Z0-9]{8,32}$/, ga4: /^G-[A-Z0-9]{4,20}$/ };
const envAnalytics = Object.freeze({
  metaPixel: pixelId(process.env.META_PIXEL_ID, PIXEL_FORMAT.metaPixel),
  tiktokPixel: pixelId(process.env.TIKTOK_PIXEL_ID, PIXEL_FORMAT.tiktokPixel),
  ga4: pixelId(process.env.GA4_MEASUREMENT_ID, PIXEL_FORMAT.ga4),
});
/** IDs de medição em uso. A variável de ambiente vale primeiro; sem ela, vale o ID salvo no painel (migração 023). */
export const analytics = { ...envAnalytics };
export let hasAnalytics = Boolean(analytics.metaPixel || analytics.tiktokPixel || analytics.ga4);
/** De onde vem cada ID: 'env', 'painel' ou '' (desligado). */
export const analyticsSource = () => Object.fromEntries(Object.keys(envAnalytics).map((k) => [k, envAnalytics[k] ? 'env' : analytics[k] ? 'painel' : '']));
/** Cartão (Stripe) ligado: as duas chaves no formato certo e do mesmo modo (mesma regra de server/stripe-checkout.mjs). */
export const cardPayments = (() => {
  const sk = /^(?:sk|rk)_(test|live)_/.exec(env('STRIPE_SECRET_KEY')), pk = /^pk_(test|live)_/.exec(env('STRIPE_PUBLISHABLE_KEY'));
  // Mercado Pago (server/mercadopago-card.mjs): chave pública + access token.
  const mp = /^(APP_USR|TEST)-/.test(env('MERCADOPAGO_PUBLIC_KEY')) && /^(APP_USR|TEST)-/.test(env('MERCADOPAGO_ACCESS_TOKEN'));
  return Boolean((sk && pk && sk[1] === pk[1]) || mp);
})();
/** Quem processa o cartão na loja (mesma prioridade de server/app.mjs: com as chaves do Mercado Pago, ele; senão, Stripe). */
export const cardProviderName = !cardPayments ? null
  : /^(APP_USR|TEST)-/.test(env('MERCADOPAGO_PUBLIC_KEY')) && /^(APP_USR|TEST)-/.test(env('MERCADOPAGO_ACCESS_TOKEN')) ? 'Mercado Pago' : 'Stripe';
/**
 * Bandeiras de cartão exibidas na loja (ícones). Só mostre o que o gateway realmente aceita.
 * Conta Stripe no Brasil: Visa e Mastercard (a documentação da Stripe exclui American Express no Brasil e não
 * lista Elo/Hipercard). Para exibir outras, confirme no painel da Stripe e defina BANDEIRAS_CARTAO=visa,mastercard,elo,...
 */
const CARD_BRAND_KEYS = ['visa', 'mastercard', 'elo', 'amex', 'hipercard', 'diners', 'discover', 'hiper'];
export const cardBrands = !cardPayments ? [] : (() => {
  const list = env('BANDEIRAS_CARTAO').toLowerCase().split(',').map((x) => x.trim()).filter((x) => CARD_BRAND_KEYS.includes(x));
  if (list.length) return [...new Set(list)];
  // Mercado Pago (conta da loja, consultado em 12/12/2026): crédito Visa, Mastercard, Elo e American Express.
  const mp = /^(APP_USR|TEST)-/.test(env('MERCADOPAGO_PUBLIC_KEY')) && /^(APP_USR|TEST)-/.test(env('MERCADOPAGO_ACCESS_TOKEN'));
  return mp ? ['visa', 'mastercard', 'elo', 'amex'] : ['visa', 'mastercard'];
})();
/** Formas de pagamento em texto corrido. */
export const payMethodsText = cardPayments ? 'Pix ou cartão de crédito' : 'Pix';
/** O aviso só existe quando há algo não essencial para consentir. */
export let needsConsent = consentMode === 'on' || (consentMode === 'auto' && hasAnalytics);

/** Aplica os IDs salvos no painel ({ meta, tiktok, ga4 }); IDs fora do formato são ignorados. */
export function applyPanelPixels(p = {}) {
  const panel = { metaPixel: p.meta, tiktokPixel: p.tiktok, ga4: p.ga4 };
  for (const k of Object.keys(envAnalytics)) analytics[k] = envAnalytics[k] || pixelId(panel[k] ?? '', PIXEL_FORMAT[k]);
  hasAnalytics = Boolean(analytics.metaPixel || analytics.tiktokPixel || analytics.ga4);
  needsConsent = consentMode === 'on' || (consentMode === 'auto' && hasAnalytics);
}

/** Origem pública (APP_ORIGIN) para URLs canônicas e sitemap. */
export const publicOrigin = (() => {
  try {
    const url = new URL(env('APP_ORIGIN'));
    return ['https:', 'http:'].includes(url.protocol) ? url.origin : null;
  } catch { return null; }
})();

/**
 * Prazo em dias: "8-10" (de 8 a 10) ou "3" (até 3). Valor fora do formato usa o padrão.
 * Contam todos os dias, inclusive sábado e domingo; só os feriados nacionais ficam de fora (server/frete.mjs).
 * Os prazos já incluem a preparação do pedido (informado pela operação em 13/12/2026): não somar nada a eles.
 */
export function deliveryDaysRange(value, fallback) {
  const m = /^\s*(?:(\d{1,2})\s*[-a]\s*)?(\d{1,2})\s*$/.exec(typeof value === 'string' ? value : '');
  const min = m?.[1] ? Number(m[1]) : null, max = m ? Number(m[2]) : 0;
  return m && max >= 1 && (min === null || (min >= 1 && min <= max)) ? { minDays: min === max ? null : min, maxDays: max } : fallback;
}
/** "8 a 10 dias" ou "até 3 dias". */
export const deliveryDaysText = ({ minDays, maxDays }) =>
  minDays ? `${minDays} a ${maxDays} dias` : `até ${maxDays} ${maxDays === 1 ? 'dia' : 'dias'}`;
const shippingOption = (id, name, cents, range) => Object.freeze({
  id, name, cents, ...range,
  /** Compatibilidade: prazo máximo em dias. */
  days: range.maxDays, prazo: deliveryDaysText(range),
});

/**
 * Opções de frete da loja (tabela fixa, a mesma para todo o Brasil): única fonte de preço e prazo para a página
 * de produto (cotação por CEP, server/frete.mjs), o carrinho, a finalização e o pós-venda.
 * Preços informados pela operação em 06/12/2026; prazos em dias após a confirmação do pagamento
 * (a transportadora entrega no fim de semana; só feriado nacional não conta), ajustáveis por FRETE_GRATIS_DIAS e FRETE_EXPRESSO_DIAS (ex.: "8-10", "3").
 */
export const shippingOptions = Object.freeze([
  shippingOption('gratis', 'Frete grátis', 0, deliveryDaysRange(process.env.FRETE_GRATIS_DIAS, { minDays: 8, maxDays: 10 })),
  shippingOption('expresso', 'Frete expresso', 3000, deliveryDaysRange(process.env.FRETE_EXPRESSO_DIAS, { minDays: null, maxDays: 3 })),
]);

export const site = {
  name: 'SportsChuteiras',
  slogan: 'O futebol começa nos seus pés.',
  description: 'Chuteiras de campo, society, futsal e trava mista para quem leva o jogo a sério.',
  deliveryEstimate: env('DELIVERY_ESTIMATE') || shippingOptions.map((o) => `${o.prazo} (${o.name.toLowerCase()})`).join(' ou '),
  whatsapp: whatsappNumber(process.env.WHATSAPP_NUMBER),
  email: email || null,
  company: {
    legalName: legalName || null,
    cnpj: cnpj.length === 14 ? cnpj : null,
    address: env('COMPANY_ADDRESS') || null,
    email: email || null,
    dpo: /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(dpo) ? dpo : null,
  },
  social: {
    instagram: httpsUrl(process.env.SOCIAL_INSTAGRAM_URL),
    tiktok: httpsUrl(process.env.SOCIAL_TIKTOK_URL),
  },
  support: {
    hours: env('SUPPORT_HOURS') || 'Segunda a sexta, das 9h às 18h',
  },
};

export const rastrocode = {
  apiKey: env('RASTROCODE_API_KEY') || null,
  baseUrl: (() => {
    try {
      const url = new URL(env('RASTROCODE_API_BASE_URL') || 'https://app.rastrocode.site');
      return url.protocol === 'https:' ? url.origin : 'https://app.rastrocode.site';
    } catch { return 'https://app.rastrocode.site'; }
  })(),
  /** Identificador público do widget, fornecido pela Rastrocode. Não alterar. */
  widgetSrc: (() => {
    const raw = env('RASTROCODE_WIDGET_SRC') || 'https://app.rastrocode.site/widget/dd9ec637-ef4d-11f1-b8e8-0050565c05b3.js';
    try {
      const url = new URL(raw);
      return url.protocol === 'https:' ? url.href : null;
    } catch { return null; }
  })(),
  trackerPage: '/rastrear-pedido',
};

/** Link de atendimento com mensagem inicial. Sem número configurado, não há botão. */
/**
 * Nome com que o recebedor do Pix do Mercado Pago aparece no app do banco (MERCADOPAGO_PIX_RECEBEDOR).
 * Só preencha depois de conferir num pagamento real; vazio, a tela do Pix não cita nome (nunca deduzido do QR Code).
 */
export const pixRecipientName = (() => {
  const v = env('MERCADOPAGO_PIX_RECEBEDOR').replace(/\s+/g, ' ').trim();
  return /^[\p{L}][\p{L}0-9 .,'&-]{2,79}$/u.test(v) ? v : '';
})();

export function whatsappLink(message) {
  if (!site.whatsapp) return null;
  const text = typeof message === 'string' && message.trim() ? message.trim().slice(0, 400) : 'Olá! Vim pelo site da SportsChuteiras e gostaria de tirar uma dúvida.';
  return `https://wa.me/${site.whatsapp}?text=${encodeURIComponent(text)}`;
}

/** Lista operacional do que ainda depende de configuração real. */
export function pendingConfiguration() {
  const missing = [];
  if (!site.whatsapp) missing.push('WHATSAPP_NUMBER (DDI+DDD+número) para o botão de atendimento');
  if (!site.company.legalName) missing.push('COMPANY_LEGAL_NAME (razão social ou nome empresarial)');
  if (!site.company.cnpj) missing.push('COMPANY_CNPJ');
  if (!site.company.address) missing.push('COMPANY_ADDRESS (endereço comercial ou de contato)');
  if (!site.company.email) missing.push('COMPANY_EMAIL (e-mail oficial de atendimento)');
  if (!site.company.dpo) missing.push('DPO_EMAIL (responsável pelo tratamento de dados / LGPD)');
  if (!rastrocode.apiKey) missing.push('RASTROCODE_API_KEY (nova chave, após revogar a comprometida)');
  if (!hasAnalytics) missing.push('META_PIXEL_ID / TIKTOK_PIXEL_ID / GA4_MEASUREMENT_ID (medição)');
  missing.push('Provedor de e-mail transacional e provedor oficial de WhatsApp Business');
  missing.push('Dados fiscais para emissão de nota');
  return missing;
}
