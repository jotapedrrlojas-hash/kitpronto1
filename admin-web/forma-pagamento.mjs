// Compartilhado entre o painel (navegador) e os testes (Node).
/**
 * Gateway e forma da cobrança, ex.: "Mercado Pago / Pix", "Mercado Pago / Cartão" (forma: migração 044).
 * Sem a forma (migração ainda não aplicada), mostra só o gateway.
 */
const GATEWAYS = { mercadopago: 'Mercado Pago', mercado_pago: 'Mercado Pago', stripe: 'Stripe', vizzionpay: 'VizzionPay', omegapay: 'OmegaPay', paradise: 'Paradise', manual: 'Venda manual' };
const FORMAS = { pix: 'Pix', cartao: 'Cartão', dinheiro: 'Dinheiro', transferencia: 'Transferência', link: 'Link de pagamento' };
export const gatewayForma = (gateway, forma) => (GATEWAYS[gateway] || gateway || '—') + (FORMAS[forma] ? ' / ' + FORMAS[forma] : '');
