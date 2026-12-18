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
  for (const nome of (await readdir(dir)).filter((n) => n.endsWith('.sql')).sort()) await db.exec(await readFile(new URL(nome, dir), 'utf8'));
  return db;
}
async function pedido(db, { nome, email, quando, status = 'awaiting_payment', cidade = 'São Paulo', uf = 'SP', cep = '01001000', complemento = null }) {
  const { rows: [o] } = await db.query('INSERT INTO sports.orders (status, subtotal_cents, shipping_cents, created_at) VALUES ($1, 19990, 0, $2) RETURNING id, order_number', [status, quando]);
  await db.query(`INSERT INTO sports.order_private_details (order_id, buyer_name, buyer_email, buyer_phone, postal_code, street, street_number, complement, neighborhood, city, state)
    VALUES ($1, $2, $3, '11912345678', $4, 'Rua das Flores', '120', $5, 'Centro', $6, $7)`, [o.id, nome, email, cep, complemento, cidade, uf]);
  await db.query('SELECT sports.salvar_cliente_do_pedido($1)', [o.id]);
  return o;
}
async function como(db, role, fn) {
  const admin = randomUUID();
  await db.query('INSERT INTO sports.admins (subject_id, role) VALUES ($1, $2)', [admin, role]);
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [admin]);
  await db.exec('set role authenticated');
  try { return await fn(); } finally { await db.exec('reset role'); }
}
const rpc = async (db, acao, dados) => (await db.query('SELECT public.sc_dados_clientes($1, $2::jsonb) r', [acao, JSON.stringify(dados)])).rows[0].r;

test('sc_dados_clientes: list with city, paid total and last order; detail with address and history; audited', async (t) => {
  const db = await setup(t);
  await pedido(db, { nome: 'Ana Souza', email: 'ana@example.test', quando: '2026-11-01T10:00:00Z', status: 'delivered', cidade: 'Campinas' });
  const ultimo = await pedido(db, { nome: 'Ana Souza', email: 'ana@example.test', quando: '2026-11-20T10:00:00Z', cidade: 'Santos', cep: '11010000', complemento: 'Apto 12' });
  await pedido(db, { nome: 'Bruno Alves', email: 'bruno@example.test', quando: '2026-11-05T10:00:00Z', status: 'confirmed', cidade: 'Rio de Janeiro', uf: 'RJ' });

  const { lista, busca, detalhe, comprador } = await como(db, 'atendimento', async () => {
    const lista = await rpc(db, 'listar', {});
    const busca = await rpc(db, 'listar', { busca: 'rio de janeiro' });
    const detalhe = await rpc(db, 'detalhe', { id: lista[0].id });
    const comprador = await rpc(db, 'comprador', { numero: String(ultimo.order_number) });
    return { lista, busca, detalhe, comprador };
  });
  assert.deepEqual(lista.map((c) => [c.nome, c.cidade, c.pedidos, c.pagos, c.total_pago]), [
    ['Ana Souza', 'Santos / SP', 2, 1, 19990], ['Bruno Alves', 'Rio de Janeiro / RJ', 1, 1, 19990]]);
  assert.deepEqual(busca.map((c) => c.nome), ['Bruno Alves']);
  assert.equal(detalhe.email, 'ana@example.test');
  assert.equal(detalhe.pedidos.length, 2);
  assert.deepEqual(detalhe.pedidos[0].endereco, { cep: '11010000', rua: 'Rua das Flores', numero: '120', complemento: 'Apto 12', bairro: 'Centro', cidade: 'Santos', uf: 'SP' });
  assert.equal(comprador.telefone, '11912345678');
  assert.equal(comprador.endereco.cidade, 'Santos');
  const { rows } = await db.query("SELECT action FROM sports.admin_audit WHERE action IN ('ver_cliente', 'ver_comprador') ORDER BY id");
  assert.deepEqual(rows.map((r) => r.action), ['ver_cliente', 'ver_comprador']);
});

test('sc_dados_clientes: marketing and anonymous users cannot read personal data', async (t) => {
  const db = await setup(t);
  await pedido(db, { nome: 'Ana Souza', email: 'ana@example.test', quando: '2026-11-01T10:00:00Z' });
  await assert.rejects(como(db, 'marketing', () => rpc(db, 'listar', {})), /permission|privilege/i);
  await db.exec('set role anon');
  try { await assert.rejects(rpc(db, 'listar', {}), /permission/i); } finally { await db.exec('reset role'); }
});

test('db/verificar_migracoes.sql reports every migration in this folder as applied', async (t) => {
  const db = await setup(t);
  const { rows } = await db.query(await readFile(new URL('../db/verificar_migracoes.sql', import.meta.url), 'utf8'));
  const nomes = (await readdir(new URL('../db/migrations/', import.meta.url))).filter((n) => n.endsWith('.sql') && n >= '013').map((n) => n.replace('.sql', ''));
  // 030 só ajusta dados (não deixa rastro no esquema): o script diz isso em vez de "ok".
  for (const n of nomes) assert.equal(rows.find((r) => r.migracao === n)?.situacao, n === '030_separar_chuteiras' ? 'só ajusta dados (ok se a 031 rodou)' : 'ok', n);
});

// Migração 048 (LGPD): máscara na lista, exportar e anonimizar.
test('sc_dados_clientes (048): list masks e-mail and phone; search still works on full data', async (t) => {
  const db = await setup(t);
  await pedido(db, { nome: 'Ana Souza', email: 'ana@example.test', quando: '2026-11-01T10:00:00Z' });
  const [lista, busca] = await como(db, 'atendimento', async () => [await rpc(db, 'listar', {}), await rpc(db, 'listar', { busca: '11912345678' })]);
  assert.equal(lista[0].email, 'an•••@example.test');
  assert.equal(lista[0].telefone, '•••••-5678');
  assert.equal(busca.length, 1);
});

test('sc_dados_clientes (048): export has everything about one customer, only for managers, audited', async (t) => {
  const db = await setup(t);
  const oa = await pedido(db, { nome: 'Ana Souza', email: 'ana@example.test', quando: '2026-11-01T10:00:00Z', status: 'delivered' });
  await db.exec(`INSERT INTO sports.categories (slug, name) VALUES ('teste-lgpd', 'Teste LGPD') ON CONFLICT DO NOTHING;
    INSERT INTO sports.products (category_id, name, slug) SELECT id, 'Chuteira X', 'teste-lgpd-x' FROM sports.categories WHERE slug = 'teste-lgpd';
    INSERT INTO sports.variants (product_id, sku, size_label, color_label, price_cents, active) SELECT id, 'TESTE-LGPD-40', '40', 'Preta', 19990, true FROM sports.products WHERE slug = 'teste-lgpd-x';`);
  await db.query(`INSERT INTO sports.order_items (order_id, variant_id, sku_snapshot, product_snapshot, size_snapshot, color_snapshot, quantity, unit_price_cents)
    SELECT $1, id, 'X-40', 'Chuteira X', '40', 'Preta', 1, 19990 FROM sports.variants WHERE sku = 'TESTE-LGPD-40'`, [oa.id]);
  await pedido(db, { nome: 'Bruno Alves', email: 'bruno@example.test', quando: '2026-11-05T10:00:00Z' });
  await db.query("INSERT INTO sports.leads (nome, email, consentimento_em) VALUES ('Ana', 'ana@example.test', now()), ('Outro', 'x@example.test', now())");
  await db.query("INSERT INTO sports.leads (whatsapp, consentimento_em) VALUES ('5511912345678', now())");
  const { rows: [ana] } = await db.query("SELECT id FROM sports.customers WHERE email = 'ana@example.test'");
  await assert.rejects(como(db, 'atendimento', () => rpc(db, 'exportar', { id: ana.id })), /privilege/i);
  const arq = await como(db, 'gerente', () => rpc(db, 'exportar', { id: ana.id }));
  assert.equal(arq.cliente.email, 'ana@example.test');
  assert.equal(arq.pedidos.length, 1);
  assert.equal(arq.pedidos[0].entrega.rua, 'Rua das Flores');
  assert.deepEqual(arq.pedidos[0].itens, [{ produto: 'Chuteira X', tamanho: '40', cor: 'Preta', quantidade: 1, preco_unitario: 19990 }]);
  assert.equal(arq.pedidos[0].comprador.cpf, 'não informado');
  assert.equal(arq.cadastros_de_ofertas.length, 2, 'lead por e-mail e por WhatsApp; nada de outros clientes');
  const { rows } = await db.query("SELECT entity_id FROM sports.admin_audit WHERE action = 'exportar_cliente'");
  assert.deepEqual(rows.map((r) => r.entity_id), [ana.id]);
});

test('sc_dados_clientes (048): anonymize only by superadmin, typed confirmation, blocked with order in progress, keeps order values', async (t) => {
  const db = await setup(t);
  const o = await pedido(db, { nome: 'Ana Souza', email: 'ana@example.test', quando: '2026-11-01T10:00:00Z', status: 'shipped', complemento: 'Apto 12' });
  await db.query("INSERT INTO sports.leads (nome, email, consentimento_em) VALUES ('Ana', 'ana@example.test', now())");
  const { rows: [ana] } = await db.query("SELECT id FROM sports.customers WHERE email = 'ana@example.test'");
  await assert.rejects(como(db, 'store_admin', () => rpc(db, 'anonimizar', { id: ana.id, confirmacao: 'ANONIMIZAR' })), /privilege/i);
  await assert.rejects(como(db, 'superadmin', () => rpc(db, 'anonimizar', { id: ana.id })), /Digite ANONIMIZAR/);
  await assert.rejects(como(db, 'superadmin', () => rpc(db, 'anonimizar', { id: ana.id, confirmacao: 'ANONIMIZAR' })), new RegExp('Nº ' + o.order_number + ' ainda está em andamento'));
  await db.query("UPDATE sports.orders SET status = 'delivered' WHERE id = $1", [o.id]);
  const r = await como(db, 'superadmin', () => rpc(db, 'anonimizar', { id: ana.id, confirmacao: 'ANONIMIZAR' }));
  assert.deepEqual(r, { ok: true, pedidos: 1, cadastros_removidos: 1 });
  const { rows: [c] } = await db.query('SELECT full_name, email, phone FROM sports.customers WHERE id = $1', [ana.id]);
  assert.equal(c.full_name, 'Cliente anonimizado');
  assert.match(c.email, /^anonimizado-[0-9a-f]{12}@invalido\.local$/);
  const { rows: [d] } = await db.query('SELECT buyer_name, buyer_phone, street, complement, postal_code, city FROM sports.order_private_details WHERE order_id = $1', [o.id]);
  assert.deepEqual(d, { buyer_name: 'Cliente anonimizado', buyer_phone: '', street: '—', complement: null, postal_code: '01001000'.slice(0, 5) + '000', city: 'São Paulo' });
  const { rows: [v] } = await db.query('SELECT total_cents FROM sports.orders WHERE id = $1', [o.id]);
  assert.equal(v.total_cents, 19990, 'valores do pedido continuam');
  assert.equal((await db.query("SELECT count(*)::int n FROM sports.leads")).rows[0].n, 0);
  await assert.rejects(como(db, 'superadmin', () => rpc(db, 'anonimizar', { id: ana.id, confirmacao: 'ANONIMIZAR' })), /já foi anonimizado/);
  assert.equal((await db.query("SELECT count(*)::int n FROM sports.admin_audit WHERE action = 'anonimizar_cliente'")).rows[0].n, 1);
});

test('migration 048 is reversible: back to the 035 function (no mask, no export)', async (t) => {
  const db = await setup(t);
  await pedido(db, { nome: 'Ana Souza', email: 'ana@example.test', quando: '2026-11-01T10:00:00Z' });
  await db.exec(await readFile(new URL('../db/reverter/048_lgpd_clientes_down.sql', import.meta.url), 'utf8'));
  const lista = await como(db, 'atendimento', () => rpc(db, 'listar', {}));
  assert.equal(lista[0].email, 'ana@example.test');
  await assert.rejects(como(db, 'superadmin', () => rpc(db, 'exportar', { id: lista[0].id })), /Ação inválida/);
  assert.equal((await db.query("select to_regprocedure('sports.mascarar_email(text)') f")).rows[0].f, null);
});
