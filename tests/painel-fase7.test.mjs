import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { itensAtencao, ESTADOS_ATENCAO } from '../admin-web/atencao.mjs';

test('attention list shows only what needs action, urgent first, each state with a text label', () => {
  const filas = { divergencia: 1, falha_envio: 0, a_preparar: 3, aceito: 2, pix_aberto: 4, pix_expirado: 1 };
  const itens = itensAtencao({ filas, pend: { skus_esgotados: 2, chamados_abertos: 0, pagamentos_revisar: 9, a_preparar: 99 }, cont: { avaliacoes_pendentes: 1 }, leads: { novos: 0 } });
  assert.deepEqual(itens.map((x) => [x.chave, x.n, x.estado]), [
    ['divergencia', 1, 'urgente'], ['a_preparar', 3, 'hoje'], ['aceito', 2, 'hoje'], ['avaliacoes', 1, 'hoje'], ['esgotados', 2, 'hoje'],
    ['pix_aberto', 4, 'acompanhar'], ['pix_expirado', 1, 'acompanhar']]);
  assert.equal(itens[0].ir, 'pedidos?fila=divergencia');
  assert.equal(itens[0].texto, '1 pagamento com divergência');
  assert.equal(itens[1].texto, '3 pedidos pagos para preparar');
  for (const [texto, tom] of Object.values(ESTADOS_ATENCAO)) { assert.ok(texto.length > 3); assert.notEqual(tom, 'info', 'blue is only for the main action'); }
});

test('attention list falls back to old pending counts without migration 053 and respects what the profile can open', () => {
  const pend = { pagamentos_revisar: 2, a_preparar: 1, aguardando_pix: 5, skus_esgotados: 0, chamados_abertos: 1 };
  const todos = itensAtencao({ pend });
  assert.deepEqual(todos.map((x) => [x.chave, x.ir]), [['revisar', 'financeiro'], ['a_preparar', 'pedidos?estado=confirmed'], ['chamados', 'chamados'], ['pix_aberto', 'pedidos?estado=awaiting_payment']]);
  const semFinanceiro = itensAtencao({ pend, pode: (id) => id !== 'financeiro' && id !== 'chamados' });
  assert.deepEqual(semFinanceiro.map((x) => x.chave), ['a_preparar', 'pix_aberto']);
  assert.deepEqual(itensAtencao({}), []);
});

test('menu keeps Pedidos, Produtos and Importar fixed on top and old tools in a collapsed section; PWA has shortcuts and offline notice', async () => {
  const rotas = await readFile(new URL('../admin-web/rotas.js', import.meta.url), 'utf8');
  const grupo = (id) => new RegExp(`id: '${id}', titulo: '[^']*', grupo: ([^,]+),`).exec(rotas)?.[1];
  for (const id of ['pedidos', 'produtos', 'importar-pastas']) assert.equal(grupo(id), "'Dia a dia'", id);
  for (const id of ['historico', 'catalogo', 'importacao', 'arquivos', 'vitrine', 'entregas', 'campanhas', 'avaliacoes-whatsapp']) assert.equal(grupo(id), 'GRUPO_LEGADO', id);
  assert.match(rotas, /export const GRUPOS = \['Dia a dia', /);
  const manifest = JSON.parse(await readFile(new URL('../admin-web/manifest.webmanifest', import.meta.url), 'utf8'));
  assert.deepEqual(manifest.shortcuts.map((s) => s.url), ['/admin/#/pedidos', '/admin/#/produtos', '/admin/#/importar-pastas']);
  const sw = await readFile(new URL('../admin-web/sw.js', import.meta.url), 'utf8');
  assert.match(sw, /mode !== 'navigate'/);
  assert.doesNotMatch(sw, /caches\./, 'no data is cached');
});
