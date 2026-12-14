import test from 'node:test';
import assert from 'node:assert/strict';

// Cartão pelo Mercado Pago ligado (como na loja publicada); store-config lê as chaves ao carregar.
process.env.MERCADOPAGO_PUBLIC_KEY = 'TEST-chave-publica';
process.env.MERCADOPAGO_ACCESS_TOKEN = 'TEST-token';
const { truthfulPerk } = await import('../server/storefront.mjs');
const { cardProviderName } = await import('../server/store-config.mjs');
const { textoRegra, faltaTexto, progresso } = await import('../admin-web/regra-promocao.mjs');
const brl = (c) => 'R$ ' + (c / 100).toFixed(2).replace('.', ',');

test('Pagamento: textos do painel seguem o parcelamento real do Mercado Pago', () => {
  assert.equal(cardProviderName, 'Mercado Pago');
  const semJuros1x = { maxInterestFree: 1, last: { n: 12, installmentCents: 1832, totalCents: 21979, interestFree: false } };
  assert.equal(truthfulPerk('Em até 6x sem Juros', semJuros1x), 'Parcele em até 12x no cartão', '"sem juros" só quando a taxa é zero');
  assert.equal(truthfulPerk('Em até 6x sem Juros', { maxInterestFree: 3, last: { n: 12 } }), 'Em até 3x sem juros no cartão');
  assert.equal(truthfulPerk('Parcelamento facilitado', null), 'Cartão de crédito à vista ou parcelado');
  assert.equal(truthfulPerk('Brinde em compras acima de R$ 199', semJuros1x), null, 'brinde é da promoção do painel');
  assert.equal(truthfulPerk('Frete grátis para todo o Brasil', semJuros1x), 'Frete grátis para todo o Brasil');
});

test('Regra única: o mesmo texto da promoção no painel, na loja e no carrinho', () => {
  const c = { benefit: 'gift', scope: 'products', min_quantity: 2, min_subtotal_cents: 30000, gift: 'a Society' };
  assert.equal(textoRegra(c, brl), 'Na compra de 2 itens participantes, a partir de R$ 300,00, ganhe a Society');
  assert.equal(textoRegra({ ...c, scope: 'department', scope_value: 'chuteiras', min_subtotal_cents: 0 }, brl), 'Na compra de 2 chuteiras, ganhe a Society');
  assert.equal(textoRegra({ benefit: 'gift', scope: 'all', min_quantity: 1, gift: 'um meião' }, brl), 'Ganhe um meião em qualquer compra');
  assert.equal(textoRegra({ benefit: 'percent', value: 10, scope: 'collection', scope_value: 'premium', min_quantity: 1 }, brl), 'Na compra de 1 item da coleção Premium, ganhe 10% de desconto');
  assert.equal(faltaTexto({ benefit: 'gift', gift: 'a Society', missing_quantity: 1 }, brl), 'Falta 1 item para ganhar a Society');
  assert.equal(faltaTexto({ benefit: 'gift', gift: 'a Society', missing_quantity: 2, missing_cents: 5000 }, brl), 'Faltam 2 itens e R$ 50,00 em produtos participantes para ganhar a Society');
  assert.equal(faltaTexto({ benefit: 'gift', gift: 'a Society' }, brl), '', 'nada falta: sem aviso');
  assert.equal(progresso({ quantity: 1, min_quantity: 2, subtotal_cents: 0, min_subtotal_cents: 0 }), 50);
});
