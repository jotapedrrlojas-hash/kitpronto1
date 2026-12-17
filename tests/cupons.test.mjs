import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

test('panel coupons: only allowed roles, validated rules, audited, never deleted', async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec("create role anon; create role authenticated; create schema auth; create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;");
  const dir = new URL('../db/migrations/', import.meta.url);
  for (const nome of (await readdir(dir)).filter((s) => s.endsWith('.sql')).sort()) await db.exec(await readFile(new URL(nome, dir), 'utf8'));
  const admin = randomUUID();
  const outsider = randomUUID();
  await db.query("INSERT INTO sports.admins (subject_id, role) VALUES ($1, 'marketing'), ($2, 'estoque')", [admin, outsider]);
  const cupom = async (acao, dados = {}, who = admin) => {
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [who]);
    await db.exec('set role authenticated');
    try { return (await db.query('select public.sc_cupom($1, $2::jsonb) as r', [acao, JSON.stringify(dados)])).rows[0].r; }
    finally { await db.exec('reset role'); }
  };
  await assert.rejects(cupom('listar', {}, outsider), { code: '42501' });
  await assert.rejects(cupom('criar', { codigo: 'a b', tipo: 'percent', valor: '10' }), /Código/);
  await assert.rejects(cupom('criar', { codigo: 'MUITO', tipo: 'percent', valor: '95' }), /1 a 90/);
  await assert.rejects(cupom('criar', { codigo: 'FIXO', tipo: 'fixed', valor: '5000', minimo: '5000' }), /maior que o desconto/);
  await assert.rejects(cupom('criar', { codigo: 'DATAS', tipo: 'percent', valor: '10', inicio: '2027-01-02T00:00:00Z', fim: '2027-01-01T00:00:00Z' }), /data final/);
  await cupom('criar', { codigo: 'bemvindo', tipo: 'percent', valor: '10', limite: '100' });
  await assert.rejects(cupom('criar', { codigo: 'BEMVINDO', tipo: 'percent', valor: '5' }), /Já existe/);
  await cupom('desativar', { codigo: 'BEMVINDO' });
  const [c] = await cupom('listar');
  assert.deepEqual([c.codigo, c.tipo, c.valor, c.limite, c.ativo, c.usos], ['BEMVINDO', 'percent', 10, 100, false, 0]);
  const { rows } = await db.query("SELECT action, entity_id FROM sports.admin_audit WHERE action LIKE 'cupom.%' ORDER BY id");
  assert.deepEqual(rows.map((r) => r.action + ':' + r.entity_id), ['cupom.criar:BEMVINDO', 'cupom.desativar:BEMVINDO']);
  // Migração 049: o gatilho guarda também o antes e o depois.
  const { rows: [g] } = await db.query("SELECT antes, depois FROM sports.admin_audit WHERE action = 'coupons.update' ORDER BY id DESC LIMIT 1");
  assert.deepEqual([g.antes, g.depois], [{ active: true }, { active: false }]);
  const { rows: [e] } = await db.query("SELECT * FROM sports.coupon_evaluate('BEMVINDO', 10000)");
  assert.equal(e.reason, 'invalido', 'inactive coupon does not apply');
});
