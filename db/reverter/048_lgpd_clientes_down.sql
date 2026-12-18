-- Desfaz db/migrations/048_lgpd_clientes.sql: volta a função de clientes à versão da 035 (sem máscara,
-- sem exportar e sem anonimizar). Clientes já anonimizados continuam anonimizados (essa ação não tem volta).
begin;

create or replace function public.sc_dados_clientes(acao text, dados jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  perfil text;
  busca text := lower(btrim(coalesce(dados->>'busca', '')));
  pagina integer := greatest(coalesce(nullif(dados->>'pagina', '')::integer, 0), 0);
  v_id uuid;
  r jsonb;
begin
  select role::text into perfil from sports.admins where active and subject_id = auth.uid();
  if perfil is null or perfil not in ('superadmin', 'store_admin', 'gerente', 'atendimento') then raise insufficient_privilege; end if;
  if length(busca) > 100 then raise exception 'Busca longa demais.'; end if;

  if acao = 'listar' then
    select coalesce(jsonb_agg(to_jsonb(t) order by t.ultimo_pedido desc nulls last, t.cadastro desc), '[]') into r from (
      select c.id, c.full_name nome, c.email, c.phone telefone, c.created_at cadastro,
        count(o.id) pedidos,
        count(o.id) filter (where o.status in ('confirmed', 'preparing', 'shipped', 'in_transit', 'delivered')) pagos,
        coalesce(sum(o.total_cents) filter (where o.status in ('confirmed', 'preparing', 'shipped', 'in_transit', 'delivered')), 0) total_pago,
        max(o.created_at) ultimo_pedido,
        (select d.city || ' / ' || d.state from sports.orders o2 join sports.order_private_details d on d.order_id = o2.id
          where o2.customer_id = c.id order by o2.created_at desc limit 1) cidade
      from sports.customers c left join sports.orders o on o.customer_id = c.id
      where busca = '' or strpos(lower(concat_ws(' ', c.full_name, c.email, c.phone, regexp_replace(c.phone, '\D', '', 'g'))), busca) > 0
        or exists (select 1 from sports.orders o3 join sports.order_private_details d3 on d3.order_id = o3.id
                   where o3.customer_id = c.id and strpos(lower(concat_ws(' ', o3.order_number, d3.city, d3.postal_code)), busca) > 0)
      group by c.id
      order by max(o.created_at) desc nulls last, c.created_at desc
      limit 25 offset pagina * 25
    ) t;
    return r;

  elsif acao = 'detalhe' then
    v_id := nullif(dados->>'id', '')::uuid;
    select jsonb_build_object('id', c.id, 'nome', c.full_name, 'email', c.email, 'telefone', c.phone, 'cadastro', c.created_at,
      'pedidos', (select coalesce(jsonb_agg(jsonb_build_object(
          'numero', o.order_number, 'status', o.status, 'total', o.total_cents, 'criado', o.created_at,
          'endereco', case when d.order_id is null then null else jsonb_build_object('cep', d.postal_code, 'rua', d.street, 'numero', d.street_number,
            'complemento', d.complement, 'bairro', d.neighborhood, 'cidade', d.city, 'uf', d.state) end,
          'rastreio', (select s.tracking_code from sports.shipments s where s.order_id = o.id order by s.shipped_at desc nulls last limit 1))
        order by o.created_at desc), '[]')
        from sports.orders o left join sports.order_private_details d on d.order_id = o.id where o.customer_id = c.id))
    into r from sports.customers c where c.id = v_id;
    if r is null then raise exception 'Cliente não encontrado.'; end if;
    insert into sports.admin_audit(actor_id, action, entity_id) values (auth.uid(), 'ver_cliente', v_id::text);
    return r;

  elsif acao = 'comprador' then
    -- Dados de contato e entrega de um pedido (tela Pedidos).
    if coalesce(dados->>'numero', '') !~ '^[0-9]{1,12}$' then raise exception 'Número do pedido inválido.'; end if;
    select jsonb_build_object('nome', d.buyer_name, 'email', d.buyer_email, 'telefone', d.buyer_phone, 'cliente_id', o.customer_id,
      'endereco', jsonb_build_object('cep', d.postal_code, 'rua', d.street, 'numero', d.street_number, 'complemento', d.complement,
        'bairro', d.neighborhood, 'cidade', d.city, 'uf', d.state))
    into r from sports.orders o join sports.order_private_details d on d.order_id = o.id where o.order_number = (dados->>'numero')::bigint;
    if r is null then return null; end if;
    insert into sports.admin_audit(actor_id, action, entity_id) values (auth.uid(), 'ver_comprador', dados->>'numero');
    return r;
  end if;
  raise exception 'Ação inválida.';
end $$;

drop function if exists sports.mascarar_email(text);
drop function if exists sports.mascarar_telefone(text);

notify pgrst, 'reload schema';
commit;
