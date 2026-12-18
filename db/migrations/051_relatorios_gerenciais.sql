-- Fase 4: relatórios gerenciais somados no banco (não trava com muitos pedidos).
-- Rodar no SQL Editor do Supabase depois da 050. Só cria funções: nenhuma tabela ou dado é alterado.
-- Reversão: db/reverter/051_relatorios_gerenciais_down.sql.
--
-- public.sc_relatorios(acao, dados):
--   geral        faturamento (pedidos pagos + Pix avulso), lucro, anúncios, ROAS, vendas por hora, tamanhos,
--                origem do tráfego, formas de pagamento e funil do período.
--   estoque      ruptura por numeração dos produtos publicados, com o que vendeu nos últimos 30 dias.
--   clientes     quem mais comprou no período, novos e recorrentes.
--   cupons       uso, desconto concedido e receita por cupom.
--   abandonados  pedidos criados e não pagos (Pix vencido ou cancelado), com contato para recuperar a venda.
-- Perfis: superadmin, store_admin, gerente e financeiro; dados pessoais (clientes e abandonados) só para
-- superadmin, store_admin, gerente e atendimento, os mesmos que já veem clientes (migração 035).
begin;

create or replace function sports.relatorio_gasto_anuncios(inicio date, fim date) returns bigint
language sql stable security definer set search_path = '' as $$
  -- Por anúncio quando a campanha já tem o detalhe; senão, o resumo por campanha (mesma regra do Tráfego pago).
  select coalesce((select sum(d.gasto_centavos) from sports.ads_anuncios_dia d where d.dia between inicio and fim), 0)
       + coalesce((select sum(c.gasto_centavos) from sports.ads_campanhas_dia c where c.dia between inicio and fim
                   and not exists (select 1 from sports.ads_anuncios_dia d where d.plataforma = c.plataforma
                                   and d.campanha_id = c.campanha_id and d.dia between inicio and fim)), 0)
       + coalesce((select sum(g.valor_cents) from sports.ads_gastos_manuais g where g.dia between inicio and fim), 0)
$$;
revoke all on function sports.relatorio_gasto_anuncios(date, date) from public, anon, authenticated;

create or replace function public.sc_relatorios(acao text, dados jsonb default '{}')
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  perfil text;
  inicio date := coalesce(nullif(dados->>'inicio', '')::date, (now() at time zone 'America/Sao_Paulo')::date - 29);
  fim date := coalesce(nullif(dados->>'fim', '')::date, (now() at time zone 'America/Sao_Paulo')::date);
  desde timestamptz;
  ate_ts timestamptz;
  c sports.ads_config;
  r jsonb;
begin
  select role::text into perfil from sports.admins where active and subject_id = auth.uid();
  if perfil is null or perfil not in ('superadmin', 'store_admin', 'gerente', 'financeiro', 'atendimento') then raise insufficient_privilege; end if;
  if acao in ('clientes', 'abandonados') and perfil not in ('superadmin', 'store_admin', 'gerente', 'atendimento') then raise insufficient_privilege; end if;
  if acao in ('geral', 'estoque', 'cupons') and perfil = 'atendimento' then raise insufficient_privilege; end if;
  if fim < inicio or fim - inicio > 366 then raise exception 'Período inválido (até 1 ano).'; end if;
  desde := inicio::timestamp at time zone 'America/Sao_Paulo';
  ate_ts := (fim + 1)::timestamp at time zone 'America/Sao_Paulo';
  select * into c from sports.ads_config where singleton;
  if not found then c := row(true, 0, 0, 0, null, null, 0, 30, null, null, null, now(), null)::sports.ads_config; end if;

  if acao = 'geral' then
    with pagos as (
      -- Cada pagamento pago no período (data do pagamento, como o Dashboard) com o custo do pedido.
      select o.id, p.amount_cents::bigint valor, p.paid_at, o.shipping_cents, sports.payment_method(p) metodo, custo.produtos, custo.incompleto
      from sports.payments p join sports.orders o on o.id = p.order_id
      left join lateral (
        select coalesce(sum(i.quantity * coalesce(v.cost_cents, i.unit_price_cents * c.custo_padrao_bp / 10000)), 0)::bigint produtos,
               bool_or(v.cost_cents is null and c.custo_padrao_bp is null) incompleto
        from sports.order_items i join sports.variants v on v.id = i.variant_id where i.order_id = o.id) custo on true
      where p.status = 'paid' and p.paid_at >= desde and p.paid_at < ate_ts),
    contas as (
      select p.*, (p.valor * (case p.metodo when 'cartao' then c.taxa_cartao_bp else c.taxa_pix_bp end) / 10000) taxa,
             (p.valor * c.imposto_bp / 10000) imposto, coalesce(c.frete_custo_cents, p.shipping_cents)::bigint frete from pagos p),
    avulso as (
      select coalesce(sum(a.amount_cents), 0)::bigint valor, count(*) quantidade from sports.pix_avulso a
      where a.status = 'paid' and a.paid_at >= desde and a.paid_at < ate_ts),
    itens as (select i.* from sports.order_items i where i.order_id in (select id from pagos))
    select jsonb_build_object(
      'inicio', inicio, 'fim', fim,
      'pedidos_valor', (select coalesce(sum(valor), 0) from contas),
      'pedidos_pagos', (select count(distinct id) from contas),
      'pix_avulso', (select valor from avulso), 'pix_avulso_qtd', (select quantidade from avulso),
      'custo_produtos', (select coalesce(sum(produtos), 0) from contas),
      'taxas', (select coalesce(sum(taxa), 0) from contas) + (select valor * c.taxa_pix_bp / 10000 from avulso),
      'impostos', (select coalesce(sum(imposto), 0) from contas),
      'frete', (select coalesce(sum(frete), 0) from contas),
      'custo_incompleto', (select count(*) from contas where incompleto),
      'anuncios', sports.relatorio_gasto_anuncios(inicio, fim),
      'custo_fixo', (c.custo_fixo_mes_cents::bigint * (fim - inicio + 1) / 30),
      'anterior', (select coalesce(sum(p.amount_cents), 0) from sports.payments p where p.status = 'paid'
                   and p.paid_at >= ((inicio - (fim - inicio + 1))::timestamp at time zone 'America/Sao_Paulo') and p.paid_at < desde)
                + (select coalesce(sum(a.amount_cents), 0) from sports.pix_avulso a where a.status = 'paid'
                   and a.paid_at >= ((inicio - (fim - inicio + 1))::timestamp at time zone 'America/Sao_Paulo') and a.paid_at < desde),
      'por_hora', (select jsonb_agg(jsonb_build_object('hora', h, 'pedidos', coalesce(x.n, 0), 'valor', coalesce(x.v, 0)) order by h)
                   from generate_series(0, 23) h left join (
                     select extract(hour from paid_at at time zone 'America/Sao_Paulo')::int hora, count(*) n, sum(valor) v from contas group by 1) x on x.hora = h),
      'tamanhos', coalesce((select jsonb_agg(jsonb_build_object('tamanho', t.tamanho, 'unidades', t.unidades, 'valor', t.valor) order by t.unidades desc, t.tamanho)
                   from (select size_snapshot tamanho, sum(quantity) unidades, sum(quantity::bigint * unit_price_cents) valor from itens group by 1) t), '[]'),
      'origens', coalesce((select jsonb_agg(jsonb_build_object('origem', t.origem, 'pedidos', t.pedidos, 'valor', t.valor) order by t.valor desc)
                   from (select coalesce(nullif(a.utm_source, ''), 'direto ou orgânico') origem, count(distinct x.id) pedidos, sum(x.valor) valor
                         from contas x left join sports.order_attribution a on a.order_id = x.id group by 1) t), '[]'),
      'formas', coalesce((select jsonb_agg(jsonb_build_object('forma', t.metodo, 'pedidos', t.n, 'valor', t.v) order by t.v desc)
                   from (select metodo, count(*) n, sum(valor) v from contas group by 1) t), '[]'),
      'funil', (select jsonb_build_object(
                   'visitantes', coalesce(sum(v) filter (where e = 'page_view'), 0), 'produto', coalesce(sum(v) filter (where e = 'view_item'), 0),
                   'carrinho', coalesce(sum(v) filter (where e = 'add_to_cart'), 0), 'checkout', coalesce(sum(v) filter (where e = 'begin_checkout'), 0))
                 from (select day, event e, count(distinct visitor) v from sports.funnel_events where day between inicio and fim group by 1, 2) f),
      'pedidos_criados', (select count(*) from sports.orders o where o.created_at >= desde and o.created_at < ate_ts)
    ) into r;
    return r;

  elsif acao = 'estoque' then
    with base as (
      select p.id, p.name, p.slug, v.size_label, v.unlimited_stock, coalesce(i.on_hand - i.reserved, 0) disponivel, coalesce(i.low_threshold, 0) minimo,
             (select coalesce(sum(oi.quantity), 0) from sports.order_items oi join sports.orders o on o.id = oi.order_id
              where oi.variant_id = v.id and o.status in ('confirmed', 'preparing', 'shipped', 'in_transit', 'delivered')
                and o.created_at >= now() - interval '30 days') vendidos_30d
      from sports.products p join sports.variants v on v.product_id = p.id and v.active
      left join sports.inventory i on i.variant_id = v.id
      where p.published_at is not null),
    porproduto as (
      select id, max(name) nome, max(slug) slug, count(*) numeracoes,
        count(*) filter (where not unlimited_stock and disponivel <= 0) esgotadas,
        count(*) filter (where not unlimited_stock and disponivel > 0 and disponivel <= greatest(minimo, 2)) baixas,
        coalesce(jsonb_agg(jsonb_build_object('tamanho', size_label, 'disponivel', case when unlimited_stock then null else disponivel end, 'vendidos_30d', vendidos_30d)
                 order by size_label) filter (where not unlimited_stock and disponivel <= greatest(minimo, 2)), '[]') alerta,
        sum(vendidos_30d) vendidos_30d, bool_and(unlimited_stock) sob_encomenda
      from base group by id)
    select jsonb_build_object(
      'produtos', coalesce((select jsonb_agg(to_jsonb(x) order by x.esgotadas desc, x.vendidos_30d desc, x.nome)
                            from (select * from porproduto where esgotadas > 0 or baixas > 0 limit 500) x), '[]'),
      'total_produtos', (select count(*) from porproduto),
      'com_ruptura', (select count(*) from porproduto where esgotadas > 0),
      'numeracoes_esgotadas', (select coalesce(sum(esgotadas), 0) from porproduto),
      'numeracoes_baixas', (select coalesce(sum(baixas), 0) from porproduto),
      'esgotadas_por_tamanho', coalesce((select jsonb_agg(jsonb_build_object('tamanho', t.size_label, 'esgotadas', t.n) order by t.n desc, t.size_label)
                            from (select size_label, count(*) n from base where not unlimited_stock and disponivel <= 0 group by 1) t), '[]')
    ) into r;
    return r;

  elsif acao = 'clientes' then
    with compras as (
      select o.customer_id, o.total_cents, o.created_at from sports.orders o
      where o.customer_id is not null and o.status in ('confirmed', 'preparing', 'shipped', 'in_transit', 'delivered')),
    periodo as (
      select customer_id, count(*) pedidos, sum(total_cents)::bigint valor, max(created_at) ultimo from compras
      where created_at >= desde and created_at < ate_ts group by 1),
    marcado as (
      select p.*, not exists (select 1 from compras x where x.customer_id = p.customer_id and x.created_at < desde) novo,
             (select count(*) from compras x where x.customer_id = p.customer_id) pedidos_total from periodo p)
    select jsonb_build_object(
      'compradores', (select count(*) from marcado),
      'novos', (select count(*) from marcado where novo),
      'recorrentes', (select count(*) from marcado where not novo),
      'valor_novos', (select coalesce(sum(valor), 0) from marcado where novo),
      'valor_recorrentes', (select coalesce(sum(valor), 0) from marcado where not novo),
      'cadastros', (select count(*) from sports.customers k where k.created_at >= desde and k.created_at < ate_ts),
      'lista', coalesce((select jsonb_agg(jsonb_build_object('id', k.id, 'nome', k.full_name, 'email', k.email, 'telefone', k.phone,
                 'pedidos', m.pedidos, 'valor', m.valor, 'ultimo', m.ultimo, 'novo', m.novo, 'pedidos_total', m.pedidos_total) order by m.valor desc, m.ultimo desc)
                 from (select * from marcado order by valor desc, ultimo desc limit 100) m join sports.customers k on k.id = m.customer_id), '[]')
    ) into r;
    return r;

  elsif acao = 'cupons' then
    select jsonb_build_object('lista', coalesce(jsonb_agg(to_jsonb(t) order by t.receita desc, t.usos desc), '[]')) into r from (
      select k.code codigo, k.kind tipo, k.value valor, k.active ativo, count(o.id) usos,
             count(o.id) filter (where o.status in ('confirmed', 'preparing', 'shipped', 'in_transit', 'delivered')) pagos,
             coalesce(sum(cr.discount_cents) filter (where o.status in ('confirmed', 'preparing', 'shipped', 'in_transit', 'delivered')), 0) desconto,
             coalesce(sum(o.total_cents) filter (where o.status in ('confirmed', 'preparing', 'shipped', 'in_transit', 'delivered')), 0) receita
      from sports.coupons k
      join sports.coupon_redemptions cr on cr.coupon_id = k.id
      join sports.orders o on o.id = cr.order_id and o.created_at >= desde and o.created_at < ate_ts
      group by k.id) t;
    return r;

  elsif acao = 'abandonados' then
    -- Pedido criado e não pago: o cliente chegou a informar contato e endereço para comprar.
    -- "Recuperado" = o mesmo cliente pagou outro pedido até 7 dias depois.
    with abertos as (
      select o.id, o.order_number, o.status, o.total_cents, o.created_at, o.customer_id, d.buyer_name, d.buyer_phone, d.buyer_email
      from sports.orders o left join sports.order_private_details d on d.order_id = o.id
      where o.created_at >= desde and o.created_at < ate_ts
        and (o.status = 'cancelled' or (o.status = 'awaiting_payment' and o.created_at < now() - interval '30 minutes'))
        and not exists (select 1 from sports.payments p where p.order_id = o.id and p.status in ('paid', 'refunded'))),
    marcados as (
      select a.*, exists (select 1 from sports.orders o2 where o2.customer_id = a.customer_id and o2.id <> a.id
                            and o2.created_at > a.created_at and o2.created_at < a.created_at + interval '7 days'
                            and o2.status in ('confirmed', 'preparing', 'shipped', 'in_transit', 'delivered')) recuperado,
        (select string_agg(i.product_snapshot || ' (' || i.size_snapshot || ')', ', ' order by i.product_snapshot)
         from sports.order_items i where i.order_id = a.id) itens
      from abertos a)
    select jsonb_build_object(
      'quantidade', (select count(*) from marcados), 'valor', (select coalesce(sum(total_cents), 0) from marcados),
      'recuperados', (select count(*) from marcados where recuperado),
      'valor_recuperado', (select coalesce(sum(total_cents), 0) from marcados where recuperado),
      'lista', coalesce((select jsonb_agg(jsonb_build_object('numero', m.order_number, 'status', m.status, 'total', m.total_cents, 'criado', m.created_at,
                 'nome', m.buyer_name, 'telefone', m.buyer_phone, 'email', m.buyer_email, 'itens', m.itens, 'recuperado', m.recuperado) order by m.created_at desc)
                 from (select * from marcados order by created_at desc limit 300) m), '[]')
    ) into r;
    return r;
  end if;
  raise exception 'Ação desconhecida.';
end $$;
revoke all on function public.sc_relatorios(text, jsonb) from public, anon;
grant execute on function public.sc_relatorios(text, jsonb) to authenticated;
notify pgrst, 'reload schema';
commit;
