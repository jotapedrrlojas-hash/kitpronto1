import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';
import { createPixAvulsoPainel, validarRecebido } from '../server/pix-avulso-painel.mjs';
import { misturarPagos } from '../admin-web/pix-dashboard.mjs';

const db = new PGlite();
const sql = (f) => readFile(new URL('../db/' + f, import.meta.url), 'utf8');
const ids = { admin: randomUUID(), atende: randomUUID(), fin: randomUUID() };
const hoje = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
const dia = (n) => new Date(Date.now() - n * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
let server, base;

before(async () => {
  await db.exec('create role anon; create role authenticated;');
  for (const f of ['001_base.sql', '038_pix_avulso.sql']) await db.exec(await sql('migrations/' + f));
  await db.exec("ALTER TYPE sports.admin_role ADD VALUE IF NOT EXISTS 'atendimento'");
  await db.exec("ALTER TYPE sports.admin_role ADD VALUE IF NOT EXISTS 'financeiro'");
  await db.query("INSERT INTO sports.admins (subject_id, role) VALUES ($1, 'superadmin'), ($2, 'atendimento'), ($3, 'financeiro')", [ids.admin, ids.atende, ids.fin]);
  const app = express();
  // Sem Mercado Pago de propósito: registrar Pix recebido não depende do gateway.
  app.use(createPixAvulsoPainel({ db, client: null, verifyToken: async (t) => ids[t] ?? null }));
  await new Promise((ok) => { server = app.listen(0, '127.0.0.1', ok); });
  base = `http://127.0.0.1:${server.address().port}/api/painel/pix-avulso`;
});
after(async () => { server?.close(); await db.close(); });

const call = async (path, { token = 'admin', body } = {}) => {
  const r = await fetch(base + path, { method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + token, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json() };
};
const resumo = async () => (await call(`/resumo?inicio=${dia(30)}&fim=${hoje}`)).json;
const form = { valor: '199,90', data: hoje, chave: 'email', descricao: 'Chuteira nº 41', nome: 'Ana' };

test('validação: valor, dia, chave e descrição', () => {
  const agora = new Date('2026-12-19T01:30:00Z'); // 22h30 do dia 18 em Brasília
  assert.equal(validarRecebido({ ...form, data: '2026-12-18' }, agora).dados.pago, agora.toISOString());
  assert.equal(validarRecebido({ ...form, data: '2026-12-10' }, agora).dados.pago, '2026-12-10T15:00:00.000Z');
  for (const ruim of [{ data: '2026-12-19' }, { data: '2026-02-31' }, { data: '2024-01-01' }, { data: '' }, { data: '2026-12-18', chave: 'x' }, { data: '2026-12-18', valor: '0,50' }, { data: '2026-12-18', descricao: 'a' }])
    assert.equal(validarRecebido({ ...form, ...ruim }, agora).erros?.length, 1, JSON.stringify(ruim));
});

test('sem a migração 061 avisa qual arquivo rodar; com ela, libera', async () => {
  assert.equal((await call('/estado')).json.manual, false);
  const r = await call('/recebidos', { body: form });
  assert.equal(r.status, 409);
  assert.match(r.json.erro, /061_pix_recebido_manual/);
  await db.exec(await sql('migrations/061_pix_recebido_manual.sql'));
  await db.exec(await sql('migrations/061_pix_recebido_manual.sql'));
  assert.deepEqual((await call('/estado')).json, { configurado: false, migracao: true, manual: true });
});

test('registra, conta uma vez, avisa duplicado e cancela sem apagar', async () => {
  assert.equal((await call('/recebidos', { token: 'fin', body: form })).status, 403);
  const r = await call('/recebidos', { token: 'atende', body: form });
  assert.equal(r.status, 201);
  assert.deepEqual([r.json.situacao, r.json.manual, r.json.chave, r.json.valor, r.json.email], ['paid', true, 'email', 19990, null]);
  let s = await resumo();
  assert.deepEqual([s.recebido, s.quantidade, s.ultimos[0].provedor], [19990, 1, 'manual']);

  const dup = await call('/recebidos', { body: { ...form, data: dia(1) } });
  assert.deepEqual([dup.status, dup.json.codigo, dup.json.parecidos[0].ref], [409, 'POSSIVEL_DUPLICADO', 'Chuteira nº 41']);
  assert.equal((await resumo()).quantidade, 1);
  assert.equal((await call('/recebidos', { body: { ...form, data: dia(1), confirmarDuplicado: true } })).status, 201);
  assert.equal((await resumo()).recebido, 39980);

  assert.equal((await call(`/recebidos/${r.json.id}/cancelar`, { token: 'atende', body: {} })).status, 403);
  assert.equal((await call(`/recebidos/${r.json.id}/cancelar`, { body: {} })).json.situacao, 'cancelled');
  assert.equal((await call(`/recebidos/${r.json.id}/cancelar`, { body: {} })).status, 404);
  assert.equal((await resumo()).recebido, 19990);
  assert.equal((await call('/cobrancas')).json.length, 2);
  const { rows } = await db.query("SELECT action FROM sports.admin_audit WHERE action LIKE 'pix_avulso.%' ORDER BY action");
  assert.deepEqual(rows.map((x) => x.action), ['pix_avulso.cancelar_recebido', 'pix_avulso.registrar_recebido', 'pix_avulso.registrar_recebido']);
});

test('avisa quando o valor já entrou por um pedido pago (site ou pedido manual)', async () => {
  const { rows: [o] } = await db.query("INSERT INTO sports.orders (status, subtotal_cents, shipping_cents) VALUES ('confirmed', 45000, 0) RETURNING id, order_number::text n");
  await db.query("INSERT INTO sports.payments (order_id, provider, provider_charge_id, idempotency_key, amount_cents, status, expires_at, paid_at) VALUES ($1, 'manual', 'm1', gen_random_uuid(), 45000, 'paid', now(), now())", [o.id]);
  const r = await call('/recebidos', { body: { ...form, valor: '450,00' } });
  assert.deepEqual([r.status, r.json.parecidos[0].tipo, r.json.parecidos[0].ref], [409, 'pedido', o.n]);
});

test('cobrança gerada não pode ser cancelada como registro e ainda exige e-mail e gateway', async () => {
  const { rows: [g] } = await db.query("INSERT INTO sports.pix_avulso (amount_cents, description, payer_email, status, paid_at) VALUES (700, 'Gerado', 'a@x.test', 'paid', now()) RETURNING id");
  assert.equal((await call(`/recebidos/${g.id}/cancelar`, { body: {} })).status, 404);
  await assert.rejects(db.query("INSERT INTO sports.pix_avulso (amount_cents, description) VALUES (700, 'Sem e-mail')"));
  assert.equal((await call('/cobrancas', { body: { valor: '10,00' } })).json.codigo, 'SEM_CHAVE');
  await assert.rejects(db.exec(await sql('reverter/061_pix_recebido_manual_down.sql')), /registrado à mão/);
  await db.exec('rollback').catch(() => {});
});

test('últimos pagamentos: Pix recebido por fora não aparece como Mercado Pago', () => {
  const [a, b] = misturarPagos([], [{ descricao: 'x', centavos: 1, pago: '2026-12-18', provedor: 'manual' }, { descricao: 'y', centavos: 1, pago: '2026-12-17', provedor: 'mercadopago' }]);
  assert.deepEqual([a.gateway, b.gateway, b.metodo], ['Pix recebido por fora', 'mercadopago', 'pix']);
});
