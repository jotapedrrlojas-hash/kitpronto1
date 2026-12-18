import test from 'node:test';
import assert from 'node:assert/strict';
import { centavos, percentual, decimal, pct, dividir, somarMes, diaBr, linhasCsv, COLUNAS_CSV, TIPOS } from '../admin-web/socios-calc.mjs';

test('valor digitado vira centavos inteiros, sem arredondar', () => {
  for (const [t, c] of [['1.234,56', 123456], ['1234,5', 123450], ['R$ 10', 1000], ['0,01', 1], ['12.50', 1250], ['1.234', 123400], ['1.234.567,89', 123456789], ['0,29', 29], ['0', 0]]) assert.equal(centavos(t), c, t);
  for (const t of ['', null, 'abc', '-5', '1,234', '1.23.4', '1e3', '12,']) assert.equal(centavos(t), null, String(t));
  assert.deepEqual([decimal(123456), decimal(5), decimal(0), decimal(-150)], ['1234,56', '0,05', '0,00', '-1,50']);
});

test('percentual com até duas casas, de 0 a 100', () => {
  assert.deepEqual(['60', '33,33', '33.34%', '100', '0,5'].map(percentual), [6000, 3333, 3334, 10000, 50]);
  for (const t of ['', '100,01', '101', '-1', '33,333', 'x']) assert.equal(percentual(t), null, t);
  assert.deepEqual([pct(6000), pct(3333)], ['60%', '33,33%']);
});

test('prévia da divisão: mesma regra do banco, a soma fecha no centavo', () => {
  const v = (t, ps) => dividir(t, ps.map((percentual_bp, i) => ({ id: i, percentual_bp }))).map((p) => p.valor);
  assert.deepEqual(v(120000, [6000, 4000]), [72000, 48000]);
  assert.deepEqual(v(100, [3333, 3333, 3334]), [33, 33, 34]);
  assert.deepEqual(v(1, [5000, 5000]), [1, 0]);
  for (const t of [0, 1, 7, 9999, 120001, 99999999999]) assert.equal(v(t, [3333, 3333, 3334]).reduce((a, b) => a + b), t);
});

test('mês e dia não mudam com o fuso', () => {
  assert.deepEqual([somarMes('2026-12', 1), somarMes('2026-01', -1)], ['2027-01', '2025-12']);
  assert.equal(diaBr('2026-03-01'), '01/03/2026');
});

test('CSV do extrato: ordem, tipo, valor, situação e nada além do esperado', () => {
  const base = { socio: 'Ana', observacao: null, categoria: null, entra_no_resultado: false, sentido: null, pedido: null, criado_em: '2026-11-05T15:00:00Z', por: 'a@x.test', anulado_em: null, anulado_motivo: null, comprovantes: [] };
  const l = linhasCsv([
    { ...base, tipo: 'repasse', valor: 30000, dia: '2026-11-05', comprovantes: [{ id: '1' }] },
    { ...base, tipo: 'despesa_socio', valor: 20000, dia: '2026-10-09', categoria: 'embalagem', entra_no_resultado: true, observacao: 'Caixas; fitas "G"' },
    { ...base, tipo: 'lucro', valor: 72000, dia: '2026-10-31' },
    { ...base, tipo: 'aporte', valor: 1, dia: '2026-10-01', anulado_em: '2026-10-02', anulado_motivo: 'valor errado' },
  ]);
  assert.ok(l.every((x) => x.length === COLUNAS_CSV.length));
  assert.deepEqual(l.map((x) => [x[0], x[1], x[3], x[9]]), [['01/10/2026', 'Aporte', '0,01', 'Anulado'], ['09/10/2026', 'Despesa paga pelo sócio', '200,00', 'Válido'], ['31/10/2026', 'Parte do lucro', '720,00', 'Válido'], ['05/11/2026', 'Repasse de lucro', '300,00', 'Válido']]);
  assert.equal(l[0][4], 'Nenhum (anulado)');
  assert.deepEqual([l[1][5], l[1][6], l[3][11], l[3][13]], ['Embalagem', 'Sim, diminui', 1, '05/11/2026, 12:00']);
  assert.ok(Object.values(TIPOS).every((t) => t.length === 3));
});
