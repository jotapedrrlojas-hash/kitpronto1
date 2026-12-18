-- Dashboard rápido: uma chamada só por período, sem varrer o funil de visitas.
-- Rodar no SQL Editor do Supabase depois da 057 (pode repetir sem efeito colateral). Só cria funções e índices:
-- nenhuma tabela ou dado é alterado. Reversão: db/reverter/058_dashboard_rapido_down.sql.
-- Sem esta migração o painel continua funcionando com as chamadas antigas, só que mais devagar.
--
-- Por quê: ao trocar o período, o Dashboard chamava sc_relatorios('geral') e sc_leads('resumo') duas vezes cada
-- (período atual e anterior). As duas contam visitantes distintos do funil inteiro do período, número que o
-- Dashboard não mostra, e isso era quase todo o tempo do banco nos períodos longos.
--
-- public.sc_dashboard(inicio, fim, agrupamento) devolve { atual, anterior }, cada um com:
--   resumo     pedidos criados, pagos e recebido (igual a sc_painel('resumo'))
--   relatorio  a própria sc_relatorio
--   geral      faturamento, custos, anúncios e custo fixo (mesmos valores de sc_relatorios('geral'); teste confere)
--   leads      período, hoje e novos (igual a sc_leads('resumo')); null para o perfil financeiro
--   pix        Pix avulsos pagos (igual a GET /api/painel/pix-avulso/resumo)
-- Perfis: os mesmos do Dashboard (superadmin, store_admin, gerente e financeiro).
begin;

create index if not exists payments_pagos_em on sports.payments (paid_at) where status = 'paid';
create index if not exists orders_criados_em on sports.orders (created_at);

/** Números do resultado (lucro, anúncios e ROAS) sem as partes pesadas de sc_relatorios('geral'). Mudou lá, mude aqui. */
create or replace function sports.dashboard_resultado(inicio date, fim date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  desde timestamptz := inicio::timestamp at time zone 'America/Sao_Paulo';
  ate_ts timestamptz := (fim + 1)::timestamp at time zone 'America/Sao_Paulo';
  c sports.ads_config;
begin
  select * into c from sports.ads_config where singleton;
  if not found then c := row(true, 0, 0, 0, null, null, 0, 30, null, null, null, now(), null)::sports.ads_config; end if;
  return (
    with pagos as (
      select p.amount_cents::bigint valor, o.shipping_cents, sports.payment_method(p) metodo, custo.produtos, custo.incompleto
      from sports.payments p join sports.orders o on o.id = p.order_id
      left join lateral (
        select coalesce(sum(i.quantity * coalesce(v.cost_cents, i.unit_price_cents * c.custo_padrao_bp / 10000)), 0)::bigint produtos,
               bool_or(v.cost_cents is null and c.custo_padrao_bp is null) incompleto
        from sports.order_items i join sports.variants v on v.id = i.variant_id where i.order_id = o.id) custo on true
      where p.status = 'paid' and p.paid_at >= desde and p.paid_at < ate_ts),
    avulso as (
      select coalesce(sum(a.amount_cents), 0)::bigint valor from sports.pix_avulso a
      where a.status = 'paid' and a.paid_at >= desde and a.paid_at < ate_ts)
    select jsonb_build_object(
      'pedidos_valor', coalesce(sum(valor), 0),
      'pix_avulso', (select valor from avulso),
      'custo_produtos', coalesce(sum(produtos), 0),
      'taxas', coalesce(sum(valor * (case metodo when 'cartao' then c.taxa_cartao_bp else c.taxa_pix_bp end) / 10000), 0)
             + (select valor * c.taxa_pix_bp / 10000 from avulso),
      'impostos', coalesce(sum(valor * c.imposto_bp / 10000), 0),
      'frete', coalesce(sum(coalesce(c.frete_custo_cents, shipping_cents)::bigint), 0),
      'custo_incompleto', count(*) filter (where incompleto),
      'anuncios', sports.relatorio_gasto_anuncios(inicio, fim),
      'custo_fixo', (c.custo_fixo_mes_cents::bigint * (fim - inicio + 1) / 30))
    from pagos);
end $$;
revoke all on function sports.dashboard_resultado(date, date) from public, anon, authenticated;

create or replace function sports.dashboard_periodo(inicio date, fim date, agrupamento text, com_leads boolean) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  desde timestamptz := inicio::timestamp at time zone 'America/Sao_Paulo';
  ate_ts timestamptz := (fim + 1)::timestamp at time zone 'America/Sao_Paulo';
  hoje timestamptz := (now() at time zone 'America/Sao_Paulo')::date::timestamp at time zone 'America/Sao_Paulo';
begin
  return jsonb_build_object(
    'resumo', jsonb_build_object('inicio', inicio, 'fim', fim,
        'pedidos', (select count(*) from sports.orders where created_at >= desde and created_at < ate_ts))
      || (select jsonb_build_object('pagos', count(distinct order_id), 'recebido', coalesce(sum(amount_cents), 0))
          from sports.payments where status = 'paid' and paid_at >= desde and paid_at < ate_ts),
    'relatorio', public.sc_relatorio(inicio, fim, agrupamento),
    'geral', sports.dashboard_resultado(inicio, fim),
    'leads', case when com_leads then jsonb_build_object(
        'periodo', (select count(*) from sports.leads where criado_em >= desde and criado_em < ate_ts),
        'hoje', (select count(*) from sports.leads where criado_em >= hoje and criado_em < hoje + interval '1 day'),
        'novos', (select count(*) from sports.leads where status = 'novo')) end,
    'pix', jsonb_build_object('disponivel', true)
      || (select jsonb_build_object('recebido', coalesce(sum(amount_cents), 0), 'quantidade', count(*))
          from sports.pix_avulso where status = 'paid' and paid_at >= desde and paid_at < ate_ts)
      || jsonb_build_object(
        'anterior', (select coalesce(sum(amount_cents), 0) from sports.pix_avulso where status = 'paid' and paid_at < desde
                     and paid_at >= ((inicio - (fim - inicio + 1))::timestamp at time zone 'America/Sao_Paulo')),
        'serie', coalesce((select jsonb_agg(to_jsonb(s) order by s.periodo) from (
                   select date_trunc(agrupamento, paid_at at time zone 'America/Sao_Paulo')::date periodo, sum(amount_cents) recebido, count(*) pagamentos
                   from sports.pix_avulso where status = 'paid' and paid_at >= desde and paid_at < ate_ts group by 1) s), '[]')));
end $$;
revoke all on function sports.dashboard_periodo(date, date, text, boolean) from public, anon, authenticated;

create or replace function public.sc_dashboard(inicio date, fim date, agrupamento text default 'day') returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  perfil text;
  dias integer;
  com_leads boolean;
begin
  select role::text into perfil from sports.admins where active and subject_id = auth.uid();
  if perfil is null or perfil not in ('superadmin', 'store_admin', 'gerente', 'financeiro') then raise insufficient_privilege; end if;
  if inicio is null or fim is null or fim < inicio or fim - inicio > 366 or agrupamento is null or agrupamento not in ('day', 'week', 'month') then
    raise exception 'Período ou agrupamento inválido.';
  end if;
  dias := fim - inicio + 1;
  com_leads := perfil <> 'financeiro';
  return jsonb_build_object(
    'atual', sports.dashboard_periodo(inicio, fim, agrupamento, com_leads),
    'anterior', sports.dashboard_periodo(inicio - dias, inicio - 1, agrupamento, com_leads),
    -- Últimos Pix avulsos pagos (para "Últimos pagamentos confirmados"), independentes do período.
    'pix_ultimos', coalesce((select jsonb_agg(to_jsonb(u) order by u.pago desc nulls last) from (
      select id, description descricao, payer_name nome, amount_cents centavos, paid_at pago
      from sports.pix_avulso where status = 'paid' order by paid_at desc nulls last limit 8) u), '[]'));
end $$;
revoke all on function public.sc_dashboard(date, date, text) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on function public.sc_dashboard(date, date, text) from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then grant execute on function public.sc_dashboard(date, date, text) to authenticated; end if;
end $$;
notify pgrst, 'reload schema';
commit;
