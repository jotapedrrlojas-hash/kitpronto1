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
  const ids = { dono: randomUUID(), financeiro: randomUUID(), atendimento: randomUUID(), marketing: randomUUID() };
  await db.query("insert into sports.admins (subject_id, role) values ($1, 'superadmin'), ($2, 'financeiro'), ($3, 'atendimento'), ($4, 'marketing')",
    [ids.dono, ids.financeiro, ids.atendimento, ids.marketing]);
  const rpc = async (who, acao, dados = {}) => {
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [who]);
    try { return (await db.query('select public.sc_relatorios($1, $2) r', [acao, JSON.stringify(dados)])).rows[0].r; }
    finally { await db.query("select set_config('request.jwt.claim.sub', '', false)"); }
  };
  return { db, ids, rpc };
}

async function cenario(db) {
  await db.exec(`
    INSERT INTO sports.categories (name, slug) VALUES ('Campo R', 'campo-rel') ON CONFLICT DO NOTHING;
    INSERT INTO sports.products (category_id, name, slug, published_at) SELECT id, 'Chuteira ' || x, 'rel-' || x, now() FROM sports.categories, (VALUES ('a'), ('b'), ('c')) v(x) WHERE slug = 'campo-rel';
    INSERT INTO sports.variants (product_id, sku, size_label, color_label, price_cents, active, unlimited_stock, cost_cents)
      SELECT id, slug || '-40', '40', 'Preta', 20000, true, true, CASE WHEN slug = 'rel-a' THEN 8000 END FROM sports.products WHERE slug IN ('rel-a', 'rel-b');
    INSERT INTO sports.variants (product_id, sku, size_label, color_label, price_cents, active, unlimited_stock)
      SELECT id, slug || '-' || t, t, 'Azul', 20000, true, false FROM sports.products, (VALUES ('39'), ('41'), ('42')) s(t) WHERE slug = 'rel-c';
    INSERT INTO sports.inventory (variant_id, on_hand) SELECT id, CASE size_label WHEN '39' THEN 0 WHEN '41' THEN 1 ELSE 9 END FROM sports.variants WHERE sku LIKE 'rel-c-%';
    UPDATE sports.ads_config SET taxa_pix_bp = 100, taxa_cartao_bp = 400, imposto_bp = 600;
    INSERT INTO sports.ads_anuncios_dia (plataforma, conta_id, anuncio_id, dia, anuncio_nome, campanha_id, campanha_nome, gasto_centavos)
      VALUES ('tiktok', '1', '333', current_date, 'V1', '111', 'Camp', 10000), ('tiktok', '1', '334', current_date, 'V2', '111', 'Camp', 5000);
    -- O resumo da campanha 111 não soma de novo (já tem o detalhe por anúncio); a 999 só tem o resumo.
    INSERT INTO sports.ads_campanhas_dia (plataforma, campanha_id, dia, campanha_nome, gasto_centavos)
      VALUES ('tiktok', '111', current_date, 'Camp', 15000), ('tiktok', '999', current_date, 'Antiga', 3000);
    INSERT INTO sports.ads_gastos_manuais (plataforma, campanha, dia, valor_cents) VALUES ('meta', 'promo', current_date, 4000);
    INSERT INTO sports.pix_avulso (amount_cents, description, payer_name, payer_email, status, paid_at) VALUES (5000, 'Troca', 'Ana', 'a@x.test', 'paid', now());
    INSERT INTO sports.coupons (code, kind, value) VALUES ('INFLU10', 'percent', 10);`);
  const cliente = async (nome) => (await db.query('INSERT INTO sports.customers (full_name, email, phone) VALUES ($1, $2, $3) RETURNING id', [nome, nome.toLowerCase() + '@x.test', '11999990000'])).rows[0].id;
  const pedido = async ({ status, produto, frete = 0, metodo = 'pix', cli = null, horas = 0, origem = null, cupom = false }) => {
    const { rows: [o] } = await db.query(`INSERT INTO sports.orders (status, subtotal_cents, shipping_cents, customer_id, created_at)
      VALUES ($1, 20000, $2, $3, now() - make_interval(hours => $4)) RETURNING id, total_cents`, [status, frete, cli, horas]);
    await db.query(`INSERT INTO sports.order_items (order_id, variant_id, sku_snapshot, product_snapshot, size_snapshot, color_snapshot, quantity, unit_price_cents)
      SELECT $1, v.id, v.sku, p.name, '40', 'Preta', 1, 20000 FROM sports.variants v JOIN sports.products p ON p.id = v.product_id WHERE p.slug = $2`, [o.id, produto]);
    await db.query(`INSERT INTO sports.order_private_details (order_id, buyer_name, buyer_email, buyer_phone, postal_code, street, street_number, neighborhood, city, state)
      VALUES ($1, 'Comprador', 'c@x.test', '11988887777', '01010000', 'Rua', '1', 'Centro', 'São Paulo', 'SP')`, [o.id]);
    const pago = status === 'confirmed';
    await db.query(`INSERT INTO sports.payments (order_id, provider, provider_charge_id, idempotency_key, amount_cents, status, expires_at, paid_at, method)
      VALUES ($1, 'mercadopago', $2, $3, $4, $5, now() + interval '1 day', $6, $7)`,
    [o.id, randomUUID(), randomUUID(), o.total_cents, pago ? 'paid' : status === 'cancelled' ? 'expired' : 'pending', pago ? new Date(Date.now() - horas * 3_600_000) : null, metodo]);
    if (origem) await db.query("INSERT INTO sports.order_attribution (order_id, utm_source, utm_campaign) VALUES ($1, $2, 'x')", [o.id, origem]);
    if (cupom) await db.query("INSERT INTO sports.coupon_redemptions (order_id, coupon_id, discount_cents) SELECT $1, id, 2000 FROM sports.coupons WHERE code = 'INFLU10'", [o.id]);
    return o.id;
  };
  const ana = await cliente('Ana'), bia = await cliente('Bia');
  await pedido({ status: 'confirmed', produto: 'rel-a', cli: ana, horas: 24 * 40 }); // compra antiga: Ana é recorrente
  await pedido({ status: 'cancelled', produto: 'rel-b', cli: ana, horas: 2 }); // abandonou e depois comprou: recuperado
  await pedido({ status: 'confirmed', produto: 'rel-a', frete: 1500, cli: bia, origem: 'tiktok', cupom: true });
  await pedido({ status: 'confirmed', produto: 'rel-b', metodo: 'cartao', cli: ana });
  await pedido({ status: 'awaiting_payment', produto: 'rel-a', horas: 1 }); // Pix não pago há 1 hora
  await pedido({ status: 'awaiting_payment', produto: 'rel-a' }); // recém-criado: ainda não é abandono
}

test('management reports: revenue with Pix avulso, profit, ad spend without double counting, hours, sizes, origins and methods', async (t) => {
  const { db, ids, rpc } = await setup(t);
  await cenario(db);
  const hoje = (await db.query("select (now() at time zone 'America/Sao_Paulo')::date::text d")).rows[0].d;
  const g = await rpc(ids.financeiro, 'geral', { inicio: hoje, fim: hoje });
  assert.equal(g.pedidos_valor, 41500);
  assert.equal(g.pedidos_pagos, 2);
  assert.equal(g.pix_avulso, 5000);
  assert.equal(g.custo_produtos, 8000);
  assert.equal(g.taxas, 215 + 800 + 50);
  assert.equal(g.impostos, 1290 + 1200);
  assert.equal(g.frete, 1500);
  assert.equal(g.custo_incompleto, 1, 'Chuteira b has no cost');
  assert.equal(g.anuncios, 10000 + 5000 + 3000 + 4000);
  assert.equal(g.por_hora.length, 24);
  assert.equal(g.por_hora.reduce((s, h) => s + h.pedidos, 0), 2);
  assert.deepEqual(g.tamanhos, [{ tamanho: '40', unidades: 2, valor: 40000 }]);
  assert.deepEqual(g.origens.map((o) => [o.origem, o.valor]), [['tiktok', 21500], ['direto ou orgânico', 20000]]);
  assert.deepEqual(g.formas.map((f) => [f.forma, f.valor]), [['pix', 21500], ['cartao', 20000]]);
  assert.ok(g.funil && 'visitantes' in g.funil);
});

test('stock, customers, coupons and abandoned checkouts', async (t) => {
  const { db, ids, rpc } = await setup(t);
  await cenario(db);
  const hoje = (await db.query("select (now() at time zone 'America/Sao_Paulo')::date::text d")).rows[0].d;
  const e = await rpc(ids.dono, 'estoque');
  assert.equal(e.com_ruptura, 1);
  assert.equal(e.numeracoes_esgotadas, 1);
  assert.equal(e.numeracoes_baixas, 1);
  assert.deepEqual(e.esgotadas_por_tamanho, [{ tamanho: '39', esgotadas: 1 }]);
  assert.deepEqual(e.produtos[0].alerta.map((x) => [x.tamanho, x.disponivel]), [['39', 0], ['41', 1]]);

  const c = await rpc(ids.atendimento, 'clientes', { inicio: hoje, fim: hoje });
  assert.equal(c.compradores, 2);
  assert.equal(c.novos, 1);
  assert.equal(c.recorrentes, 1);
  assert.deepEqual(c.lista.map((x) => [x.nome, x.novo]), [['Bia', true], ['Ana', false]]);

  const k = await rpc(ids.dono, 'cupons', { inicio: hoje, fim: hoje });
  assert.deepEqual(k.lista.map((x) => [x.codigo, x.usos, x.pagos, x.desconto, x.receita]), [['INFLU10', 1, 1, 2000, 21500]]);

  // Desde ontem: entre 0h e 2h (Brasília) o pedido cancelado "há 2 horas" ainda é de ontem.
  const ontem = (await db.query("select ((now() at time zone 'America/Sao_Paulo')::date - 1)::text d")).rows[0].d;
  const a = await rpc(ids.atendimento, 'abandonados', { inicio: ontem, fim: hoje });
  assert.equal(a.quantidade, 2, 'cancelled + Pix unpaid for 1 hour; the brand-new order is not counted');
  assert.equal(a.recuperados, 1);
  assert.ok(a.lista.every((x) => x.telefone && x.itens));
});

test('report permissions by role', async (t) => {
  const { ids, rpc } = await setup(t);
  await assert.rejects(rpc(ids.marketing, 'geral'), /privilege/);
  await assert.rejects(rpc(ids.financeiro, 'abandonados'), /privilege/);
  await assert.rejects(rpc(ids.financeiro, 'clientes'), /privilege/);
  await assert.rejects(rpc(ids.atendimento, 'geral'), /privilege/);
  await assert.rejects(rpc(ids.dono, 'geral', { inicio: '2026-01-01', fim: '2025-01-01' }), /Período inválido/);
  await assert.rejects(rpc(ids.dono, 'apagar'), /Ação desconhecida/);
  assert.ok(await rpc(ids.financeiro, 'cupons'));
});

test('migration 051 is reversible', async (t) => {
  const { db } = await setup(t);
  await db.exec(await readFile(new URL('../db/reverter/051_relatorios_gerenciais_down.sql', import.meta.url), 'utf8'));
  const { rows } = await db.query("select to_regprocedure('public.sc_relatorios(text,jsonb)') f, to_regprocedure('sports.relatorio_gasto_anuncios(date,date)') g");
  assert.deepEqual(rows[0], { f: null, g: null });
  await db.exec(await readFile(new URL('../db/migrations/051_relatorios_gerenciais.sql', import.meta.url), 'utf8'));
});
