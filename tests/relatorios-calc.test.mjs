import test from 'node:test';
import assert from 'node:assert/strict';
import { resultado, etapasFunil } from '../admin-web/relatorios-calc.mjs';

test('result: revenue includes Pix avulso, profit discounts costs, ads and fixed cost', () => {
  const r = resultado({ pedidos_valor: 41500, pix_avulso: 5000, custo_produtos: 8000, taxas: 1065, impostos: 2490, frete: 1500, anuncios: 22000, custo_fixo: 1000, anterior: 31000 });
  assert.equal(r.faturamento, 46500);
  assert.equal(r.lucro, 46500 - 13055 - 22000 - 1000);
  assert.equal(r.roas, 46500 / 22000);
  assert.equal(r.variacao, 0.5);
  assert.equal(resultado({}).roas, null);
  assert.equal(resultado({}).margem, null);
});

test('funnel steps with rate over the previous step', () => {
  const e = etapasFunil({ visitantes: 100, produto: 50, carrinho: 10, checkout: 5 }, 2);
  assert.deepEqual(e.map((x) => x.taxa), [null, 0.5, 0.2, 0.5, 0.4]);
  assert.equal(etapasFunil(null, 0)[1].taxa, null);
});
