import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';
import { createLeads, parseLead } from '../server/leads.mjs';
import { createTikTokAdsClient, syncTikTokAds, createTikTokAdsRoutes, tiktokAdsConfig, TIKTOK_ADS_API } from '../server/tiktok-ads.mjs';
import { integrationStatus } from '../server/integracoes.mjs';
import { leadForm } from '../server/store-markup.mjs';

async function setup(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec("create role anon; create role authenticated; create schema auth; create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;");
  const dir = new URL('../db/migrations/', import.meta.url);
  for (const nome of (await readdir(dir)).filter((s) => s.endsWith('.sql')).sort()) await db.exec(await readFile(new URL(nome, dir), 'utf8'));
  const ids = { marketing: randomUUID(), estoque: randomUUID(), atendimento: randomUUID(), gerente: randomUUID() };
  await db.query("INSERT INTO sports.admins (subject_id, role) VALUES ($1, 'marketing'), ($2, 'estoque'), ($3, 'atendimento'), ($4, 'gerente')", [ids.marketing, ids.estoque, ids.atendimento, ids.gerente]);
  const as = (who) => async (sql, args = []) => {
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [who]);
    await db.exec('set role authenticated');
    try { return (await db.query(sql, args)).rows[0].r; } finally { await db.exec('reset role'); }
  };
  const rpc = (fn, who = ids.marketing) => (acao, dados = {}) => as(who)(`select public.${fn}($1, $2::jsonb) r`, [acao, JSON.stringify(dados)]);
  return { db, ids, rpc };
}

const pagar = (db, orderId, cents) => db.query("INSERT INTO sports.payments (order_id, provider, provider_charge_id, idempotency_key, amount_cents, status, expires_at, paid_at) VALUES ($1, 'vizzionpay', $2, $3, $4, 'paid', now() + interval '1 hour', now())", [orderId, 'ch_' + randomUUID(), randomUUID(), cents]);
const serve = (app, t) => { const s = app.listen(0); t.after(() => s.close()); return `http://127.0.0.1:${s.address().port}`; };
const UA = 'Mozilla/5.0 (Windows NT 10.0) Chrome/130';

test('lead form validation: email or WhatsApp, LGPD consent, honeypot, safe page path', () => {
  assert.equal(parseLead({ consentimento: 'on' }).erro, 'Informe seu e-mail ou WhatsApp.');
  assert.match(parseLead({ email: 'x@', consentimento: 'on' }).erro, /e-mail/);
  assert.match(parseLead({ whatsapp: '1234', consentimento: 'on' }).erro, /WhatsApp/);
  assert.match(parseLead({ email: 'a@b.com' }).erro, /autorização/);
  assert.equal(parseLead({ email: 'a@b.com', consentimento: 'on', site: 'http://spam' }).bot, true);
  assert.deepEqual(parseLead({ nome: ' Ana  <b>', email: ' Ana@Email.COM ', whatsapp: '(11) 91234-5678', consentimento: 'on', origem: 'rodape', pagina: '/produto/x' }).lead,
    { nome: 'Ana b', email: 'ana@email.com', whatsapp: '5511912345678', origem: 'rodape', pagina: '/produto/x' });
  assert.equal(parseLead({ whatsapp: '+55 21 3456-7890', consentimento: 'on' }).lead.whatsapp, '552134567890', 'landline with DDI');
  assert.equal(parseLead({ email: 'a@b.com', consentimento: 'on', pagina: '//evil.example/x', origem: 'hack' }).lead.pagina, null);
  assert.equal(parseLead({ email: 'a@b.com', consentimento: 'on', origem: 'hack' }).lead.origem, 'site');
  assert.match(leadForm(), /action="\/leads"/);
  assert.match(leadForm(), /name="consentimento"[^>]*required/);
});

test('POST /leads stores without login, dedupes by e-mail/WhatsApp, keeps campaign, blocks cross-site', async (t) => {
  const { db } = await setup(t);
  const app = express().use(createLeads({ db, log: () => {} }).router);
  const base = serve(app, t);
  const post = (body, headers = {}) => fetch(base + '/leads', { method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': UA, ...headers }, body: new URLSearchParams(body).toString() });

  const json = await post({ nome: 'Ana', email: 'ana@email.com', consentimento: 'on', origem: 'rodape', pagina: '/catalogo' },
    { Accept: 'application/json', Cookie: 'sc_utm=tiktok|cpc|lancamento-society||', 'Sec-Fetch-Site': 'same-origin' });
  assert.equal(json.status, 201);
  assert.equal((await json.json()).ok, true);

  // Sem JavaScript: redireciona de volta para a página com o aviso.
  const form = await post({ whatsapp: '11 91234-5678', email: 'ANA@email.com', consentimento: 'on' }, { Referer: base + '/produto/chuteira-x' });
  assert.equal(form.status, 303);
  assert.equal(form.headers.get('location'), '/produto/chuteira-x?lead=ok#receba-ofertas');

  const { rows } = await db.query('SELECT nome, email, whatsapp, origem, pagina, utm_source, utm_campaign, cadastros, status FROM sports.leads');
  assert.equal(rows.length, 1, 'same e-mail does not duplicate');
  assert.deepEqual(rows[0], { nome: 'Ana', email: 'ana@email.com', whatsapp: '5511912345678', origem: 'rodape', pagina: '/catalogo',
    utm_source: 'tiktok', utm_campaign: 'lancamento-society', cadastros: 2, status: 'novo' });

  const sem = await post({ email: 'b@b.com' }, { Accept: 'application/json' });
  assert.equal(sem.status, 400);
  assert.match((await sem.json()).mensagem, /autorização/);
  assert.equal((await post({ email: 'c@c.com', consentimento: 'on' }, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await post({ email: 'c@c.com', consentimento: 'on' }, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  const bot = await post({ email: 'd@d.com', consentimento: 'on' }, { 'User-Agent': 'curl/8.0', Accept: 'application/json' });
  assert.equal(bot.status, 200, 'bots get a neutral answer');
  assert.equal((await db.query('SELECT count(*)::int n FROM sports.leads')).rows[0].n, 1, 'nothing stored for blocked or invalid posts');
});

test('panel: leads summary, list, status, delete (LGPD) and roles', async (t) => {
  const { db, ids, rpc } = await setup(t);
  const leads = createLeads({ db, log: () => {} });
  await leads.record({ nome: 'Ana', email: 'ana@email.com', whatsapp: null, origem: 'rodape', pagina: '/' }, { source: 'tiktok', medium: 'cpc', campaign: 'lancamento' });
  await leads.record({ nome: null, email: null, whatsapp: '5511912345678', origem: 'produto', pagina: '/produto/x' });
  await db.query("UPDATE sports.leads SET criado_em = now() - interval '40 days' WHERE whatsapp IS NOT NULL");
  // Ana comprou depois do cadastro (mesmo e-mail, pedido pago).
  const { rows: [c] } = await db.query("INSERT INTO sports.customers (full_name, email, phone) VALUES ('Ana', 'ana@email.com', '11') RETURNING id");
  const { rows: [o] } = await db.query("INSERT INTO sports.orders (customer_id, status, subtotal_cents, shipping_cents) VALUES ($1, 'confirmed', 29990, 0) RETURNING id", [c.id]);
  await pagar(db, o.id, 29990);

  await assert.rejects(rpc('sc_leads', ids.estoque)('resumo'), { code: '42501' });
  const r = await rpc('sc_leads')('listar', { dias: 30 });
  assert.equal(r.total, 2);
  assert.equal(r.periodo, 1);
  assert.equal(r.de_campanha, 1);
  assert.equal(r.compraram, 1);
  assert.equal(r.por_dia.length, 30);
  assert.match(r.por_dia[0].dia, /^\d{4}-\d{2}-\d{2}$/, 'plain date for the chart labels');
  assert.deepEqual(r.por_campanha, [{ utm_campaign: 'lancamento', utm_source: 'tiktok', leads: 1 }]);
  assert.equal(r.leads.length, 1);
  assert.equal((await rpc('sc_leads')('listar', { dias: 90 })).leads.length, 2);
  assert.equal((await rpc('sc_leads')('listar', { dias: 90, busca: '91234' })).leads.length, 1);
  const hoje = new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
  assert.equal((await rpc('sc_leads')('resumo', { inicio: '2020-01-01', fim: '2020-01-31' })).periodo, 0, 'custom period in the past');
  assert.equal((await rpc('sc_leads')('resumo', { inicio: hoje, fim: hoje })).periodo, 1);

  const id = r.leads[0].id;
  await rpc('sc_leads', ids.atendimento)('status', { id, status: 'contatado' });
  assert.equal((await rpc('sc_leads')('listar', { status: 'contatado' })).leads.length, 1);
  await assert.rejects(rpc('sc_leads')('status', { id, status: 'vip' }), /Situação/);
  await assert.rejects(rpc('sc_leads')('excluir', { id }), { code: '42501' }, 'marketing cannot delete');
  await rpc('sc_leads', ids.gerente)('excluir', { id });
  assert.equal((await db.query('SELECT count(*)::int n FROM sports.leads')).rows[0].n, 1);
  assert.equal((await db.query("SELECT count(*)::int n FROM sports.admin_audit WHERE action LIKE 'lead_%'")).rows[0].n, 2);
});

/** API do TikTok simulada no formato oficial ({ code, message, data: { list, page_info } }). */
function fakeTikTok({ code = 0 } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), token: init.headers['Access-Token'] });
    const u = new URL(url);
    if (code) return new Response(JSON.stringify({ code, message: 'Access token is invalid', data: {} }));
    if (u.pathname.endsWith('/campaign/get/')) {
      return new Response(JSON.stringify({ code: 0, message: 'OK', data: { list: [
        { campaign_id: '1800000000000001', campaign_name: 'Lançamento Society', operation_status: 'ENABLE' },
        { campaign_id: '1800000000000002', campaign_name: 'Remarketing geral', operation_status: 'DISABLE' }], page_info: { page: 1, total_page: 1 } } }));
    }
    const hoje = new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
    return new Response(JSON.stringify({ code: 0, message: 'OK', data: { list: [
      { dimensions: { campaign_id: '1800000000000001', stat_time_day: hoje + ' 00:00:00' }, metrics: { spend: '120.50', impressions: '30000', clicks: '600', conversion: '9', complete_payment: '3' } },
      { dimensions: { campaign_id: '1800000000000002', stat_time_day: hoje + ' 00:00:00' }, metrics: { spend: '50.00', impressions: '8000', clicks: '100', conversion: '0', complete_payment: '0' } },
      { dimensions: { campaign_id: '1800000000000002', stat_time_day: '2020-01-01 00:00:00' }, metrics: { spend: '0', impressions: '0', clicks: '0', conversion: '0', complete_payment: '0' } }],
    page_info: { page: 1, total_page: 1 } } }));
  };
  return { calls, fetchImpl };
}

test('tiktok ads: config, official request shape, sync to daily table, panel metrics with store sales and leads', async (t) => {
  assert.equal(tiktokAdsConfig({}), null);
  assert.match(tiktokAdsConfig({ TIKTOK_ADS_ACCESS_TOKEN: 'x', TIKTOK_ADS_ADVERTISER_ID: 'abc' }).error, /só números/);
  assert.deepEqual(tiktokAdsConfig({ TIKTOK_ADS_ACCESS_TOKEN: 'tok', TIKTOK_ADS_ADVERTISER_ID: '7000000000001' }), { token: 'tok', advertiserId: '7000000000001', advertiserIds: ['7000000000001'] });
  assert.deepEqual(tiktokAdsConfig({ TIKTOK_ADS_ACCESS_TOKEN: 'tok', TIKTOK_ADS_ADVERTISER_ID: '7000000000001, 7000000000002' }).advertiserIds, ['7000000000001', '7000000000002']);
  assert.equal(integrationStatus({ env: {} }).itens.find((i) => i.id === 'tiktok_ads').estado, 'desligado');
  assert.equal(integrationStatus({ env: { TIKTOK_ADS_ACCESS_TOKEN: 'tok', TIKTOK_ADS_ADVERTISER_ID: '7000000000001', CRON_SECRET: 's' } }).itens.find((i) => i.id === 'tiktok_ads').estado, 'ligado');

  const { db, ids, rpc } = await setup(t);
  const fake = fakeTikTok();
  const client = createTikTokAdsClient({ token: 'tok-secreto', advertiserId: '7000000000001', fetchImpl: fake.fetchImpl });
  const r = await syncTikTokAds({ db, client });
  assert.deepEqual(r, { ok: true, campanhas: 2, linhas: 3, anuncios: 0 });
  const rel = new URL(fake.calls.find((c) => c.url.includes('/report/integrated/get/')).url);
  assert.equal(rel.origin + rel.pathname, TIKTOK_ADS_API + '/report/integrated/get/');
  assert.equal(rel.searchParams.get('data_level'), 'AUCTION_CAMPAIGN');
  assert.equal(rel.searchParams.get('report_type'), 'BASIC');
  assert.deepEqual(JSON.parse(rel.searchParams.get('dimensions')), ['campaign_id', 'stat_time_day']);
  assert.ok(JSON.parse(rel.searchParams.get('metrics')).includes('spend'));
  assert.ok(fake.calls.every((c) => c.token === 'tok-secreto' && !c.url.includes('tok-secreto')), 'token only in the header');
  assert.equal((await db.query('SELECT count(*)::int n FROM sports.ads_campanhas_dia')).rows[0].n, 2, 'zero rows are skipped');

  // Campanha do painel com o mesmo identificador do nome no TikTok + uma venda paga e um lead dela.
  await rpc('sc_marketing')('criar', { nome: 'Lançamento Society', plataforma: 'tiktok', utm_campaign: 'lancamento-society', origem: 'tiktok', meio: 'cpc' });
  const { rows: [o] } = await db.query("INSERT INTO sports.orders (status, subtotal_cents, shipping_cents) VALUES ('confirmed', 49990, 0) RETURNING id, total_cents");
  await db.query("INSERT INTO sports.order_attribution (order_id, utm_source, utm_campaign) VALUES ($1, 'tiktok', 'lancamento-society')", [o.id]);
  await pagar(db, o.id, o.total_cents);
  await createLeads({ db }).record({ nome: null, email: 'z@z.com', whatsapp: null, origem: 'rodape', pagina: '/' }, { source: 'tiktok', campaign: 'lancamento-society' });

  await assert.rejects(rpc('sc_ads', ids.estoque)('tiktok'), { code: '42501' });
  const ads = await rpc('sc_ads')('tiktok', { dias: 7 });
  assert.equal(ads.sincronizacao.ok, true);
  const [a, b] = ads.campanhas;
  assert.equal(a.id, '1800000000000001');
  assert.equal(a.gasto_centavos, 12050);
  assert.equal(a.cliques, 600);
  assert.equal(a.utm_campaign, 'lancamento-society', 'automatic link by name');
  assert.equal(a.pagos, 1);
  assert.equal(a.receita_centavos, o.total_cents);
  assert.equal(a.leads, 1);
  assert.equal(b.utm_campaign, null);

  // Vínculo manual: a segunda campanha passa a contar as vendas da campanha do painel.
  const painelId = ads.painel[0].id;
  await rpc('sc_ads')('vincular', { ads_campanha_id: '1800000000000002', id: painelId });
  const depois = await rpc('sc_ads')('tiktok', { dias: 7 });
  assert.equal(depois.campanhas.find((c) => c.id === '1800000000000002').utm_campaign, 'lancamento-society');
  await assert.rejects(rpc('sc_ads')('vincular', { ads_campanha_id: 'abc' }), /inválida/);

  // Erro da API: fica registrado para o painel, sem apagar os dados anteriores.
  const falha = await syncTikTokAds({ db, client: createTikTokAdsClient({ token: 't', advertiserId: '1', fetchImpl: fakeTikTok({ code: 40105 }).fetchImpl }) });
  assert.equal(falha.ok, false);
  assert.match(falha.mensagem, /40105/);
  const s = await rpc('sc_ads')('tiktok', { dias: 7 });
  assert.equal(s.sincronizacao.ok, false);
  assert.equal(s.campanhas.length, 2);
});

test('tiktok ads routes: panel sync needs a valid admin session; cron needs CRON_SECRET', async (t) => {
  const { db, ids } = await setup(t);
  const client = createTikTokAdsClient({ token: 't', advertiserId: '1', fetchImpl: fakeTikTok().fetchImpl });
  const auth = { getUser: async (token) => (token === 'token-marketing-valido-123' ? { data: { user: { id: ids.marketing } } }
    : token === 'token-estoque-valido-1234' ? { data: { user: { id: ids.estoque } } } : { data: null, error: { status: 401 } }) };
  const app = express().use(createTikTokAdsRoutes({ db, client, auth, express, cronSecret: 'segredo-do-cron', panelOrigins: ['https://painel.example'], log: () => {} }));
  const base = serve(app, t);
  const sync = (token, origin = 'https://painel.example') => fetch(base + '/api/tiktok-ads/sincronizar', { method: 'POST', headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), Origin: origin } });

  assert.equal((await sync('')).status, 401);
  assert.equal((await sync('token-invalido-qualquer-xyz')).status, 401);
  assert.equal((await sync('token-estoque-valido-1234')).status, 403);
  const ok = await sync('token-marketing-valido-123');
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('access-control-allow-origin'), 'https://painel.example');
  assert.match((await ok.json()).mensagem, /2 campanha/);
  const outro = await sync('token-marketing-valido-123', 'https://evil.example');
  assert.equal(outro.headers.get('access-control-allow-origin'), null);
  const pre = await fetch(base + '/api/tiktok-ads/sincronizar', { method: 'OPTIONS', headers: { Origin: 'https://painel.example' } });
  assert.equal(pre.status, 204);
  assert.match(pre.headers.get('access-control-allow-headers'), /Authorization/);

  assert.equal((await fetch(base + '/api/cron/tiktok-ads')).status, 401);
  assert.equal((await fetch(base + '/api/cron/tiktok-ads', { headers: { Authorization: 'Bearer errado' } })).status, 401);
  assert.equal((await fetch(base + '/api/cron/tiktok-ads', { headers: { Authorization: 'Bearer segredo-do-cron' } })).status, 200);
});
