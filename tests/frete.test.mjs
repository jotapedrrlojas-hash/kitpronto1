import test from 'node:test';
import assert from 'node:assert/strict';
import { businessDaysRange, businessDaysText, shippingOptions, site } from '../server/store-config.mjs';
import { validCep, quoteShipping, shippingLine, shippingCalcBox, deliveryWindow, addBusinessDays, isBusinessDay, nationalHolidays, todayInBrazil } from '../server/frete.mjs';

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

test('previsão de entrega: dias úteis sem sábados, domingos e feriados nacionais, a partir de hoje em São Paulo', () => {
  const sunday = new Date('2026-12-13T15:00:00Z');
  const [gratis, expresso] = shippingOptions;
  // 14–18 e 21–23/12 = 8 dias úteis; 24/12 = 9; 25/12 é Natal; 28/12 = 10.
  assert.deepEqual(deliveryWindow(gratis, sunday), { de: '2026-12-23', ate: '2026-12-28', texto: 'Receba entre 23/12 e 28/12' });
  assert.deepEqual(deliveryWindow(expresso, sunday), { de: null, ate: '2026-12-16', texto: 'Receba até 16/12' });
  // Sexta à noite em São Paulo (já sábado em UTC) ainda conta como sexta.
  assert.equal(todayInBrazil(new Date('2026-12-19T01:30:00Z')), '2026-12-18');
  assert.equal(deliveryWindow(expresso, new Date('2026-12-19T01:30:00Z')).ate, '2026-12-23');
  // Virada do ano: 31/12 (qui) → 01/01 feriado, 02–03 fim de semana → 04/01.
  assert.equal(addBusinessDays('2026-12-31', 1), '2027-01-04');
  assert.deepEqual([...nationalHolidays(2026)].sort(), ['2026-01-01', '2026-04-03', '2026-04-21', '2026-05-01', '2026-09-07',
    '2026-10-12', '2026-11-02', '2026-11-15', '2026-11-20', '2026-12-25']);
  assert.ok(nationalHolidays(2027).has('2027-03-26'), 'Sexta-feira Santa de 2027');
  assert.equal(isBusinessDay('2026-12-19'), false, 'sábado');
  assert.equal(isBusinessDay('2026-12-20'), false, 'domingo');
  assert.equal(isBusinessDay('2026-12-25'), false, 'Natal');
  assert.equal(isBusinessDay('2026-12-24'), true);
  const q = quoteShipping({ cep: '01001000', items: [{ quantity: 1 }], now: sunday });
  assert.equal(q.calculadoEm, '2026-12-13');
  assert.equal(q.opcoes[0].previsao.texto, 'Receba entre 23/12 e 28/12');
});
