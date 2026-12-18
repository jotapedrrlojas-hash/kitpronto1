import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';
import { aalDoToken, criarChecagemMfa, getUserComMfa } from '../server/mfa-painel.mjs';
import { createNotificacoesPainel, descreverAparelho, ipParcial } from '../server/notificacoes-painel.mjs';

const jwt = (payload) => ['e30', Buffer.from(JSON.stringify(payload)).toString('base64url'), 'assinatura'].join('.');

test('aalDoToken reads the session level from the token payload', () => {
  assert.equal(aalDoToken(jwt({ aal: 'aal2' })), 'aal2');
  assert.equal(aalDoToken(jwt({ aal: 'aal1' })), 'aal1');
  assert.equal(aalDoToken('lixo'), 'aal1');
  assert.equal(aalDoToken(undefined), 'aal1');
});

test('server 2FA check: blocks aal1 only for roles in the rule, caches the rule, fails closed on DB errors', async () => {
  let consultas = 0, regra = ['gerente'], quebrar = false, t = 0;
  const db = { query: async (sql) => {
    if (quebrar) throw Object.assign(Error('x'), { code: 'ECONNREFUSED' });
    if (sql.includes('seguranca_config')) { consultas++; return { rows: [{ exigir_2fa_perfis: regra }] }; }
    return { rows: [{ role: 'gerente' }] };
  } };
  const pendente = criarChecagemMfa(db, { agora: () => t });
  assert.equal(await pendente('u', jwt({ aal: 'aal1' })), true);
  assert.equal(await pendente('u', jwt({ aal: 'aal2' })), false);
  regra = [];
  assert.equal(await pendente('u', jwt({ aal: 'aal1' })), true, 'regra em cache por 30 s');
  t = 31_000;
  assert.equal(await pendente('u', jwt({ aal: 'aal1' })), false);
  assert.equal(consultas, 2);
  quebrar = true; t = 70_000;
  await assert.rejects(pendente('u', jwt({ aal: 'aal1' })));
  const semMigracao = criarChecagemMfa({ query: async () => { throw Object.assign(Error('no table'), { code: '42P01' }); } });
  assert.equal(await semMigracao('u', jwt({})), false);

  const getUser = getUserComMfa(async () => ({ data: { user: { id: 'u' } }, error: null }), async () => true);
  const r = await getUser('t');
  assert.equal(r.error.status, 403);
  assert.equal(r.error.code, 'MFA_NECESSARIO');
  const ok = getUserComMfa(async () => ({ data: { user: { id: 'u' } }, error: null }), async () => false);
  assert.equal((await ok('t')).data.user.id, 'u');
});

test('panel access log: device described without personal data, new device alerts the user and the owners', async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec("create role anon; create role authenticated; create schema auth; create function auth.uid() returns uuid language sql as $$select null::uuid$$;");
  for (const f of (await readdir(new URL('../db/migrations/', import.meta.url))).filter((n) => n.endsWith('.sql')).sort()) {
    await db.exec(await readFile(new URL('../db/migrations/' + f, import.meta.url), 'utf8'));
  }
  const dono = randomUUID(), gerente = randomUUID();
  await db.query("INSERT INTO sports.admins (subject_id, role) VALUES ($1, 'superadmin'), ($2, 'gerente')", [dono, gerente]);
  const tokens = { tg: gerente };
  const notif = createNotificacoesPainel({ db, push: null, verifyToken: async (k) => tokens[k] ?? null, log: () => {} });
  const app = express().set('trust proxy', true).use(notif.router);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise((ok) => server.once('listening', ok));
  const url = `http://127.0.0.1:${server.address().port}/api/painel/notificacoes/acesso`;
  const entrar = (aparelho, ua = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) AppleWebKit Safari/604.1') => fetch(url, { method: 'POST',
    headers: { Authorization: 'Bearer tg', 'Content-Type': 'application/json', 'User-Agent': ua, 'X-Forwarded-For': '177.12.34.56' },
    body: JSON.stringify({ aparelho }) }).then(async (r) => ({ status: r.status, body: await r.json() }));
  const celular = randomUUID();
  assert.deepEqual((await entrar(celular)).body, { ok: true, novo: false }, 'primeiro acesso registrado não avisa');
  assert.deepEqual((await entrar(celular)).body, { ok: true, novo: false });
  assert.deepEqual((await entrar(randomUUID(), 'Mozilla/5.0 (Windows NT 10.0) Chrome/131 Safari/537.36')).body, { ok: true, novo: true });
  assert.equal((await entrar('nao-e-uuid')).status, 400);
  const { rows } = await db.query('SELECT aparelho, ip_parcial, novo FROM sports.admin_acessos ORDER BY id');
  assert.deepEqual(rows.map((r) => [r.aparelho, r.ip_parcial, r.novo]), [
    ['Safari no iPhone', '177.12.x.x', false], ['Safari no iPhone', '177.12.x.x', false], ['Chrome no Windows', '177.12.x.x', true]]);
  const { rows: avisos } = await db.query("SELECT chave, titulo FROM sports.push_envios WHERE tipo = 'acesso' ORDER BY id");
  assert.equal(avisos.length, 2, 'para o próprio gerente e para o dono');
  assert.equal(avisos[0].titulo, '🔐 Novo acesso ao painel');
  assert.equal(descreverAparelho('Mozilla/5.0 (Linux; Android 14; SM-S918B) SamsungBrowser/25 Chrome/121 Mobile Safari'), 'Samsung Internet no Android');
  assert.equal(ipParcial('não-ip'), null);
});
