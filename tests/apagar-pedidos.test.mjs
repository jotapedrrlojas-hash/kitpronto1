// Apagar pedidos de teste (migração 062): o que pode, o que nunca pode, estoque de volta e nada pela metade.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

const pasta = (p) => new URL('../db/' + p, import.meta.url);

test('apagar pedidos de teste: regras, estoque, registro e tudo ou nada', async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec("create role anon; create role authenticated; create schema auth; create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;");
  for (const n of (await readdir(pasta('migrations/'))).filter((s) => s.endsWith('.sql')).sort()) await db.exec(await readFile(pasta('migrations/' + n), 'utf8'));
  await db.exec(await readFile(pasta('migrations/062_apagar_pedidos.sql'), 'utf8')); // pode repetir

  const dono = randomUUID(), gerente = randomUUID();
  await db.query("insert into sports.admins (subject_id, role) values ($1, 'superadmin'), ($2, 'gerente')", [dono, gerente]);
  const rpc = async (fn, acao, dados = {}, quem = dono) => {
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [quem]);
    return (await db.query(`select public.${fn}($1, $2) r`, [acao, JSON.stringify(dados)])).rows[0].r;
  };
  const apagar = (...numeros) => rpc('sc_pedidos_apagar', 'apagar', { numeros, motivo: 'Pedido de teste' });
  const um = async (sql, p = []) => (await db.query(sql, p)).rows[0];
  const existe = async (n) => (await um('select count(*)::int n from sports.orders where order_number = $1', [n])).n === 1;

  await db.exec(`insert into sports.categories (name, slug) values ('Campo A', 'campo-apagar');
    insert into sports.products (category_id, name, slug, published_at) select id, 'Chuteira A', 'apagar-a', now() from sports.categories where slug = 'campo-apagar';
    insert into sports.variants (product_id, sku, size_label, color_label, price_cents, active, unlimited_stock) select id, 'APG-40', '40', 'Preta', 20000, true, false from sports.products where slug = 'apagar-a';
    insert into sports.inventory (variant_id, on_hand) select id, 10 from sports.variants where sku = 'APG-40';`);
  const estoque = () => um("select on_hand, reserved from sports.inventory i join sports.variants v on v.id = i.variant_id where v.sku = 'APG-40'");

  const pedido = async ({ status = 'awaiting_payment', cobranca = 'expired', provedor = 'mercadopago', vence = '-1 hour', reserva = false } = {}) => {
    const o = await um('insert into sports.orders (status, subtotal_cents, shipping_cents) values ($1, 20000, 0) returning id, order_number::text numero', [status]);
    await db.query(`insert into sports.order_items (order_id, variant_id, sku_snapshot, product_snapshot, size_snapshot, color_snapshot, quantity, unit_price_cents) select $1, id, sku, 'Chuteira A', '40', 'Preta', 1, 20000 from sports.variants where sku = 'APG-40'`, [o.id]);
    await db.query("insert into sports.order_private_details (order_id, buyer_name, buyer_email, buyer_phone, postal_code, street, street_number, neighborhood, city, state) values ($1, 'Teste Segredo', 'teste@x.test', '11988887777', '01010000', 'Rua', '1', 'Centro', 'São Paulo', 'SP')", [o.id]);
    o.pag = (await um(`insert into sports.payments (order_id, provider, provider_charge_id, idempotency_key, amount_cents, status, expires_at, paid_at) values ($1, $2, $3, $4, 20000, $5::sports.payment_status, now() + $6::interval, case when $5::sports.payment_status in ('paid', 'refunded') then now() end) returning id`,
      [o.id, provedor, randomUUID(), randomUUID(), cobranca, vence])).id;
    await db.query('insert into sports.order_history (order_id, status) values ($1, $2)', [o.id, status]);
    if (reserva) {
      await db.query("insert into sports.stock_reservations (order_id, variant_id, quantity, expires_at) select $1, id, 1, now() from sports.variants where sku = 'APG-40'", [o.id]);
      await db.exec("update sports.inventory set reserved = reserved + 1 where variant_id = (select id from sports.variants where sku = 'APG-40')");
    }
    return o;
  };

  // Sem pagamento: some, com a reserva liberada e tudo o que depende dele.
  const a = await pedido({ reserva: true });
  await db.query("insert into sports.payment_events (provider, event_id, payment_id, event_type) values ('mercadopago', 'e1', $1, 'expired')", [a.pag]);
  await db.query("insert into sports.order_assembly_requests (checkout_scope, request_key, request_spec, order_id, reservation_expires_at) values ($1, $2, '{}', $3, now())", [randomUUID(), randomUUID(), a.id]);
  await db.query("insert into sports.checkout_drafts (scope_hash, buyer_phone, cart, subtotal_cents, order_id) values ($1, '11988887777', 'x', 20000, $2)", ['a'.repeat(64), a.id]);
  await db.query("insert into sports.notification_outbox (order_id, event, channel) values ($1, 'payment_confirmed', 'email')", [a.id]);
  await db.query("insert into sports.shipping_dispatches (order_id, state) values ($1, 'rejected')", [a.id]);
  await db.query("insert into sports.shipments (order_id, service_label, carrier, estimated_business_days) values ($1, 'PAC', 'Correios', 7)", [a.id]);
  await db.query("insert into sports.chamados (assunto, pedido_id) values ('Teste', $1)", [a.id]);
  assert.deepEqual(await estoque(), { on_hand: 10, reserved: 1 });
  assert.deepEqual(await apagar(a.numero), { apagados: 1 });
  assert.equal(await existe(a.numero), false);
  assert.deepEqual(await estoque(), { on_hand: 10, reserved: 0 });
  assert.equal((await um('select count(*)::int n from sports.checkout_drafts')).n, 0, 'não volta como carrinho abandonado');
  const reg = await um('select numero::text, motivo, resumo::text r, apagado_por from sports.pedidos_apagados');
  assert.deepEqual([reg.numero, reg.motivo, reg.apagado_por], [a.numero, 'Pedido de teste', dono]);
  assert.ok(!/Segredo|teste@x|988887777/.test(reg.r), 'o resumo guardado não tem dados pessoais');
  assert.equal((await um("select entity_id from sports.admin_audit where action = 'pedido.apagar'")).entity_id, a.numero);

  // Venda manual de teste: o estoque baixado volta.
  const m = await rpc('sc_pedido_manual', 'criar', { forma: 'pix', cliente: { nome: 'Teste Manual', telefone: '11988887777', cep: '01010000', rua: 'Rua A', numero: '1', bairro: 'Centro', cidade: 'São Paulo', uf: 'SP' },
    itens: [{ sku: 'APG-40', quantidade: 2, preco_centavos: 20000 }] });
  assert.equal((await estoque()).on_hand, 8);
  await apagar(m.numero);
  assert.deepEqual(await estoque(), { on_hand: 10, reserved: 0 });

  // Nunca apaga estes.
  const pago = await pedido({ status: 'confirmed', cobranca: 'paid' });
  const aberto = await pedido({ cobranca: 'pending', vence: '20 minutes' });
  const enviado = await pedido({ status: 'shipped', cobranca: 'paid', provedor: 'manual' });
  const estornado = await pedido({ status: 'cancelled', cobranca: 'refunded' });
  const revisao = await pedido();
  await db.query("insert into sports.payment_events (provider, event_id, payment_id, event_type) values ('mercadopago', 'e2', $1, 'review:amount-mismatch')", [revisao.pag]);
  const aceito = await pedido({ status: 'preparing', cobranca: 'paid', provedor: 'manual' });
  await db.query("insert into sports.shipping_dispatches (order_id, state, accepted_at) values ($1, 'accepted', now())", [aceito.id]);
  const socios = await pedido({ status: 'confirmed', cobranca: 'paid', provedor: 'manual' });
  await db.query("insert into sports.socios_lancamentos (id, tipo, valor_cents, dia, order_id, entra_no_resultado) values ($1, 'estorno', 100, current_date, $2, true)", [randomUUID(), socios.id]);
  const livre = await pedido();
  for (const [o, msg] of [[pago, /gateway/], [aberto, /ainda pode ser paga/], [enviado, /enviado/], [estornado, /gateway/], [revisao, /conferir/], [aceito, /envio/], [socios, /Financeiro/]]) {
    await assert.rejects(apagar(livre.numero, o.numero), msg);
    assert.ok(await existe(o.numero) && await existe(livre.numero), 'tudo ou nada');
  }
  const lista = await rpc('sc_pedidos_apagar', 'listar');
  assert.deepEqual(lista.filter((x) => !x.bloqueio).map((x) => x.numero), [livre.numero]);
  await assert.rejects(apagar(livre.numero, '999999'), /não foi encontrado/);
  assert.ok(await existe(livre.numero));
  await assert.rejects(rpc('sc_pedidos_apagar', 'apagar', { numeros: [livre.numero], motivo: '' }), /motivo/);
  await assert.rejects(rpc('sc_pedidos_apagar', 'listar', {}, gerente), (e) => e.code === '42501');

  // Tabela nova ligada a pedidos sem "on delete" precisa entrar na função (senão apagar passa a dar erro).
  const fn = await readFile(pasta('migrations/062_apagar_pedidos.sql'), 'utf8');
  const { rows } = await db.query(`select distinct conrelid::regclass::text t from pg_constraint where contype = 'f' and confdeltype = 'a'
    and confrelid in ('sports.orders'::regclass, 'sports.payments'::regclass, 'sports.order_items'::regclass, 'sports.shipments'::regclass)`);
  for (const { t: tabela } of rows) assert.ok(fn.includes(tabela), tabela + ' não é tratada ao apagar pedido');

  await assert.rejects(db.exec(await readFile(pasta('reverter/062_apagar_pedidos_down.sql'), 'utf8')), /pedidos_apagados/);
  await db.exec('rollback; delete from sports.pedidos_apagados;');
  await db.exec(await readFile(pasta('reverter/062_apagar_pedidos_down.sql'), 'utf8'));
});
