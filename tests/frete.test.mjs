import test from 'node:test';
import assert from 'node:assert/strict';
import { businessDaysRange, businessDaysText, shippingOptions, site } from '../server/store-config.mjs';
import { validCep, quoteShipping, shippingLine, shippingCalcBox } from '../server/frete.mjs';

test('prazos de frete em dias úteis (já incluem a preparação do pedido)', () => {
  assert.deepEqual(shippingOptions.map((o) => [o.id, o.cents, o.minDays, o.maxDays, o.prazo]),
    [['gratis', 0, 8, 10, '8 a 10 dias úteis'], ['expresso', 3000, null, 3, 'até 3 dias úteis']]);
  assert.equal(site.deliveryEstimate, '8 a 10 dias úteis (frete grátis) ou até 3 dias úteis (frete expresso)');
  assert.deepEqual(businessDaysRange('5-7', null), { minDays: 5, maxDays: 7 });
  assert.deepEqual(businessDaysRange('5 a 7', null), { minDays: 5, maxDays: 7 });
  assert.deepEqual(businessDaysRange('4', null), { minDays: null, maxDays: 4 });
  assert.deepEqual(businessDaysRange('3-3', null), { minDays: null, maxDays: 3 });
  for (const bad of ['', '7-5', '0', 'dez', '1-2-3', undefined]) assert.equal(businessDaysRange(bad, 'padrão'), 'padrão', String(bad));
  assert.equal(businessDaysText({ maxDays: 1 }), 'até 1 dia útil');
});

test('cotação: CEP com 8 dígitos, itens obrigatórios e "Grátis" só com preço zero', () => {
  assert.equal(validCep('01001-000'), '01001000');
  assert.equal(validCep(' 01001000 '), '01001000');
  for (const bad of ['0100100', '010010000', '01001-00a', '00000-000', '01.001-000', null]) assert.equal(validCep(bad), null, String(bad));
  assert.deepEqual(quoteShipping({ cep: '123', items: [{ quantity: 1 }] }), { error: 'cep' });
  assert.deepEqual(quoteShipping({ cep: '01001000', items: [] }), { error: 'itens' });
  const q = quoteShipping({ cep: '01001000', items: [{ sku: 'A', quantity: 1 }] });
  assert.equal(q.cep, '01001-000');
  assert.deepEqual(q.opcoes.map((o) => o.linha), ['Frete grátis · Grátis · 8 a 10 dias úteis', 'Frete expresso · R$ 30,00 · até 3 dias úteis']);
  // Se a regra mudar (ex.: o frete "grátis" passar a custar), o rótulo acompanha o preço, não o nome.
  const paid = { name: 'Entrega padrão', cents: 1990, prazo: '5 a 7 dias úteis' };
  assert.equal(shippingLine(paid), 'Entrega padrão · R$ 19,90 · 5 a 7 dias úteis');
  assert.equal(quoteShipping({ cep: '01001000', items: [{ quantity: 1 }], options: [{ ...paid, id: 'p', minDays: 5, maxDays: 7 }] }).opcoes[0].gratis, false);
  assert.match(shippingCalcBox({ origem: 'carrinho' }), /id="cep-calc-carrinho"/);
});
