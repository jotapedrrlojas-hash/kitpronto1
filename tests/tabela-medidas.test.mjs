import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeHome, normalizeSizeCharts, defaultSizeCharts } from '../server/vitrine-data.mjs';

test('Tabelas de medidas: padrão Adidas, edição do painel limpa e lista vazia vale', () => {
  assert.deepEqual(normalizeHome({ topbar: { active: true } }).size_charts, defaultSizeCharts(), 'sem nada salvo, vale a tabela Adidas');
  const [nike] = normalizeSizeCharts([{ name: 'Nike', rows: [['40', '41', '8', '26', 'extra'], ['', '1', '2', '3'], 'lixo', ['41', '42 <b>', '9', '26.5']] }]);
  assert.equal(nike.key, 'nike');
  assert.deepEqual(nike.rows, [['40', '41', '8', '26'], ['41', '42 <b>', '9', '26.5']], 'só 4 colunas; linha sem BR some; o texto é escapado na página');
  assert.deepEqual(normalizeHome({ topbar: { active: true }, size_charts: [] }).size_charts, [], 'apagar todas as tabelas no painel vale');
});
