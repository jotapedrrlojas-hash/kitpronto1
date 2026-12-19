// Som das notificações do painel: admin-web/som.js (painel aberto) e admin-web/sw.js (aviso do sistema).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { TIPOS } from '../server/notificacoes-painel.mjs';

const fonte = (nome) => readFile(new URL('../admin-web/' + nome, import.meta.url), 'utf8');
const som = await import('data:text/javascript;base64,' + Buffer.from(await fonte('som.js')).toString('base64'));

test('som: cada tipo de notificação do servidor tem um som; venda paga é o mais longo', () => {
  for (const tipo of [...Object.keys(TIPOS), 'teste']) {
    const notas = som.SONS[tipo];
    assert.ok(Array.isArray(notas) && notas.length, `som para ${tipo}`);
    for (const [freq, inicio, dur] of notas) assert.ok(freq > 100 && freq < 5000 && inicio >= 0 && dur > 0 && dur <= 1);
  }
  const fim = (notas) => Math.max(...notas.map(([, i, d]) => i + d));
  for (const tipo of Object.keys(som.SONS)) if (tipo !== 'venda') assert.ok(fim(som.SONS.venda) > fim(som.SONS[tipo]), tipo);
  assert.equal(som.somDe('desconhecido'), som.SONS.teste);
});

test('som: ligado por padrão, a escolha fica no aparelho; sem Web Audio não quebra', () => {
  const guardado = new Map();
  globalThis.localStorage = { getItem: (k) => guardado.get(k) ?? null, setItem: (k, v) => guardado.set(k, v) };
  try {
    assert.equal(som.somLigado(), true);
    som.ligarSom(false);
    assert.equal(som.somLigado(), false);
    assert.equal(som.tocarSom('venda'), false, 'desligado: não toca');
    som.ligarSom(true);
    assert.equal(som.tocarSom('venda'), false, 'sem AudioContext (Node): não toca e não lança erro');
  } finally { delete globalThis.localStorage; }
});

/** Roda o service worker num contexto simulado e entrega um push. */
async function push(sw, payload, janelas) {
  const ouvintes = {}, notificacoes = [], mensagens = [];
  const self = {
    addEventListener: (ev, fn) => { ouvintes[ev] = fn; },
    location: { origin: 'https://painel.example.test' },
    clients: { matchAll: async () => janelas.map((j) => ({ ...j, postMessage: (m) => mensagens.push([j.url, m]) })) },
    registration: { showNotification: async (titulo, opcoes) => { notificacoes.push({ titulo, ...opcoes }); } },
  };
  vm.runInNewContext(sw, { self, URL, Response, fetch: () => null, Date, Number, String, Boolean, JSON });
  let espera;
  ouvintes.push({ data: { json: () => payload, text: () => '' }, waitUntil: (p) => { espera = p; } });
  await espera;
  return JSON.parse(JSON.stringify({ notificacoes, mensagens })); // objetos de outro contexto (vm) viram comuns
}

test('service worker: avisa o painel aberto para tocar, sem som duplo em primeiro plano, e vibra por tipo', async () => {
  const sw = await fonte('sw.js');
  const aviso = { titulo: '💰 Venda paga', corpo: 'Pedido 12', tipo: 'venda', tag: 'venda-12', url: '#/pedidos', em: 1 };

  // Painel em primeiro plano: o painel toca o som do tipo e a notificação do sistema sai em silêncio.
  let r = await push(sw, aviso, [{ url: 'https://painel.example.test/admin/#/pedidos', focused: true, visibilityState: 'visible' }]);
  assert.deepEqual(r.mensagens, [['https://painel.example.test/admin/#/pedidos', { som: 'venda' }]]);
  assert.equal(r.notificacoes[0].silent, true);
  assert.equal(r.notificacoes[0].vibrate, undefined);

  // Painel fechado: só a notificação do sistema, com o som do celular e a vibração de venda.
  r = await push(sw, aviso, []);
  assert.deepEqual(r.mensagens, []);
  assert.equal(r.notificacoes[0].silent, false);
  assert.deepEqual([...r.notificacoes[0].vibrate], som.VIBRACAO.venda);

  // Painel em segundo plano (outra aba): avisa o painel e o celular também toca.
  r = await push(sw, { ...aviso, tipo: 'lead' }, [{ url: 'https://painel.example.test/admin', focused: false, visibilityState: 'hidden' }]);
  assert.deepEqual(r.mensagens.map(([, m]) => m), [{ som: 'lead' }]);
  assert.equal(r.notificacoes[0].silent, false);
  assert.deepEqual([...r.notificacoes[0].vibrate], som.VIBRACAO.lead);

  // A mesma vibração nos dois arquivos (o service worker não importa módulos).
  const noSw = /const VIBRACAO = (\{[^\n]+\});/.exec(sw)[1];
  assert.deepEqual(JSON.parse(noSw.replace(/(\w+):/g, '"$1":')), som.VIBRACAO);
});
