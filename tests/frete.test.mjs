import test from 'node:test';
import assert from 'node:assert/strict';
import { deliveryDaysRange, deliveryDaysText, shippingOptions, site } from '../server/store-config.mjs';
import { validCep, quoteShipping, shippingLine, shippingCalcBox, deliveryWindow, addDeliveryDays, isDeliveryDay, nationalHolidays, todayInBrazil } from '../server/frete.mjs';

test('prazos de frete em dias (já incluem a preparação do pedido)', () => {
  assert.deepEqual(shippingOptions.map((o) => [o.id, o.cents, o.minDays, o.maxDays, o.prazo]),
    [['gratis', 0, 8, 10, '8 a 10 dias'], ['expresso', 3000, null, 3, 'até 3 dias']]);
  assert.equal(site.deliveryEstimate, '8 a 10 dias (frete grátis) ou até 3 dias (frete expresso)');
  assert.deepEqual(deliveryDaysRange('5-7', null), { minDays: 5, maxDays: 7 });
  assert.deepEqual(deliveryDaysRange('5 a 7', null), { minDays: 5, maxDays: 7 });
  assert.deepEqual(deliveryDaysRange('4', null), { minDays: null, maxDays: 4 });
  assert.deepEqual(deliveryDaysRange('3-3', null), { minDays: null, maxDays: 3 });
  for (const bad of ['', '7-5', '0', 'dez', '1-2-3', undefined]) assert.equal(deliveryDaysRange(bad, 'padrão'), 'padrão', String(bad));
  assert.equal(deliveryDaysText({ maxDays: 1 }), 'até 1 dia');
});

test('cotação: CEP com 8 dígitos, itens obrigatórios e "Grátis" só com preço zero', () => {
  assert.equal(validCep('01001-000'), '01001000');
  assert.equal(validCep(' 01001000 '), '01001000');
  for (const bad of ['0100100', '010010000', '01001-00a', '00000-000', '01.001-000', null]) assert.equal(validCep(bad), null, String(bad));
  assert.deepEqual(quoteShipping({ cep: '123', items: [{ quantity: 1 }] }), { error: 'cep' });
  assert.deepEqual(quoteShipping({ cep: '01001000', items: [] }), { error: 'itens' });
  const q = quoteShipping({ cep: '01001000', items: [{ sku: 'A', quantity: 1 }] });
  assert.equal(q.cep, '01001-000');
  assert.deepEqual(q.opcoes.map((o) => o.linha), ['Frete grátis · Grátis · 8 a 10 dias', 'Frete expresso · R$ 30,00 · até 3 dias']);
  // Se a regra mudar (ex.: o frete "grátis" passar a custar), o rótulo acompanha o preço, não o nome.
  const paid = { name: 'Entrega padrão', cents: 1990, prazo: '5 a 7 dias úteis' };
  assert.equal(shippingLine(paid), 'Entrega padrão · R$ 19,90 · 5 a 7 dias úteis');
  assert.equal(quoteShipping({ cep: '01001000', items: [{ quantity: 1 }], options: [{ ...paid, id: 'p', minDays: 5, maxDays: 7 }] }).opcoes[0].gratis, false);
  assert.match(shippingCalcBox({ origem: 'carrinho' }), /id="cep-calc-carrinho"/);
});

test('previsão de entrega: sábado e domingo contam, só feriados nacionais ficam de fora (fuso de São Paulo)', () => {
  const sunday = new Date('2026-12-13T15:00:00Z');
  const [gratis, expresso] = shippingOptions;
  // Começa em 14/12: 8º dia = 21/12, 10º = 23/12; expresso 3º = 16/12.
  assert.deepEqual(deliveryWindow(gratis, sunday), { de: '2026-12-21', ate: '2026-12-23', texto: 'Receba entre 21/12 e 23/12' });
  assert.deepEqual(deliveryWindow(expresso, sunday), { de: null, ate: '2026-12-16', texto: 'Receba até 16/12' });
  // Natal no meio: a partir de 20/12, 25/12 não conta → 10º dia = 31/12.
  assert.equal(deliveryWindow(gratis, new Date('2026-12-20T15:00:00Z')).ate, '2026-12-31');
  // Pagamento em 01/01 (feriado): 02/01 (sábado) já é o 1º dia → 09/01 a 11/01; expresso até 04/01.
  const newYear = new Date('2027-01-01T13:00:00Z');
  assert.equal(deliveryWindow(gratis, newYear).texto, 'Receba entre 09/01 e 11/01');
  assert.equal(deliveryWindow(expresso, newYear).texto, 'Receba até 04/01');
  // Sexta à noite em São Paulo (já sábado em UTC) ainda conta como sexta.
  assert.equal(todayInBrazil(new Date('2026-12-19T01:30:00Z')), '2026-12-18');
  assert.equal(addDeliveryDays('2026-12-31', 1), '2027-01-02', '01/01 pula, sábado conta');
  assert.deepEqual([...nationalHolidays(2026)].sort(), ['2026-01-01', '2026-04-03', '2026-04-21', '2026-05-01', '2026-09-07',
    '2026-10-12', '2026-11-02', '2026-11-15', '2026-11-20', '2026-12-25']);
  assert.ok(nationalHolidays(2027).has('2027-03-26'), 'Sexta-feira Santa de 2027');
  assert.equal(isDeliveryDay('2026-12-19'), true, 'sábado');
  assert.equal(isDeliveryDay('2026-12-20'), true, 'domingo');
  assert.equal(isDeliveryDay('2026-12-25'), false, 'Natal');
  const q = quoteShipping({ cep: '01001000', items: [{ quantity: 1 }], now: sunday });
  assert.equal(q.calculadoEm, '2026-12-13');
  assert.equal(q.opcoes[0].previsao.texto, 'Receba entre 21/12 e 23/12');
});
