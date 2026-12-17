import test from 'node:test';
import assert from 'node:assert/strict';
import { criarSessao, lerSessao, precisaRenovar, inativo, INATIVIDADE_MS } from '../admin-web/sessao.mjs';

test('painel session: built from the Supabase response, renewed 2 min before expiry', () => {
  const s = criarSessao({ access_token: 'a.b.c', refresh_token: 'r1', expires_in: 3600 }, 1_000_000);
  assert.deepEqual(s, { access_token: 'a.b.c', refresh_token: 'r1', expira: 1_000_000 + 3_600_000 });
  assert.equal(precisaRenovar(s, 1_000_000), false);
  assert.equal(precisaRenovar(s, s.expira - 60_000), true);
  assert.equal(precisaRenovar(s, s.expira + 1), true);
  assert.equal(precisaRenovar({ ...s, refresh_token: '' }, s.expira + 1), false, 'sem refresh token não tenta renovar');
  assert.equal(criarSessao({ access_token: 'x', expires_at: 2000 }).expira, 2_000_000, 'expires_at (segundos) tem prioridade');
  assert.throws(() => criarSessao({}), /sem token/);
});

test('painel session: reads stored JSON and the old plain-token format, rejects garbage', () => {
  assert.deepEqual(lerSessao(JSON.stringify({ access_token: 't', refresh_token: 'r', expira: 5 })), { access_token: 't', refresh_token: 'r', expira: 5 });
  assert.deepEqual(lerSessao('aaa.bbb.ccc'), { access_token: 'aaa.bbb.ccc', refresh_token: '', expira: 0 });
  assert.equal(lerSessao(''), null);
  assert.equal(lerSessao('<script>'), null);
  assert.equal(lerSessao('{"access_token":""}'), null);
});

test('painel session: inactivity logout after 60 min, never with unsaved changes', () => {
  assert.equal(inativo(0, INATIVIDADE_MS - 1), false);
  assert.equal(inativo(0, INATIVIDADE_MS + 1), true);
  assert.equal(inativo(0, INATIVIDADE_MS + 1, true), false);
});
