import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { createTikTokAdsClient, syncTikTokAds, alertasTrafego } from '../server/tiktok-ads.mjs';

async function setup(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec("create role anon; create role authenticated; create schema auth; create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;");
  const dir = new URL('../db/migrations/', import.meta.url);
  for (const n of (await readdir(dir)).filter((s) => s.endsWith('.sql')).sort()) await db.exec(await readFile(new URL(n, dir), 'utf8'));
  const ids = { dono: randomUUID(), marketing: randomUUID(), atendimento: randomUUID() };
  await db.query("insert into sports.admins (subject_id, role) values ($1, 'superadmin'), ($2, 'marketing'), ($3, 'atendimento')", [ids.dono, ids.marketing, ids.atendimento]);
  const rpc = async (who, acao, dados = {}) => {
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [who]);
    try { return (await db.query('select public.sc_trafego($1, $2) r', [acao, JSON.stringify(dados)])).rows[0].r; }
    finally { await db.query("select set_config('request.jwt.claim.sub', '', false)"); }
  };
  return { db, ids, rpc };
}

async function cenario(db) {
  await db.exec(`
    INSERT INTO sports.categories (name, slug) VALUES ('Campo T', 'campo-trafego') ON CONFLICT DO NOTHING;
    INSERT INTO sports.products (category_id, name, slug, published_at) SELECT id, 'Chuteira A', 'trafego-a', now() FROM sports.categories WHERE slug = 'campo-trafego';
    INSERT INTO sports.products (category_id, name, slug, published_at) SELECT id, 'Chuteira B', 'trafego-b', now() FROM sports.categories WHERE slug = 'campo-trafego';
    INSERT INTO sports.variants (product_id, sku, size_label, color_label, price_cents, active, unlimited_stock, cost_cents)
      SELECT id, slug || '-40', '40', 'Preta', 20000, true, true, CASE WHEN slug = 'trafego-a' THEN 8000 END FROM sports.products WHERE slug LIKE 'trafego-%';
    UPDATE sports.ads_config SET taxa_pix_bp = 100, taxa_cartao_bp = 400, imposto_bp = 600, janela_dias = 30;
    INSERT INTO sports.ads_anuncios_dia (plataforma, conta_id, anuncio_id, dia, anuncio_nome, conjunto_id, conjunto_nome, campanha_id, campanha_nome, gasto_centavos, impressoes, cliques)
      VALUES ('tiktok', '1', '333', current_date, 'Video 1', '222', 'Conj', '111', 'Camp X', 10000, 5000, 100),
             ('tiktok', '1', '334', current_date, 'Video 2', '222', 'Conj', '111', 'Camp X', 5000, 2000, 40);
    INSERT INTO sports.ads_campanhas_dia (plataforma, campanha_id, dia, campanha_nome, gasto_centavos) VALUES ('tiktok', '999', current_date, 'Antiga', 3000);
    INSERT INTO sports.ads_gastos_manuais (plataforma, campanha, dia, valor_cents) VALUES ('meta', 'promo', current_date, 4000);`);
  const pedido = async ({ status, produto, frete = 0, metodo = 'pix', utm, clique = null }) => {
    const { rows: [o] } = await db.query('INSERT INTO sports.orders (status, subtotal_cents, shipping_cents) VALUES ($1, 20000, $2) RETURNING id, total_cents', [status, frete]);
    await db.query(`INSERT INTO sports.order_items (order_id, variant_id, sku_snapshot, product_snapshot, size_snapshot, color_snapshot, quantity, unit_price_cents)
      SELECT $1, v.id, v.sku, 'x', '40', 'Preta', 1, 20000 FROM sports.variants v JOIN sports.products p ON p.id = v.product_id WHERE p.slug = $2`, [o.id, produto]);
    const pago = ['confirmed', 'refunded'].includes(status);
    await db.query(`INSERT INTO sports.payments (order_id, provider, provider_charge_id, idempotency_key, amount_cents, status, expires_at, paid_at, method)
      VALUES ($1, 'mercadopago', $2, $3, $4, $5, now() + interval '1 day', $6, $7)`,
    [o.id, randomUUID(), randomUUID(), o.total_cents, status === 'confirmed' ? 'paid' : status === 'refunded' ? 'refunded' : 'pending', pago ? new Date() : null, metodo]);
    await db.query(`INSERT INTO sports.order_attribution (order_id, utm_source, utm_campaign, utm_content, utm_term, ad_id, clicked_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7)`, [o.id, utm.source, utm.campaign, utm.content ?? null, utm.term ?? null, utm.ad ?? null, clique]);
    return o.id;
  };
  await pedido({ status: 'confirmed', produto: 'trafego-a', frete: 1500, utm: { source: 'tiktok', campaign: 'lancamento', ad: '333' } });
  await pedido({ status: 'awaiting_payment', produto: 'trafego-a', utm: { source: 'tiktok', campaign: 'lancamento', content: 'video 2', term: 'conj' } });
  await pedido({ status: 'confirmed', produto: 'trafego-b', metodo: 'cartao', utm: { source: 'tiktok', campaign: 'antiga' } });
  await pedido({ status: 'refunded', produto: 'trafego-a', utm: { source: 'tiktok', campaign: 'lancamento', ad: '333' } });
  await pedido({ status: 'confirmed', produto: 'trafego-a', utm: { source: 'meta', campaign: 'promo' } });
  // Clique fora da janela de 30 dias: não conta.
  await pedido({ status: 'confirmed', produto: 'trafego-a', utm: { source: 'tiktok', campaign: 'lancamento', ad: '333' }, clique: new Date(Date.now() - 31 * 86_400_000) });
}

test('paid traffic: sales matched to ad by id, by name and by campaign, with profit after cost, gateway fee, tax and shipping', async (t) => {
  const { db, ids, rpc } = await setup(t);
  await cenario(db);
  const r = await rpc(ids.marketing, 'painel', {});
  const linha = (id) => r.linhas.find((l) => (l.anuncio_id ?? l.campanha_id) === id);
  // Pix 1%, imposto 6%, frete cobrado 15,00, custo 80,00: 215,00 − 80,00 − 2,15 − 12,90 − 15,00 = 104,95.
  assert.deepEqual([linha('333').aprovadas, linha('333').receita, linha('333').lucro_bruto, linha('333').reembolsadas], [1, 21500, 10495, 1]);
  assert.deepEqual([linha('333').gasto, linha('333').cliques, linha('333').campanha, linha('333').conjunto], [10000, 100, 'Camp X', 'Conj']);
  assert.deepEqual([linha('334').pendentes, linha('334').aprovadas], [1, 0], 'matched by ad and ad group names (utm_content/utm_term)');
  // Campanha só com resumo por campanha: pedido ligado pelo nome; cartão 4% + imposto 6%, sem custo cadastrado.
  assert.deepEqual([linha('999').aprovadas, linha('999').lucro_bruto, linha('999').anuncio_id], [1, 18000, null]);
  assert.deepEqual([r.situacoes.aprovadas, r.situacoes.pendentes, r.situacoes.reembolsadas, r.situacoes.custo_incompleto], [2, 1, 1, 1]);
  assert.equal(r.gasto_anuncios, 18000);
  assert.equal(r.gasto_manual, 0, 'meta spend is not part of the TikTok view');

  const todas = await rpc(ids.dono, 'painel', { origem: 'todas' });
  assert.deepEqual(todas.manuais, [{ plataforma: 'meta', campanha: 'promo', gasto: 4000, aprovadas: 1, receita: 20000, lucro_bruto: 20000 - 8000 - 200 - 1200 }]);
  assert.equal(todas.situacoes.aprovadas, 3);
  assert.equal(todas.editor, true);
});

test('paid traffic: roles, settings, manual spend and product cost (audited)', async (t) => {
  const { db, ids, rpc } = await setup(t);
  await cenario(db);
  await assert.rejects(rpc(ids.atendimento, 'painel'), /privilege/i);
  await assert.rejects(rpc(ids.marketing, 'salvar_config', { taxa_pix_bp: 99 }), /privilege/i);
  assert.equal((await rpc(ids.marketing, 'painel')).editor, false);

  const cfg = await rpc(ids.dono, 'salvar_config', { taxa_pix_bp: 99, taxa_cartao_bp: 499, imposto_bp: 0, custo_fixo_mes_cents: 300000, janela_dias: 7, alerta_roas_min: '1.5', alerta_cpa_max_cents: '', alerta_gasto_sem_venda_cents: 5000 });
  assert.deepEqual([cfg.taxa_pix_bp, cfg.janela_dias, Number(cfg.alerta_roas_min), cfg.alerta_cpa_max_cents, cfg.alerta_gasto_sem_venda_cents], [99, 7, 1.5, null, 5000]);
  await assert.rejects(rpc(ids.dono, 'salvar_config', { janela_dias: 90 }), /check/i);
  assert.equal((await rpc(ids.dono, 'painel')).custo_fixo, 300000 * 7 / 30 | 0);

  const g = await rpc(ids.dono, 'salvar_gasto', { plataforma: 'kwai', campanha: ' Black ', dia: new Date().toISOString().slice(0, 10), valor_cents: 2500, descricao: 'Boost' });
  assert.equal(g.campanha, 'black');
  await assert.rejects(rpc(ids.dono, 'salvar_gasto', { plataforma: 'orkut', campanha: 'x', dia: '2026-12-01', valor_cents: 1 }), /check/i);
  assert.equal((await rpc(ids.marketing, 'gastos')).length, 2);
  await rpc(ids.dono, 'apagar_gasto', { id: g.id });

  const custos = await rpc(ids.marketing, 'custos');
  const b = custos.find((p) => p.nome === 'Chuteira B');
  assert.equal(b.sem_custo, 1);
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [ids.dono]);
  await rpc(ids.dono, 'salvar_custo', { produto: b.id, custo_cents: 7000 });
  const { rows: [aud] } = await db.query("SELECT depois FROM sports.admin_audit WHERE action = 'variants.update' ORDER BY id DESC LIMIT 1");
  assert.deepEqual(aud.depois, { cost_cents: 7000 });
  const { rows: acoes } = await db.query("SELECT action FROM sports.admin_audit WHERE action LIKE 'trafego.%' ORDER BY id");
  assert.deepEqual(acoes.map((a) => a.action), ['trafego.config', 'trafego.gasto', 'trafego.gasto_apagado']);
});

test('050 is reversible and can be applied again', async (t) => {
  const { db } = await setup(t);
  await db.exec(await readFile(new URL('../db/reverter/050_trafego_pago_down.sql', import.meta.url), 'utf8'));
  const { rows: [r] } = await db.query(`SELECT to_regclass('sports.ads_anuncios_dia') t, to_regprocedure('public.sc_trafego(text,jsonb)') f,
    (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'sports' AND table_name = 'variants' AND column_name = 'cost_cents')::int c`);
  assert.deepEqual([r.t, r.f, r.c], [null, null, 0]);
  await db.exec(await readFile(new URL('../db/migrations/050_trafego_pago.sql', import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL('../db/migrations/050_trafego_pago.sql', import.meta.url), 'utf8'));
});

test('tiktok sync by ad for several accounts, then alerts once per campaign, day and type', async (t) => {
  const { db, rpc, ids } = await setup(t);
  const hoje = new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
  const chamadas = [];
  const fake = (conta) => async (url) => {
    const u = new URL(url);
    chamadas.push(u);
    const ok = (list) => new Response(JSON.stringify({ code: 0, message: 'OK', data: { list, page_info: { page: 1, total_page: 1 } } }));
    if (u.pathname.endsWith('/campaign/get/')) return ok([{ campaign_id: conta + '1', campaign_name: 'Camp ' + conta, operation_status: 'ENABLE' }]);
    if (u.searchParams.get('data_level') === 'AUCTION_CAMPAIGN') {
      return ok([{ dimensions: { campaign_id: conta + '1', stat_time_day: hoje + ' 00:00:00' }, metrics: { spend: '80.00', impressions: '1000', clicks: '10' } }]);
    }
    return ok([
      { dimensions: { ad_id: conta + '11', stat_time_day: hoje + ' 00:00:00' }, metrics: { spend: '60.00', impressions: '700', clicks: '7',
        campaign_id: conta + '1', campaign_name: 'Camp ' + conta, adgroup_id: conta + '5', adgroup_name: 'Grupo', ad_name: 'Video ' + conta } },
      { dimensions: { ad_id: conta + '12', stat_time_day: hoje + ' 00:00:00' }, metrics: { spend: '20.00', impressions: '300', clicks: '3',
        campaign_id: conta + '1', campaign_name: 'Camp ' + conta, adgroup_id: conta + '5', adgroup_name: 'Grupo', ad_name: '-' } }]);
  };
  const clients = ['70001', '70002'].map((id) => createTikTokAdsClient({ token: 't', advertiserId: id, fetchImpl: fake(id) }));
  const r = await syncTikTokAds({ db, clients });
  assert.deepEqual(r, { ok: true, campanhas: 2, linhas: 2, anuncios: 4 });
  const rel = chamadas.find((u) => u.searchParams.get('data_level') === 'AUCTION_AD');
  assert.deepEqual(JSON.parse(rel.searchParams.get('dimensions')), ['ad_id', 'stat_time_day']);
  assert.ok(JSON.parse(rel.searchParams.get('metrics')).includes('adgroup_name'));
  const { rows } = await db.query("SELECT conta_id, anuncio_id, anuncio_nome, conjunto_nome, campanha_nome, gasto_centavos FROM sports.ads_anuncios_dia ORDER BY anuncio_id");
  assert.deepEqual(rows.map((x) => [x.conta_id, x.anuncio_id, x.anuncio_nome, x.gasto_centavos]),
    [['70001', '7000111', 'Video 70001', 6000], ['70001', '7000112', null, 2000], ['70002', '7000211', 'Video 70002', 6000], ['70002', '7000212', null, 2000]]);
  // Nova sincronização substitui o período (sem duplicar).
  await syncTikTokAds({ db, clients });
  assert.equal((await db.query('SELECT count(*)::int n FROM sports.ads_anuncios_dia')).rows[0].n, 4);

  const enviados = [];
  const notificar = async (m) => { if (!enviados.some((e) => e.chave === m.chave)) enviados.push(m); };
  assert.deepEqual(await alertasTrafego({ db, notificar, dia: hoje }), [], 'no thresholds, no alerts');
  await rpc(ids.dono, 'salvar_config', { alerta_gasto_sem_venda_cents: 5000, alerta_roas_min: 2 });
  const a = await alertasTrafego({ db, notificar, dia: hoje });
  assert.deepEqual(a.map((x) => [x.tipo, x.c.id, x.c.gasto]), [['sem_venda', '700011', 8000], ['sem_venda', '700021', 8000]]);
  await alertasTrafego({ db, notificar, dia: hoje });
  assert.equal(enviados.length, 2);
  assert.equal(enviados[0].tipo, 'trafego');
  assert.match(enviados[0].corpo, /Camp 70001: R\$\s80,00 gastos hoje sem nenhuma venda aprovada/);
});
