-- Fase 6: pedidos e pagamentos. Rodar no SQL Editor do Supabase depois da 052.
-- Reversão: db/reverter/053_filas_pedidos_down.sql (apaga o histórico de consultas e a data de aceite).
--
-- 1. Filas de trabalho em Pedidos: Pix em aberto · Pix expirado · Divergência · Pago a preparar · Aceito (falta postar) · Falha de envio.
-- 2. Histórico de consultas ao gateway (sports.payment_checks): último retorno, quando e por quem; nunca gera cobrança nova.
-- 3. Aceito pela RastroCode ≠ Postado: sports.shipments.aceito_em guarda o aceite; shipped_at (postado) só quando a equipe
--    marca a postagem ou registra o envio. Pedidos antigos não mudam.
-- 4. Vendas → Pagamentos: transações da loja (Pix e cartão) e Pix avulsos, com taxa ESTIMADA pelas taxas configuradas
--    (Tráfego pago → Custos) e o pedido ligado. A taxa real do Mercado Pago entra com os relatórios do gateway (fase própria).
begin;

create table if not exists sports.payment_checks (
  id bigint generated always as identity primary key,
  order_id uuid not null references sports.orders on delete cascade,
  payment_id uuid references sports.payments on delete set null,
  checked_at timestamptz not null default now(),
  origem text not null check (origem in ('painel', 'automatico')),
  actor_id uuid,
  provider text check (provider is null or length(provider) <= 30),
  gateway_status text check (gateway_status is null or length(gateway_status) <= 60),
  situacao text not null check (length(situacao) <= 30)
);
create index if not exists payment_checks_pedido on sports.payment_checks (order_id, checked_at desc);
alter table sports.payment_checks enable row level security;
revoke all on sports.payment_checks from public, anon, authenticated;

alter table sports.shipments add column if not exists aceito_em timestamptz;

/** Fila de trabalho de um pedido (uma só, na ordem de prioridade). null = nada a fazer. */
create or replace function sports.fila_do_pedido(o sports.orders) returns text
language sql stable security definer set search_path = '' as $$
  with ult as (select p.* from sports.payments p where p.order_id = o.id order by p.created_at desc limit 1),
       s as (select * from sports.shipments where order_id = o.id),
       d as (select state from sports.shipping_dispatches where order_id = o.id)
  select case
    when o.status = 'awaiting_payment' and exists (select 1 from sports.payment_events e join sports.payments p on p.id = e.payment_id
         where p.order_id = o.id and e.event_type like 'review:%') then 'divergencia'
    when o.status = 'awaiting_payment' and exists (select 1 from ult where status = 'pending' and expires_at > now()) then 'pix_aberto'
    when o.status = 'awaiting_payment' and exists (select 1 from ult where status = 'expired' or (status = 'pending' and expires_at <= now())) then 'pix_expirado'
    when o.status in ('confirmed', 'preparing') and exists (select 1 from d where state in ('rejected', 'needs_review', 'retry')) then 'falha_envio'
    when o.status in ('confirmed', 'preparing') and exists (select 1 from s where aceito_em is not null and shipped_at is null) then 'aceito'
    when o.status in ('confirmed', 'preparing') then 'a_preparar'
  end
$$;
revoke all on function sports.fila_do_pedido(sports.orders) from public, anon, authenticated;

create or replace function public.sc_pedidos_fila(acao text, dados jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  perfil text;
  r jsonb;
  o sports.orders;
  pagina integer := greatest(coalesce(nullif(dados->>'pagina', '')::integer, 0), 0);
  ini date;
  fim date;
begin
  select role::text into perfil from sports.admins where active and subject_id = auth.uid();
  if acao = 'pagamentos' then
    if perfil is null or perfil not in ('superadmin', 'store_admin', 'gerente', 'financeiro') then raise insufficient_privilege; end if;
  elsif perfil is null or perfil not in ('superadmin', 'store_admin', 'gerente', 'atendimento') then raise insufficient_privilege;
  end if;

  if acao = 'contagens' then
    select coalesce(jsonb_object_agg(f, n), '{}') into r from (
      select sports.fila_do_pedido(x) f, count(*) n from sports.orders x
      where x.status in ('awaiting_payment', 'confirmed', 'preparing') and x.created_at > now() - interval '60 days'
      group by 1) t where f is not null;
    return r;

  elsif acao = 'listar' then
    if coalesce(dados->>'fila', '') not in ('pix_aberto', 'pix_expirado', 'divergencia', 'a_preparar', 'aceito', 'falha_envio') then raise exception 'Fila inválida.'; end if;
    select coalesce(jsonb_agg(to_jsonb(t) order by t.criado desc), '[]') into r from (
      select x.order_number::text numero, x.status, x.total_cents centavos, x.created_at criado,
             coalesce(d.buyer_name, c.full_name) cliente, s.tracking_code rastreio, dados->>'fila' fila,
             (select jsonb_build_object('em', k.checked_at, 'situacao', k.situacao, 'gateway', k.gateway_status)
                from sports.payment_checks k where k.order_id = x.id order by k.checked_at desc limit 1) ultima_consulta
      from sports.orders x left join sports.order_private_details d on d.order_id = x.id
      left join sports.customers c on c.id = x.customer_id left join sports.shipments s on s.order_id = x.id
      where x.status in ('awaiting_payment', 'confirmed', 'preparing') and x.created_at > now() - interval '60 days'
        and sports.fila_do_pedido(x) = dados->>'fila'
      order by x.created_at desc limit 25 offset pagina * 25) t;
    return r;

  elsif acao = 'detalhe' then
    select * into o from sports.orders where order_number::text = dados->>'numero';
    if not found then raise exception 'Pedido não encontrado.'; end if;
    return jsonb_build_object(
      'fila', sports.fila_do_pedido(o),
      'consultas', coalesce((select jsonb_agg(jsonb_build_object('em', k.checked_at, 'origem', k.origem, 'situacao', k.situacao, 'gateway', k.gateway_status, 'provedor', k.provider) order by k.checked_at desc)
                             from (select * from sports.payment_checks where order_id = o.id order by checked_at desc limit 5) k), '[]'),
      'cobrancas', coalesce((select jsonb_agg(jsonb_build_object('provedor', p.provider, 'forma', sports.payment_method(p), 'situacao', p.status, 'valor', p.amount_cents,
                               'criada', p.created_at, 'expira', p.expires_at, 'paga', p.paid_at,
                               'divergencias', (select count(*) from sports.payment_events e where e.payment_id = p.id and e.event_type like 'review:%')) order by p.created_at desc)
                             from sports.payments p where p.order_id = o.id), '[]'),
      'envio', (select jsonb_build_object('estado', g.state, 'erro', g.last_error_code, 'tentativas', g.attempts, 'aceito_em', g.accepted_at)
                from sports.shipping_dispatches g where g.order_id = o.id),
      'remessa', (select jsonb_build_object('codigo', s.tracking_code, 'transportadora', s.carrier, 'aceito_em', s.aceito_em, 'postado_em', s.shipped_at)
                  from sports.shipments s where s.order_id = o.id));

  elsif acao = 'postar' then
    -- Aceito pela RastroCode → postado: a equipe confirma que entregou o pacote à transportadora.
    select * into o from sports.orders where order_number::text = dados->>'numero' for update;
    if not found then raise exception 'Pedido não encontrado.'; end if;
    if o.status not in ('confirmed', 'preparing') then raise exception 'Só pedidos pagos e ainda não enviados podem ser marcados como postados.'; end if;
    update sports.shipments set shipped_at = now() where order_id = o.id and shipped_at is null and tracking_code is not null;
    if not found then raise exception 'Este pedido não tem código de rastreio aguardando postagem. Use "Registrar envio".'; end if;
    update sports.orders set status = 'shipped' where id = o.id;
    insert into sports.order_history (order_id, status, actor_id) values (o.id, 'shipped', auth.uid());
    insert into sports.admin_audit (actor_id, action, entity_id) values (auth.uid(), 'envio.postado', o.order_number::text);
    return jsonb_build_object('ok', true);

  elsif acao = 'pagamentos' then
    ini := coalesce(nullif(dados->>'inicio', '')::date, current_date - 29);
    fim := coalesce(nullif(dados->>'fim', '')::date, current_date);
    if fim < ini or fim - ini > 366 then raise exception 'Período inválido (até 366 dias).'; end if;
    with t as (
      select 'loja' origem, p.provider provedor, sports.payment_method(p) forma,
             case when p.status = 'pending' and p.expires_at <= now() then 'expired' else p.status::text end situacao, p.amount_cents valor,
             case when p.status = 'paid' then p.amount_cents * (case sports.payment_method(p) when 'cartao' then c.taxa_cartao_bp else c.taxa_pix_bp end) / 10000 end taxa_estimada,
             p.created_at criada, p.paid_at paga, x.order_number::text pedido, x.status::text pedido_situacao,
             (p.status = 'paid' and x.status = 'awaiting_payment')
               or (x.status = 'awaiting_payment' and exists (select 1 from sports.payment_events e where e.payment_id = p.id and e.event_type like 'review:%')) divergente
      from sports.payments p join sports.orders x on x.id = p.order_id cross join sports.ads_config c
      where (p.created_at at time zone 'America/Sao_Paulo')::date between ini and fim
      union all
      select 'avulso', a.provider, 'pix', a.status, a.amount_cents,
             case when a.status = 'paid' then a.amount_cents * c.taxa_pix_bp / 10000 end, a.created_at, a.paid_at, null, null, false
      from sports.pix_avulso a cross join sports.ads_config c
      where (a.created_at at time zone 'America/Sao_Paulo')::date between ini and fim)
    select jsonb_build_object(
      'itens', coalesce((select jsonb_agg(to_jsonb(y) order by y.criada desc) from (select * from t order by criada desc limit 100 offset pagina * 100) y), '[]'),
      'totais', (select jsonb_build_object('quantidade', count(*), 'pagos', count(*) filter (where situacao = 'paid'),
                   'bruto', coalesce(sum(valor) filter (where situacao = 'paid'), 0), 'taxa', coalesce(sum(taxa_estimada), 0),
                   'loja', coalesce(sum(valor) filter (where situacao = 'paid' and origem = 'loja'), 0),
                   'avulso', coalesce(sum(valor) filter (where situacao = 'paid' and origem = 'avulso'), 0),
                   'divergentes', count(*) filter (where divergente)) from t),
      'inicio', ini, 'fim', fim) into r;
    return r;
  end if;
  raise exception 'Ação inválida.';
end $$;
revoke all on function public.sc_pedidos_fila(text, jsonb) from public, anon;
grant execute on function public.sc_pedidos_fila(text, jsonb) to authenticated;

notify pgrst, 'reload schema';
commit;
