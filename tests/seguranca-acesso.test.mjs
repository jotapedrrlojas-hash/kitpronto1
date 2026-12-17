import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

async function setup(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec("create role anon; create role authenticated; create schema auth; create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;");
  const dir = new URL('../db/migrations/', import.meta.url);
  for (const n of (await readdir(dir)).filter((s) => s.endsWith('.sql')).sort()) await db.exec(await readFile(new URL(n, dir), 'utf8'));
  const ids = { dono: randomUUID(), gerente: randomUUID(), marketing: randomUUID() };
  await db.query("insert into sports.admins (subject_id, role) values ($1, 'superadmin'), ($2, 'gerente'), ($3, 'marketing')", [ids.dono, ids.gerente, ids.marketing]);
  // Simula uma chamada do PostgREST: quem, nível do login (aal) e caminho.
  const claims = (who, aal, path = '/rpc/sc_painel') =>
    db.query("select set_config('request.jwt.claim.sub', $1, false), set_config('request.jwt.claims', $2, false), set_config('request.path', $3, false)",
      [who ?? '', who ? JSON.stringify({ sub: who, aal }) : '', path]);
  const como = async (who, aal, fn, path) => {
    await claims(who, aal, path);
    await db.exec('set role authenticated');
    try { return await fn(); } finally { await db.exec('reset role'); }
  };
  const q = async (sql, params) => (await db.query(sql, params)).rows[0];
  // Como uma função do painel (security definer): roda como dono das tabelas, com o login de quem chamou.
  const viaRpc = async (who, fn) => { await claims(who, 'aal1'); try { return await fn(); } finally { await claims(null, null); } };
  return { db, ids, como, q, viaRpc };
}

test('2FA: nothing changes until the rule is on; then panel calls, uploads and the rule itself need aal2', async (t) => {
  const { ids, como, q } = await setup(t);
  // Regra vazia: ninguém é barrado.
  await como(ids.gerente, 'aal1', () => q('select public.sc_pre_request()'));
  assert.equal((await como(ids.gerente, 'aal1', () => q('select public.sc_pode_enviar_vitrine() ok'))).ok, true);

  // Ligar a regra exige que o próprio superadmin esteja com 2FA.
  await assert.rejects(como(ids.dono, 'aal1', () => q("select public.sc_seguranca('salvar_regra', '{\"perfis\":[\"gerente\",\"superadmin\"]}')")), /Ative e confirme o seu 2FA/);
  await assert.rejects(como(ids.gerente, 'aal2', () => q("select public.sc_seguranca('salvar_regra', '{\"perfis\":[\"gerente\"]}')")), /privilege/i);
  await assert.rejects(como(ids.dono, 'aal2', () => q("select public.sc_seguranca('salvar_regra', '{\"perfis\":[\"dono\"]}')")), /Perfil inválido/);
  await como(ids.dono, 'aal2', () => q("select public.sc_seguranca('salvar_regra', '{\"perfis\":[\"gerente\",\"superadmin\"]}')"));

  // Gerente só com senha: barrado em tudo, menos na consulta do que falta.
  await assert.rejects(como(ids.gerente, 'aal1', () => q('select public.sc_pre_request()')), /MFA_NECESSARIO/);
  await como(ids.gerente, 'aal1', () => q('select public.sc_pre_request()'), '/rpc/sc_minha_seguranca');
  const minha = await como(ids.gerente, 'aal1', () => q('select public.sc_minha_seguranca() r'), '/rpc/sc_minha_seguranca');
  assert.deepEqual(minha.r, { perfil: 'gerente', exige_2fa: true, aal: 'aal1', regra: null });
  assert.equal((await como(ids.gerente, 'aal1', () => q('select public.sc_pode_enviar_vitrine() ok'))).ok, false);
  // Com o código confirmado (aal2), tudo volta.
  await como(ids.gerente, 'aal2', () => q('select public.sc_pre_request()'));
  assert.equal((await como(ids.gerente, 'aal2', () => q('select public.sc_pode_enviar_vitrine() ok'))).ok, true);
  // Perfil fora da regra e visitante anônimo seguem livres.
  await como(ids.marketing, 'aal1', () => q('select public.sc_pre_request()'));
  await como(null, null, () => q('select public.sc_pre_request()'));
  const regra = await como(ids.dono, 'aal2', () => q('select public.sc_minha_seguranca() r'));
  assert.deepEqual(regra.r.regra.sort(), ['gerente', 'superadmin']);
});

test('audit: price, stock and order status changes by the panel keep before and after; store changes are not logged', async (t) => {
  const { db, ids, como, q, viaRpc } = await setup(t);
  await db.exec(`insert into sports.categories (slug, name) values ('teste-aud', 'Teste');
    insert into sports.products (category_id, name, slug) select id, 'Chuteira Aud', 'chuteira-aud' from sports.categories where slug = 'teste-aud';
    insert into sports.variants (product_id, sku, size_label, color_label, price_cents) select id, 'AUD-40', '40', 'Preta', 30000 from sports.products where slug = 'chuteira-aud';
    insert into sports.inventory (variant_id, on_hand) select id, 5 from sports.variants where sku = 'AUD-40';`);
  // Pelo painel (admin logado):
  await viaRpc(ids.gerente, () => db.query("update sports.variants set price_cents = 27990, sale_price_cents = 24990 where sku = 'AUD-40'"));
  await viaRpc(ids.gerente, () => db.query("update sports.inventory set on_hand = 3 where variant_id = (select id from sports.variants where sku = 'AUD-40')"));
  await viaRpc(ids.gerente, () => db.query("update sports.variants set price_cents = 27990 where sku = 'AUD-40'")); // nada muda: não registra
  // Pela loja (sem login do painel):
  await db.query("update sports.inventory set on_hand = 2 where variant_id = (select id from sports.variants where sku = 'AUD-40')");
  const rows = (await db.query("select action, actor_id, antes, depois from sports.admin_audit where action like 'variants.%' or action like 'inventory.%' order by id")).rows;
  assert.deepEqual(rows.map((r) => [r.action, r.actor_id, r.antes, r.depois]), [
    ['variants.update', ids.gerente, { price_cents: 30000, sale_price_cents: null }, { price_cents: 27990, sale_price_cents: 24990 }],
    ['inventory.update', ids.gerente, { on_hand: 5 }, { on_hand: 3 }],
  ]);
  const tela = await como(ids.dono, 'aal1', () => q(`select public.sc_auditoria('{"tipo":"variants"}') r`));
  assert.equal(tela.r.linhas.length, 1);
  assert.equal(tela.r.linhas[0].descricao, 'AUD-40');
  assert.equal(tela.r.pessoas.length, 3);
  const doGerente = await como(ids.dono, 'aal1', () => q('select public.sc_auditoria($1::jsonb) r', [JSON.stringify({ pessoa: ids.marketing })]));
  assert.equal(doGerente.r.linhas.length, 0);
  await assert.rejects(como(ids.gerente, 'aal1', () => q('select public.sc_auditoria()')), /privilege/i);
});

test('migration 049 is reversible', async (t) => {
  const { db, ids, como, q } = await setup(t);
  await como(ids.dono, 'aal2', () => q("select public.sc_seguranca('salvar_regra', '{\"perfis\":[\"gerente\"]}')"));
  await db.exec(await readFile(new URL('../db/reverter/049_seguranca_acesso_down.sql', import.meta.url), 'utf8'));
  assert.equal((await como(ids.gerente, 'aal1', () => q('select public.sc_pode_enviar_vitrine() ok'))).ok, true);
  const { rows: [r] } = await db.query(`select to_regprocedure('public.sc_pre_request()') a, to_regclass('sports.seguranca_config') b,
    (select count(*)::int from information_schema.columns where table_schema = 'sports' and table_name = 'admin_audit' and column_name in ('antes', 'depois')) c`);
  assert.deepEqual(r, { a: null, b: null, c: 0 });
  await db.exec(await readFile(new URL('../db/migrations/049_seguranca_acesso.sql', import.meta.url), 'utf8'));
});
