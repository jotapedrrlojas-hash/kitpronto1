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

export const shippingPriceText = (cents) => (cents === 0 ? 'Grátis' : brl(cents));
/** "Frete expresso · R$ 30,00 · até 3 dias úteis" */
export const shippingLine = (o) => `${o.name} · ${shippingPriceText(o.cents)} · ${o.prazo}`;

/**
 * @param {{ cep: string, items: { sku: string, quantity: number }[], options?: typeof shippingOptions }} input
 * @returns {{ error: 'cep' | 'itens' } | { cep: string, opcoes: object[] }}
 */
export function quoteShipping({ cep, items, options = shippingOptions }) {
  const digits = validCep(cep);
  if (!digits) return { error: 'cep' };
  if (!Array.isArray(items) || !items.length || items.some((i) => !(i.quantity >= 1))) return { error: 'itens' };
  return {
    cep: formatCep(digits),
    opcoes: options.map((o) => ({
      id: o.id, nome: o.name, centavos: o.cents, preco: shippingPriceText(o.cents), gratis: o.cents === 0,
      diasMin: o.minDays ?? null, diasMax: o.maxDays, diasUteis: true, prazo: o.prazo, linha: shippingLine(o),
    })),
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
    `<p class="ship-help" id="${id}-help">Digite o CEP para ver o valor do frete e o prazo em dias úteis${origem === 'carrinho' ? ' para os itens do carrinho' : ''}. Não precisa de cadastro.</p>` +
    '<div class="ship-out" data-ship-out role="status" aria-live="polite" aria-atomic="true"></div>' +
    '<p class="ship-place"><a href="https://buscacepinter.correios.com.br/app/endereco/index.php" target="_blank" rel="noopener">Não sei meu CEP</a></p></section>';
}
