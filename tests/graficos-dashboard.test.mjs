// Contas do Dashboard (gráfico de linha, variações dos cartões e pedidos por situação).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { periodoAnterior, baldes, encaixar, variacao, escalaY, rotulosX, proporcoes, metaRoas } from '../admin-web/graficos-calc.mjs';

test('período anterior tem o mesmo tamanho e termina no dia antes do início', () => {
  assert.deepEqual(periodoAnterior('2026-11-19', '2026-12-18'), ['2026-10-20', '2026-11-18']);
  assert.deepEqual(periodoAnterior('2026-12-18', '2026-12-18'), ['2026-12-17', '2026-12-17']);
  assert.deepEqual(periodoAnterior('2026-03-01', '2026-03-31'), ['2026-01-29', '2026-02-28']);
});

test('baldes por dia, semana (segunda, como o banco) e mês', () => {
  assert.deepEqual(baldes('2026-12-16', '2026-12-18'), ['2026-12-16', '2026-12-17', '2026-12-18']);
  // 2026-12-18 é sexta: a semana começa na segunda 14/12.
  assert.deepEqual(baldes('2026-12-18', '2026-12-28', 'week'), ['2026-12-14', '2026-12-21', '2026-12-28']);
  assert.deepEqual(baldes('2025-12-19', '2026-02-10', 'month'), ['2025-12-01', '2026-01-01', '2026-02-01']);
});

test('encaixar põe zero nos baldes sem pagamento e lê o campo pedido', () => {
  const serie = [{ periodo: '2026-12-17T00:00:00', recebido: '1500', pagamentos: 2 }];
  const k = ['2026-12-16', '2026-12-17'];
  assert.deepEqual(encaixar(serie, k), [0, 1500]);
  assert.deepEqual(encaixar(serie, k, 'pagamentos'), [0, 2]);
  assert.deepEqual(encaixar(null, k), [0, 0]);
});

test('variação: sem base volta null; negativo usa o valor absoluto', () => {
  assert.equal(variacao(150, 100), 50);
  assert.equal(variacao(50, 100), -50);
  assert.equal(variacao(10, 0), null);
  assert.equal(variacao(-50, -100), 50);
  assert.equal(variacao(5, undefined), null);
});

test('escala do eixo Y fica em números redondos', () => {
  assert.deepEqual(escalaY(31990).marcas, [0, 10000, 20000, 30000, 40000]);
  assert.equal(escalaY(1100).passo, 500);
  assert.equal(escalaY(0).topo, 4);
  assert.ok(escalaY(97).topo >= 97);
});

test('rótulos do eixo X cabem na largura e sempre incluem o último', () => {
  assert.deepEqual(rotulosX(5, 1000), [0, 1, 2, 3, 4]);
  const r = rotulosX(30, 320);
  assert.equal(r[0], 0);
  assert.equal(r.at(-1), 29);
  assert.ok(r.length <= 6);
  assert.deepEqual(rotulosX(0, 300), []);
  // O último rótulo nunca fica colado no penúltimo.
  for (const [t, l] of [[30, 600], [30, 320], [12, 300], [90, 900]]) { const x = rotulosX(t, l); const p = x[1] - x[0]; assert.ok(x.at(-1) - x.at(-2) >= p * 0.8, `${t}/${l}: ${x}`); }
});

test('proporções somam 100 e ignoram situações zeradas', () => {
  const p = proporcoes([{ status: 'paid', quantidade: 1 }, { status: 'pending', quantidade: 1 }, { status: 'cancelled', quantidade: 1 }, { status: 'x', quantidade: 0 }]);
  assert.equal(p.total, 3);
  assert.equal(p.itens.length, 3);
  assert.equal(p.itens.reduce((s, x) => s + x.pct, 0), 100);
  assert.deepEqual(proporcoes([]), { total: 0, itens: [] });
});

test('meta de ROAS aceita vírgula e volta ao padrão quando inválida', () => {
  assert.equal(metaRoas('2,5'), 2.5);
  assert.equal(metaRoas(''), 2);
  assert.equal(metaRoas('-1'), 2);
  assert.equal(metaRoas('abc', 3), 3);
});
