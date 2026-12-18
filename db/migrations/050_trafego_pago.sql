-- Fase 3: tráfego pago no estilo UTMfy (campanha › conjunto › anúncio com ROAS, CPA, lucro e margem).
-- Rodar no SQL Editor do Supabase depois da 049 (pode repetir). Reversão: db/reverter/050_trafego_pago_down.sql.
--
-- O que muda (tudo aditivo; não altera pedidos, preços nem estoque):
--   1. Atribuição do pedido ganha o ID do anúncio (utm_id), os IDs de clique (ttclid, fbclid, gclid) e a hora do clique.
--   2. sports.ads_anuncios_dia: métricas diárias do TikTok por anúncio (gravadas pelo servidor da loja).
--   3. sports.variants.cost_cents: custo do produto (opcional) para calcular o lucro.
--   4. sports.ads_config: taxas do gateway, imposto, custo de envio, custos fixos, janela de atribuição e alertas.
--   5. sports.ads_gastos_manuais: gasto de plataformas sem integração (Meta, Google, Kwai, influenciador…).
--   6. sports.order_tiktok_signals: sinais do navegador para a compra na Events API do TikTok (apagados após o envio).
--   7. public.sc_trafego: tela "Tráfego pago" do painel.

-- 1. Atribuição -------------------------------------------------------------------------------
alter table sports.order_attribution add column if not exists ad_id text;
alter table sports.order_attribution add column if not exists ttclid text;
alter table sports.order_attribution add column if not exists fbclid text;
alter table sports.order_attribution add column if not exists gclid text;
alter table sports.order_attribution add column if not exists clicked_at timestamptz;
do $$ begin
  alter table sports.order_attribution add constraint order_attribution_ids_ck check (
    (ad_id is null or ad_id ~ '^[0-9]{1,30}$')
    and (ttclid is null or ttclid ~ '^[A-Za-z0-9._-]{1,255}$')
    and (fbclid is null or fbclid ~ '^[A-Za-z0-9._-]{1,255}$')
    and (gclid is null or gclid ~ '^[A-Za-z0-9._-]{1,255}$'));
exception when duplicate_object then null; end $$;
create index if not exists order_attribution_ad on sports.order_attribution (ad_id) where ad_id is not null;

-- 2. Métricas por anúncio ----------------------------------------------------------------------
create table if not exists sports.ads_anuncios_dia (
  plataforma text not null check (plataforma in ('tiktok')),
  conta_id text not null check (conta_id ~ '^[0-9]{1,30}$'),
  anuncio_id text not null check (anuncio_id ~ '^[0-9]{1,30}$'),
  dia date not null,
  anuncio_nome text check (anuncio_nome is null or length(anuncio_nome) <= 512),
  conjunto_id text check (conjunto_id is null or conjunto_id ~ '^[0-9]{1,30}$'),
  conjunto_nome text check (conjunto_nome is null or length(conjunto_nome) <= 512),
  campanha_id text not null check (campanha_id ~ '^[0-9]{1,30}$'),
  campanha_nome text check (campanha_nome is null or length(campanha_nome) <= 512),
  status text check (status is null or length(status) <= 60),
  gasto_centavos bigint not null default 0 check (gasto_centavos >= 0),
  impressoes bigint not null default 0 check (impressoes >= 0),
  cliques bigint not null default 0 check (cliques >= 0),
  conversoes bigint not null default 0 check (conversoes >= 0),
  compras bigint not null default 0 check (compras >= 0),
  atualizado_em timestamptz not null default now(),
  primary key (plataforma, anuncio_id, dia)
);
create index if not exists ads_anuncios_dia_dia on sports.ads_anuncios_dia (plataforma, dia);
alter table sports.ads_anuncios_dia enable row level security;
revoke all on sports.ads_anuncios_dia from public;

-- 3. Custo do produto ----------------------------------------------------------------------------
alter table sports.variants add column if not exists cost_cents integer;
do $$ begin
  alter table sports.variants add constraint variants_cost_ck check (cost_cents is null or cost_cents between 0 and 100000000);
exception when duplicate_object then null; end $$;
-- Auditoria (049): o custo também passa a ser registrado com antes → depois.
drop trigger if exists auditar on sports.variants;
create trigger auditar after insert or update or delete on sports.variants for each row
  execute function sports.auditar_alteracao('price_cents', 'sale_price_cents', 'active', 'unlimited_stock', 'sku', 'cost_cents');

-- 4. Configuração ---------------------------------------------------------------------------------
create table if not exists sports.ads_config (
  singleton boolean primary key default true check (singleton),
  taxa_pix_bp integer not null default 0 check (taxa_pix_bp between 0 and 5000),          -- 1 bp = 0,01%
  taxa_cartao_bp integer not null default 0 check (taxa_cartao_bp between 0 and 5000),
  imposto_bp integer not null default 0 check (imposto_bp between 0 and 5000),
  frete_custo_cents integer check (frete_custo_cents is null or frete_custo_cents between 0 and 1000000), -- vazio = o frete cobrado
  custo_padrao_bp integer check (custo_padrao_bp is null or custo_padrao_bp between 0 and 10000),       -- produto sem custo cadastrado
  custo_fixo_mes_cents bigint not null default 0 check (custo_fixo_mes_cents between 0 and 100000000000),
  janela_dias integer not null default 30 check (janela_dias between 1 and 30),
  alerta_roas_min numeric(6, 2) check (alerta_roas_min is null or alerta_roas_min between 0 and 1000),
  alerta_cpa_max_cents integer check (alerta_cpa_max_cents is null or alerta_cpa_max_cents between 0 and 100000000),
  alerta_gasto_sem_venda_cents integer check (alerta_gasto_sem_venda_cents is null or alerta_gasto_sem_venda_cents between 0 and 100000000),
  atualizado_em timestamptz not null default now(),
  atualizado_por uuid
);
insert into sports.ads_config (singleton) values (true) on conflict do nothing;
alter table sports.ads_config enable row level security;
revoke all on sports.ads_config from public;

-- 5. Gastos manuais -------------------------------------------------------------------------------
create table if not exists sports.ads_gastos_manuais (
  id bigint generated always as identity primary key,
  plataforma text not null check (plataforma in ('tiktok', 'meta', 'google', 'kwai', 'influenciador', 'outro')),
  campanha text not null check (length(campanha) between 1 and 100),  -- o utm_campaign do link
  dia date not null,
  valor_cents bigint not null check (valor_cents between 1 and 100000000000),
  descricao text check (descricao is null or length(descricao) <= 200),
  criado_por uuid,
  criado_em timestamptz not null default now()
);
create index if not exists ads_gastos_manuais_dia on sports.ads_gastos_manuais (dia);
alter table sports.ads_gastos_manuais enable row level security;
revoke all on sports.ads_gastos_manuais from public;

-- 6. Sinais para a Events API do TikTok -----------------------------------------------------------
create table if not exists sports.order_tiktok_signals (
  order_id uuid primary key references sports.orders on delete cascade,
  ttclid text check (ttclid is null or ttclid ~ '^[A-Za-z0-9._-]{1,255}$'),
  ttp text check (ttp is null or length(ttp) <= 200),
  client_ip text check (client_ip is null or length(client_ip) <= 64),
  user_agent text check (user_agent is null or length(user_agent) <= 500),
  source_url text check (source_url is null or length(source_url) <= 500),
  purchase_sent_at timestamptz,
  created_at timestamptz not null default now()
);
alter table sports.order_tiktok_signals enable row level security;
revoke all on sports.order_tiktok_signals from public;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on sports.ads_anuncios_dia, sports.ads_config, sports.ads_gastos_manuais, sports.order_tiktok_signals from anon, authenticated;
  end if;
end $$;

-- 7. Cálculo (sem checagem de perfil: usado pelo painel e pelos alertas do servidor) ---------------
create or replace function sports.trafego_dados(inicio date, fim date, origem text default 'tiktok')
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  c sports.ads_config;
  desde timestamptz := inicio::timestamp at time zone 'America/Sao_Paulo';
  ate_ts timestamptz := (fim + 1)::timestamp at time zone 'America/Sao_Paulo';
  r jsonb;
begin
  select * into c from sports.ads_config where singleton;
  if not found then c := row(true, 0, 0, 0, null, null, 0, 30, null, null, null, now(), null)::sports.ads_config; end if;

  with
  anuncios as (
    select d.campanha_id, max(d.campanha_nome) campanha_nome, max(d.conjunto_id) conjunto_id, max(d.conjunto_nome) conjunto_nome,
           d.anuncio_id, max(d.anuncio_nome) anuncio_nome, max(d.status) status, sum(d.gasto_centavos)::bigint gasto,
           sum(d.impressoes)::bigint impressoes, sum(d.cliques)::bigint cliques, sum(d.compras)::bigint compras_plataforma
    from sports.ads_anuncios_dia d where d.plataforma = 'tiktok' and d.dia between inicio and fim
    group by d.campanha_id, d.anuncio_id),
  -- Campanhas que só têm o resumo por campanha (antes da sincronização por anúncio).
  so_campanha as (
    select d.campanha_id, max(d.campanha_nome) campanha_nome, null::text conjunto_id, null::text conjunto_nome, null::text anuncio_id,
           null::text anuncio_nome, max(d.status) status, sum(d.gasto_centavos)::bigint gasto, sum(d.impressoes)::bigint impressoes,
           sum(d.cliques)::bigint cliques, sum(d.compras)::bigint compras_plataforma
    from sports.ads_campanhas_dia d where d.plataforma = 'tiktok' and d.dia between inicio and fim
      and not exists (select 1 from anuncios a where a.campanha_id = d.campanha_id)
    group by d.campanha_id),
  linhas as (select * from anuncios union all select * from so_campanha),
  -- Anúncios conhecidos (inclui dias antes do período: o clique pode ter sido antes).
  catalogo as (
    select distinct on (d.anuncio_id) d.anuncio_id, d.anuncio_nome, d.conjunto_nome, d.campanha_id
    from sports.ads_anuncios_dia d where d.plataforma = 'tiktok' and d.dia >= inicio - 60 order by d.anuncio_id, d.dia desc),
  pedidos as (
    select o.id, o.total_cents::bigint total, a.utm_source, a.utm_campaign,
      case when o.status in ('confirmed', 'preparing', 'shipped', 'in_transit', 'delivered') then 'aprovada'
           when o.status = 'awaiting_payment' then 'pendente' when o.status = 'cancelled' then 'recusada' else 'reembolsada' end situacao,
      ad.anuncio_id, coalesce(ad.campanha_id, cp.campanha_id) campanha_id, custo.produtos, custo.incompleto,
      (o.total_cents * (case pg.metodo when 'cartao' then c.taxa_cartao_bp else c.taxa_pix_bp end) / 10000)
        + (o.total_cents * c.imposto_bp / 10000) + coalesce(c.frete_custo_cents, o.shipping_cents) despesas
    from sports.orders o
    join sports.order_attribution a on a.order_id = o.id
    left join lateral (
      select k.anuncio_id, k.campanha_id from catalogo k
      where (a.ad_id is not null and k.anuncio_id = a.ad_id)
         or (a.ad_id is null and a.utm_source = 'tiktok' and lower(k.anuncio_nome) = lower(a.utm_content)
             and (a.utm_term is null or lower(coalesce(k.conjunto_nome, '')) = lower(a.utm_term)))
      order by (k.anuncio_id = a.ad_id) desc limit 1) ad on true
    left join lateral (
      select coalesce(x.ads_campanha_id, y.campanha_id) campanha_id
      from (select 1) z
      left join sports.campanhas x on x.utm_campaign = a.utm_campaign and x.ads_campanha_id is not null
      left join lateral (select d.campanha_id from sports.ads_campanhas_dia d where d.plataforma = 'tiktok'
                         and lower(d.campanha_nome) = lower(a.utm_campaign) limit 1) y on true
      where a.utm_source = 'tiktok' limit 1) cp on true
    left join lateral (
      select coalesce(sum(i.quantity * coalesce(v.cost_cents, i.unit_price_cents * c.custo_padrao_bp / 10000)), 0)::bigint produtos,
             bool_or(v.cost_cents is null and c.custo_padrao_bp is null) incompleto
      from sports.order_items i join sports.variants v on v.id = i.variant_id where i.order_id = o.id) custo on true
    left join lateral (
      select sports.payment_method(p) metodo from sports.payments p where p.order_id = o.id
      order by (p.status in ('paid', 'refunded')) desc, p.created_at desc limit 1) pg on true
    where o.created_at >= desde and o.created_at < ate_ts
      and (origem = 'todas' or a.utm_source = origem)
      and (a.clicked_at is null or o.created_at <= a.clicked_at + make_interval(days => c.janela_dias))),
  vendas as (
    select p.*, case when p.situacao = 'aprovada' then p.total - p.produtos - p.despesas else 0 end lucro_bruto from pedidos p),
  manuais as (
    select g.plataforma, g.campanha, sum(g.valor_cents)::bigint gasto from sports.ads_gastos_manuais g
    where g.dia between inicio and fim and (origem = 'todas' or g.plataforma = origem) group by g.plataforma, g.campanha)
  select jsonb_build_object(
    'inicio', inicio, 'fim', fim, 'origem', origem,
    'linhas', coalesce((select jsonb_agg(jsonb_build_object(
        'campanha_id', l.campanha_id, 'campanha', l.campanha_nome, 'conjunto_id', l.conjunto_id, 'conjunto', l.conjunto_nome,
        'anuncio_id', l.anuncio_id, 'anuncio', l.anuncio_nome, 'status', l.status, 'gasto', l.gasto, 'impressoes', l.impressoes,
        'cliques', l.cliques, 'compras_plataforma', l.compras_plataforma,
        'aprovadas', s.aprovadas, 'receita', s.receita, 'lucro_bruto', s.lucro_bruto, 'pendentes', s.pendentes,
        'recusadas', s.recusadas, 'reembolsadas', s.reembolsadas) order by l.gasto desc)
      from linhas l
      cross join lateral (
        select count(*) filter (where v.situacao = 'aprovada') aprovadas,
               coalesce(sum(v.total) filter (where v.situacao = 'aprovada'), 0) receita,
               coalesce(sum(v.lucro_bruto), 0) lucro_bruto,
               count(*) filter (where v.situacao = 'pendente') pendentes,
               count(*) filter (where v.situacao = 'recusada') recusadas,
               count(*) filter (where v.situacao = 'reembolsada') reembolsadas
        from vendas v where (l.anuncio_id is not null and v.anuncio_id = l.anuncio_id)
                         or (l.anuncio_id is null and v.anuncio_id is null and v.campanha_id = l.campanha_id)) s
      where origem in ('tiktok', 'todas')), '[]'),
    'manuais', coalesce((select jsonb_agg(jsonb_build_object('plataforma', m.plataforma, 'campanha', m.campanha, 'gasto', m.gasto,
        'aprovadas', s.aprovadas, 'receita', s.receita, 'lucro_bruto', s.lucro_bruto) order by m.gasto desc)
      from manuais m cross join lateral (
        select count(*) filter (where v.situacao = 'aprovada') aprovadas, coalesce(sum(v.total) filter (where v.situacao = 'aprovada'), 0) receita,
               coalesce(sum(v.lucro_bruto), 0) lucro_bruto
        from vendas v where v.utm_source = m.plataforma and v.utm_campaign = m.campanha) s), '[]'),
    'nao_identificados', coalesce((select jsonb_agg(jsonb_build_object('origem', x.utm_source, 'campanha', x.utm_campaign, 'aprovadas', x.aprovadas,
        'receita', x.receita, 'lucro_bruto', x.lucro_bruto) order by x.receita desc)
      from (select v.utm_source, v.utm_campaign, count(*) filter (where v.situacao = 'aprovada') aprovadas,
                   coalesce(sum(v.total) filter (where v.situacao = 'aprovada'), 0) receita, coalesce(sum(v.lucro_bruto), 0) lucro_bruto
            from vendas v where v.anuncio_id is null and v.campanha_id is null
              and not exists (select 1 from manuais m where m.plataforma = v.utm_source and m.campanha = v.utm_campaign)
            group by v.utm_source, v.utm_campaign) x), '[]'),
    'situacoes', (select jsonb_build_object(
        'aprovadas', count(*) filter (where situacao = 'aprovada'), 'aprovadas_valor', coalesce(sum(total) filter (where situacao = 'aprovada'), 0),
        'pendentes', count(*) filter (where situacao = 'pendente'), 'pendentes_valor', coalesce(sum(total) filter (where situacao = 'pendente'), 0),
        'recusadas', count(*) filter (where situacao = 'recusada'), 'recusadas_valor', coalesce(sum(total) filter (where situacao = 'recusada'), 0),
        'reembolsadas', count(*) filter (where situacao = 'reembolsada'), 'reembolsadas_valor', coalesce(sum(total) filter (where situacao = 'reembolsada'), 0),
        'lucro_bruto', coalesce(sum(lucro_bruto), 0),
        'custo_incompleto', count(*) filter (where situacao = 'aprovada' and incompleto)) from vendas),
    'gasto_anuncios', (select coalesce(sum(gasto), 0) from linhas where origem in ('tiktok', 'todas')),
    'gasto_manual', (select coalesce(sum(gasto), 0) from manuais),
    'custo_fixo', (c.custo_fixo_mes_cents * (fim - inicio + 1) / 30),
    'janela_dias', c.janela_dias
  ) into r;
  return r;
end $$;
revoke all on function sports.trafego_dados(date, date, text) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function sports.trafego_dados(date, date, text) from anon, authenticated;
  end if;
end $$;

-- 8. Painel ---------------------------------------------------------------------------------------
create or replace function public.sc_trafego(acao text, dados jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  perfil text;
  hoje date := (now() at time zone 'America/Sao_Paulo')::date;
  inicio date;
  fim date;
  origem text;
  editor boolean;
  r jsonb;
begin
  select role::text into perfil from sports.admins where active and subject_id = auth.uid();
  if perfil is null or perfil not in ('superadmin', 'store_admin', 'gerente', 'marketing') then raise insufficient_privilege; end if;
  editor := perfil in ('superadmin', 'store_admin', 'gerente');

  if acao = 'painel' then
    inicio := coalesce(nullif(dados->>'inicio', '')::date, hoje - 6);
    fim := least(coalesce(nullif(dados->>'fim', '')::date, hoje), hoje);
    if fim < inicio or fim - inicio > 92 then raise exception 'Período inválido (até 93 dias).'; end if;
    origem := coalesce(nullif(dados->>'origem', ''), 'tiktok');
    if origem !~ '^[a-z0-9_-]{1,40}$' then raise exception 'Origem inválida.'; end if;
    return sports.trafego_dados(inicio, fim, origem) || jsonb_build_object(
      'sincronizacao', (select to_jsonb(s) - 'plataforma' from sports.ads_sincronizacao s where s.plataforma = 'tiktok'),
      'editor', editor,
      'origens', (select coalesce(jsonb_agg(distinct a.utm_source), '[]') from sports.order_attribution a where a.created_at >= now() - interval '120 days'));

  elsif acao = 'config' then
    return (select to_jsonb(c) - 'singleton' from sports.ads_config c where singleton);

  elsif acao = 'salvar_config' then
    if not editor then raise insufficient_privilege; end if;
    update sports.ads_config set
      taxa_pix_bp = coalesce((dados->>'taxa_pix_bp')::integer, 0),
      taxa_cartao_bp = coalesce((dados->>'taxa_cartao_bp')::integer, 0),
      imposto_bp = coalesce((dados->>'imposto_bp')::integer, 0),
      frete_custo_cents = nullif(dados->>'frete_custo_cents', '')::integer,
      custo_padrao_bp = nullif(dados->>'custo_padrao_bp', '')::integer,
      custo_fixo_mes_cents = coalesce((dados->>'custo_fixo_mes_cents')::bigint, 0),
      janela_dias = coalesce((dados->>'janela_dias')::integer, 30),
      alerta_roas_min = nullif(dados->>'alerta_roas_min', '')::numeric,
      alerta_cpa_max_cents = nullif(dados->>'alerta_cpa_max_cents', '')::integer,
      alerta_gasto_sem_venda_cents = nullif(dados->>'alerta_gasto_sem_venda_cents', '')::integer,
      atualizado_em = now(), atualizado_por = auth.uid()
    where singleton returning to_jsonb(ads_config) - 'singleton' into r;
    insert into sports.admin_audit (actor_id, action, depois) values (auth.uid(), 'trafego.config', r - 'atualizado_em' - 'atualizado_por');
    return r;

  elsif acao = 'gastos' then
    inicio := coalesce(nullif(dados->>'inicio', '')::date, hoje - 30);
    fim := coalesce(nullif(dados->>'fim', '')::date, hoje);
    return coalesce((select jsonb_agg(to_jsonb(g) - 'criado_por' order by g.dia desc, g.id desc)
      from sports.ads_gastos_manuais g where g.dia between inicio and fim), '[]');

  elsif acao = 'salvar_gasto' then
    if not editor then raise insufficient_privilege; end if;
    if nullif(dados->>'dia', '')::date > hoje then raise exception 'A data não pode ser no futuro.'; end if;
    insert into sports.ads_gastos_manuais (plataforma, campanha, dia, valor_cents, descricao, criado_por)
    values (dados->>'plataforma', lower(trim(dados->>'campanha')), (dados->>'dia')::date, (dados->>'valor_cents')::bigint,
            nullif(trim(dados->>'descricao'), ''), auth.uid())
    returning to_jsonb(ads_gastos_manuais) - 'criado_por' into r;
    insert into sports.admin_audit (actor_id, action, entity_id, depois) values (auth.uid(), 'trafego.gasto', r->>'id', r);
    return r;

  elsif acao = 'apagar_gasto' then
    if not editor then raise insufficient_privilege; end if;
    delete from sports.ads_gastos_manuais where id = (dados->>'id')::bigint returning to_jsonb(ads_gastos_manuais) - 'criado_por' into r;
    if r is null then raise exception 'Gasto não encontrado.'; end if;
    insert into sports.admin_audit (actor_id, action, entity_id, antes) values (auth.uid(), 'trafego.gasto_apagado', r->>'id', r);
    return r;

  elsif acao = 'custos' then
    return coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'nome', p.name, 'preco_min', x.preco_min, 'preco_max', x.preco_max,
        'custo_min', x.custo_min, 'custo_max', x.custo_max, 'sem_custo', x.sem_custo, 'variacoes', x.n) order by x.sem_custo desc, p.name)
      from sports.products p
      join lateral (select min(coalesce(v.sale_price_cents, v.price_cents)) preco_min, max(coalesce(v.sale_price_cents, v.price_cents)) preco_max,
                           min(v.cost_cents) custo_min, max(v.cost_cents) custo_max, count(*) filter (where v.cost_cents is null) sem_custo, count(*) n
                    from sports.variants v where v.product_id = p.id and v.active) x on x.n > 0), '[]');

  elsif acao = 'salvar_custo' then
    if not editor then raise insufficient_privilege; end if;
    update sports.variants set cost_cents = nullif(dados->>'custo_cents', '')::integer
    where product_id = (dados->>'produto')::uuid;
    if not found then raise exception 'Produto não encontrado.'; end if;
    return jsonb_build_object('ok', true);
  end if;
  raise exception 'Ação inválida.';
end $$;
revoke all on function public.sc_trafego(text, jsonb) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public.sc_trafego(text, jsonb) from anon;
    grant execute on function public.sc_trafego(text, jsonb) to authenticated;
  end if;
end $$;
