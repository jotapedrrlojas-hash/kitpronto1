/**
 * Cotação de entrega pelo CEP: a mesma regra de preço e prazo da finalização (opções de store-config.mjs).
 *
 * - Só leitura: consultar um CEP não cria pedido, cobrança, reserva nem solicitação de envio.
 * - Hoje a tabela é fixa e vale para todo o Brasil: o CEP é validado (8 dígitos) e os itens precisam existir
 *   e estar disponíveis, mas o preço e o prazo não variam por CEP, item ou quantidade. Se a loja passar a cotar
 *   com transportadora, a troca acontece aqui e vale para a página de produto, o carrinho e a finalização.
 * - "Grátis" só aparece quando o preço da opção vigente é zero.
 */
import { shippingOptions } from './store-config.mjs';
import { icon } from './store-markup.mjs';

const brlFormat = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const brl = (cents) => brlFormat.format(Number(cents) / 100);

/** CEP com exatamente 8 dígitos (aceita "00000-000"). Devolve só os dígitos, ou null. */
export function validCep(value) {
  const raw = String(value ?? '').trim();
  if (raw.length > 9 || !/^\d{5}-?\d{3}$/.test(raw)) return null;
  const d = raw.replace('-', '');
  return /^0{8}$/.test(d) ? null : d;
}
export const formatCep = (d) => `${d.slice(0, 5)}-${d.slice(5)}`;

/* ---------- Calendário de entrega: todos os dias contam (a transportadora entrega no fim de semana), menos feriados nacionais ---------- */

/** Data de hoje (AAAA-MM-DD) no fuso da loja (America/Sao_Paulo). */
export function todayInBrazil(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
const iso = (d) => d.toISOString().slice(0, 10);
const utc = (y, m, d) => new Date(Date.UTC(y, m - 1, d));
/** Domingo de Páscoa (algoritmo de Meeus/Jones/Butcher). */
function easter(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return utc(y, month, day);
}
/** Datas extras sem entrega (ex.: Carnaval), configuráveis: FRETE_FERIADOS_EXTRAS="2027-02-08,2027-02-09". */
const extraHolidays = new Set(String(process.env.FRETE_FERIADOS_EXTRAS ?? '').split(',').map((x) => x.trim()).filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x)));
const holidayCache = new Map();
/**
 * Feriados nacionais (Lei 662/1949, Lei 6.802/1980, Lei 14.759/2023) e Sexta-feira Santa:
 * 1/1, Sexta-feira Santa, 21/4, 1/5, 7/9, 12/10, 2/11, 15/11, 20/11 e 25/12.
 * Pontos facultativos (Carnaval, Corpus Christi) e feriados estaduais/municipais não entram; use FRETE_FERIADOS_EXTRAS.
 */
export function nationalHolidays(year) {
  if (!holidayCache.has(year)) {
    const fixed = ['01-01', '04-21', '05-01', '09-07', '10-12', '11-02', '11-15', '11-20', '12-25'].map((md) => `${year}-${md}`);
    const goodFriday = easter(year); goodFriday.setUTCDate(goodFriday.getUTCDate() - 2);
    holidayCache.set(year, new Set([...fixed, iso(goodFriday)]));
  }
  return holidayCache.get(year);
}
/** Dia de entrega: qualquer dia, inclusive sábado e domingo, que não seja feriado nacional (nem data extra configurada). */
export function isDeliveryDay(day) {
  const d = typeof day === 'string' ? new Date(day + 'T00:00:00Z') : day;
  const key = iso(d);
  return !nationalHolidays(d.getUTCFullYear()).has(key) && !extraHolidays.has(key);
}
/** n dias de entrega depois de `from` (AAAA-MM-DD; o próprio dia não conta). Devolve AAAA-MM-DD. */
export function addDeliveryDays(from, n) {
  const d = new Date(String(from).slice(0, 10) + 'T00:00:00Z');
  for (let left = n; left > 0;) { d.setUTCDate(d.getUTCDate() + 1); if (isDeliveryDay(d)) left--; }
  return iso(d);
}
const dm = (day) => `${day.slice(8, 10)}/${day.slice(5, 7)}`;
/**
 * Previsão de entrega para quem paga hoje: { de, ate, texto }. Conta a partir do dia seguinte ao de hoje
 * (fuso de São Paulo). "Receba entre 23/12 e 28/12" ou "Receba até 16/12".
 */
export function deliveryWindow(option, now = new Date()) {
  const today = todayInBrazil(now);
  const max = option.maxDays ?? option.days;
  const ate = addDeliveryDays(today, max);
  const de = option.minDays ? addDeliveryDays(today, option.minDays) : null;
  return { de, ate, texto: de && de !== ate ? `Receba entre ${dm(de)} e ${dm(ate)}` : `Receba até ${dm(ate)}` };
}

export const shippingPriceText = (cents) => (cents === 0 ? 'Grátis' : brl(cents));
/** "Frete expresso · R$ 30,00 · até 3 dias" */
export const shippingLine = (o) => `${o.name} · ${shippingPriceText(o.cents)} · ${o.prazo}`;

/**
 * @param {{ cep: string, items: { sku: string, quantity: number }[], options?: typeof shippingOptions, now?: Date }} input
 * @returns {{ error: 'cep' | 'itens' } | { cep: string, opcoes: object[] }}
 */
export function quoteShipping({ cep, items, options = shippingOptions, now = new Date() }) {
  const digits = validCep(cep);
  if (!digits) return { error: 'cep' };
  if (!Array.isArray(items) || !items.length || items.some((i) => !(i.quantity >= 1))) return { error: 'itens' };
  return {
    cep: formatCep(digits),
    opcoes: options.map((o) => ({
      id: o.id, nome: o.name, centavos: o.cents, preco: shippingPriceText(o.cents), gratis: o.cents === 0,
      diasMin: o.minDays ?? null, diasMax: o.maxDays, prazo: o.prazo, linha: shippingLine(o),
      previsao: deliveryWindow(o, now),
    })),
    calculadoEm: todayInBrazil(now),
  };
}

/**
 * Bloco "Calcular entrega" (página de produto e carrinho). Fica oculto sem JavaScript: a compra não depende dele.
 * origem 'produto' cota o produto/numeração/quantidade escolhidos no formulário #comprar; 'carrinho', os itens do carrinho.
 */
export function shippingCalcBox({ origem = 'produto' } = {}) {
  const id = origem === 'carrinho' ? 'cep-calc-carrinho' : 'cep-calc';
  return `<section class="ship-calc" data-ship-calc data-origem="${origem === 'carrinho' ? 'carrinho' : 'produto'}" aria-labelledby="${id}-title" hidden>` +
    `<h2 id="${id}-title">${icon('truck', 18)} Calcular entrega</h2>` +
    `<form novalidate><label class="visually-hidden" for="${id}">CEP de entrega</label>` +
    `<input id="${id}" name="cep" inputmode="numeric" autocomplete="postal-code" maxlength="9" placeholder="00000-000" aria-describedby="${id}-help">` +
    '<button class="button button--dark" type="submit">Calcular</button></form>' +
    `<p class="ship-help" id="${id}-help">Digite o CEP para ver o valor do frete e o prazo de entrega${origem === 'carrinho' ? ' para os itens do carrinho' : ''}. Não precisa de cadastro.</p>` +
    '<div class="ship-out" data-ship-out role="status" aria-live="polite" aria-atomic="true"></div>' +
    '<p class="ship-place"><a href="https://buscacepinter.correios.com.br/app/endereco/index.php" target="_blank" rel="noopener">Não sei meu CEP</a></p></section>';
}
