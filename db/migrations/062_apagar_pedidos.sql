-- Apagar pedidos de teste (Vendas → Pedidos → Apagar pedidos).
-- Rodar uma vez no SQL Editor do Supabase (pode repetir). Depende da 053, 057 e 060. Aditiva: rodar não apaga nada.
--
-- public.sc_pedidos_apagar(acao, dados), só superadministrador e administrador da loja:
--   listar  {}                          últimos 200 pedidos, com o motivo quando não pode ser apagado
--   apagar  {numeros: [..], motivo}     apaga até 50 de uma vez, tudo ou nada
-- Nunca apaga: pago ou estornado em gateway, com divergência de pagamento, Pix/cartão que ainda pode ser pago,
-- enviado (ou em envio) e venda usada no Financeiro dos sócios. A regra vale aqui, não só na tela.
-- Estoque reservado é liberado e o baixado por venda manual volta. Fica um resumo SEM dados pessoais em
-- sports.pedidos_apagados (número, valor, itens, cobranças, quem, quando, motivo) e o registro na Auditoria.
-- Reversão: db/reverter/062_apagar_pedidos_down.sql
begin;

create table if not exists sports.pedidos_apagados (
  order_id uuid primary key,
  numero bigint not null,
  resumo jsonb not null,
  motivo text not null check (length(motivo) between 3 and 200),
  apagado_por uuid,
  apagado_em timestamptz not null default now()
);
alter table sports.pedidos_apagados enable row level security;
revoke all on sports.pedidos_apagados from public, anon, authenticated;

/** Por que o pedido não pode ser apagado; null = pode. */
create or replace function sports.bloqueio_apagar_pedido(o sports.orders) returns text
language sql stable security definer set search_path = '' as $$
  select case
    when o.status not in ('awaiting_payment', 'cancelled', 'confirmed', 'preparing') then 'Já foi enviado, entregue ou reembolsado.'
    when exists (select 1 from sports.payments p where p.order_id = o.id and p.provider <> 'manual' and (p.status in ('paid', 'refunded') or p.paid_at is not null))
      then 'Pagamento confirmado pelo gateway: o dinheiro entrou de verdade.'
    when exists (select 1 from sports.payments p where p.order_id = o.id and p.status = 'refunded') then 'Pagamento estornado.'
    when exists (select 1 from sports.payment_events e join sports.payments p on p.id = e.payment_id where p.order_id = o.id and e.event_type like 'review:%')
      or exists (select 1 from sports.payment_checks k where k.order_id = o.id and k.situacao in ('revisao', 'confirmado'))
      then 'O gateway informou um pagamento para conferir.'
    when exists (select 1 from sports.payments p where p.order_id = o.id and p.status = 'pending' and p.expires_at > now())
      then 'A cobrança ainda pode ser paga. Apague depois que ela vencer.'
    when exists (select 1 from sports.shipments s where s.order_id = o.id and (s.shipped_at is not null or s.tracking_code is not null or s.aceito_em is not null))
      or exists (select 1 from sports.shipping_dispatches d where d.order_id = o.id and d.state in ('sending', 'accepted', 'needs_review'))
      then 'Já tem envio registrado.'
    when exists (select 1 from sports.socios_fechamento_itens i where i.tipo = 'venda' and i.ref = o.id and i.ativo)
      or exists (select 1 from sports.socios_lancamentos l where l.order_id = o.id)
      or exists (select 1 from sports.socios_pix x where x.order_id = o.id)
      then 'Está ligado ao Financeiro (Sócios e repasses).'
  end;
$$;
revoke all on function sports.bloqueio_apagar_pedido(sports.orders) from public, anon, authenticated;

create or replace function public.sc_pedidos_apagar(acao text, dados jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  perfil text;
  v_motivo text := btrim(coalesce(dados->>'motivo', ''));
  numeros bigint[];
  o sports.orders%rowtype;
  l record;
  bloqueio text;
  n integer := 0;
begin
  select role::text into perfil from sports.admins where active and subject_id = auth.uid();
  if perfil is null or perfil not in ('superadmin', 'store_admin') then raise insufficient_privilege; end if;

  if acao = 'listar' then
    return coalesce((select jsonb_agg(jsonb_build_object('numero', x.order_number::text, 'criado', x.created_at, 'status', x.status,
        'centavos', x.total_cents, 'cliente', (select d.buyer_name from sports.order_private_details d where d.order_id = x.id),
        'pago_manual', exists (select 1 from sports.payments p where p.order_id = x.id and p.provider = 'manual' and p.status = 'paid'),
        'bloqueio', sports.bloqueio_apagar_pedido(x)) order by x.order_number desc)
      from (select * from sports.orders order by order_number desc limit 200) x), '[]');
  end if;
  if acao <> 'apagar' then raise exception 'Ação inválida.'; end if;

  if length(v_motivo) not between 3 and 200 then raise exception 'Escreva o motivo (de 3 a 200 letras).'; end if;
  if jsonb_typeof(dados->'numeros') is distinct from 'array' or jsonb_array_length(dados->'numeros') not between 1 and 50
     or exists (select 1 from jsonb_array_elements_text(dados->'numeros') x where x !~ '^[0-9]{1,15}$') then
    raise exception 'Escolha de 1 a 50 pedidos.';
  end if;
  select array_agg(distinct x::bigint order by x::bigint) into numeros from jsonb_array_elements_text(dados->'numeros') x;

  for o in select * from sports.orders where order_number = any(numeros) order by id for update loop
    -- Mesma trava do webhook (cobrança + pedido): um pagamento que chega agora é visto antes de decidir.
    perform 1 from sports.payments where order_id = o.id for update;
    bloqueio := sports.bloqueio_apagar_pedido(o);
    if bloqueio is not null then raise exception 'Pedido #%: % Nada foi apagado.', o.order_number, bloqueio; end if;

    insert into sports.pedidos_apagados (order_id, numero, motivo, apagado_por, resumo) values (o.id, o.order_number, v_motivo, auth.uid(),
      jsonb_build_object('status', o.status, 'criado', o.created_at, 'subtotal', o.subtotal_cents, 'desconto', o.discount_cents, 'frete', o.shipping_cents, 'total', o.total_cents,
        'itens', (select coalesce(jsonb_agg(jsonb_build_object('sku', i.sku_snapshot, 'nome', i.product_snapshot, 'quantidade', i.quantity, 'unitario', i.unit_price_cents)), '[]') from sports.order_items i where i.order_id = o.id),
        'cobrancas', (select coalesce(jsonb_agg(jsonb_build_object('provedor', p.provider, 'id', p.provider_charge_id, 'situacao', p.status, 'valor', p.amount_cents, 'criada', p.created_at)), '[]') from sports.payments p where p.order_id = o.id)));

    -- Estoque: libera a reserva ativa e devolve o que a venda baixou.
    for l in select variant_id, quantity from sports.stock_reservations where order_id = o.id and state = 'active' order by variant_id loop
      update sports.inventory set reserved = reserved - l.quantity where variant_id = l.variant_id and reserved >= l.quantity;
      if not found then raise exception 'Pedido #%: reserva de estoque inconsistente. Nada foi apagado.', o.order_number; end if;
    end loop;
    for l in select variant_id, sum(quantity_delta) saldo from sports.stock_movements where order_id = o.id group by variant_id having sum(quantity_delta) <> 0 order by variant_id loop
      update sports.inventory set on_hand = on_hand - l.saldo where variant_id = l.variant_id;
    end loop;

    delete from sports.stock_movements where order_id = o.id;
    delete from sports.stock_reservations where order_id = o.id;
    delete from sports.payment_events where payment_id in (select id from sports.payments where order_id = o.id);
    delete from sports.payments where order_id = o.id;
    delete from sports.tracking_events where order_id = o.id;
    delete from sports.shipments where order_id = o.id;
    delete from sports.shipping_dispatches where order_id = o.id;
    delete from sports.notification_outbox where order_id = o.id;
    delete from sports.order_history where order_id = o.id;
    delete from sports.order_assembly_requests where order_id = o.id;
    delete from sports.checkout_drafts where order_id = o.id; -- senão o teste voltaria como carrinho abandonado
    update sports.chamados set pedido_id = null where pedido_id = o.id;
    delete from sports.order_items where order_id = o.id;
    delete from sports.orders where id = o.id; -- o resto sai junto (on delete cascade / set null)
    insert into sports.admin_audit (actor_id, action, entity_id) values (auth.uid(), 'pedido.apagar', o.order_number::text);
    n := n + 1;
  end loop;
  if n <> cardinality(numeros) then raise exception 'Algum pedido não foi encontrado. Atualize a lista; nada foi apagado.'; end if;
  return jsonb_build_object('apagados', n);
end $$;
revoke all on function public.sc_pedidos_apagar(text, jsonb) from public, anon;
grant execute on function public.sc_pedidos_apagar(text, jsonb) to authenticated;
commit;
