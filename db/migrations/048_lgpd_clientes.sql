-- Fase 1 (LGPD): dados de clientes no painel.
-- * Lista de clientes com e-mail e telefone mascarados (o completo só no detalhe, que fica na auditoria).
-- * "Exportar dados" (art. 18, acesso e portabilidade): superadmin, administrador e gerente; registrado na auditoria.
-- * "Anonimizar cliente" (art. 18, eliminação): só superadmin, com confirmação digitada. Troca nome, contato e endereço
--   por dados genéricos nos pedidos e no cadastro, apaga os cadastros de ofertas (leads) do mesmo e-mail/WhatsApp e
--   mantém pedidos, itens e valores (obrigação fiscal). Bloqueado com pedido em andamento. A ação NÃO tem volta.
-- Rodar uma vez no SQL Editor do Supabase (pode repetir). A migração só troca funções; para desfazê-la (voltar à 035):
-- db/reverter/048_lgpd_clientes_down.sql (clientes já anonimizados continuam anonimizados).
begin;

create or replace function sports.mascarar_email(e text) returns text language sql immutable set search_path = '' as $$
  select case when e is null or position('@' in e) = 0 then e
    else left(split_part(e, '@', 1), 2) || '•••@' || split_part(e, '@', 2) end
$$;
create or replace function sports.mascarar_telefone(t text) returns text language sql immutable set search_path = '' as $$
  select case when length(regexp_replace(coalesce(t, ''), '\D', '', 'g')) < 4 then nullif(t, '')
    else '•••••-' || right(regexp_replace(t, '\D', '', 'g'), 4) end
$$;
revoke all on function sports.mascarar_email(text), sports.mascarar_telefone(text) from public;

create or replace function public.sc_dados_clientes(acao text, dados jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  perfil text;
  busca text := lower(btrim(coalesce(dados->>'busca', '')));
  pagina integer := greatest(coalesce(nullif(dados->>'pagina', '')::integer, 0), 0);
  v_id uuid;
  r jsonb;
  v_email text;
  v_fone text;
  n_pedidos integer;
  n_leads integer;
begin
  select role::text into perfil from sports.admins where active and subject_id = auth.uid();
  if perfil is null or perfil not in ('superadmin', 'store_admin', 'gerente', 'atendimento') then raise insufficient_privilege; end if;
  if length(busca) > 100 then raise exception 'Busca longa demais.'; end if;

  if acao = 'listar' then
    select coalesce(jsonb_agg(to_jsonb(t) order by t.ultimo_pedido desc nulls last, t.cadastro desc), '[]') into r from (
      select c.id, c.full_name nome, sports.mascarar_email(c.email) email, sports.mascarar_telefone(c.phone) telefone, c.created_at cadastro,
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

  elsif acao = 'exportar' then
    -- LGPD art. 18 (acesso e portabilidade): tudo o que a loja guarda deste cliente, em um arquivo.
    if perfil not in ('superadmin', 'store_admin', 'gerente') then raise insufficient_privilege; end if;
    v_id := nullif(dados->>'id', '')::uuid;
    select email, regexp_replace(phone, '\D', '', 'g') into v_email, v_fone from sports.customers where id = v_id;
    if v_email is null then raise exception 'Cliente não encontrado.'; end if;
    select jsonb_build_object(
      'gerado_em', now(),
      'loja', 'SportsChuteiras',
      'cliente', (select jsonb_build_object('nome', c.full_name, 'email', c.email, 'telefone', c.phone, 'cadastro', c.created_at) from sports.customers c where c.id = v_id),
      'pedidos', (select coalesce(jsonb_agg(jsonb_build_object(
          'numero', o.order_number, 'situacao', o.status, 'criado', o.created_at,
          'subtotal', o.subtotal_cents, 'desconto', o.discount_cents, 'frete', o.shipping_cents, 'total', o.total_cents,
          'comprador', case when d.order_id is null then null else jsonb_build_object('nome', d.buyer_name, 'email', d.buyer_email, 'telefone', d.buyer_phone,
            'cpf', case when d.cpf_ciphertext is null then 'não informado' else 'guardado criptografado (não exibido)' end) end,
          'entrega', case when d.order_id is null then null else jsonb_build_object('cep', d.postal_code, 'rua', d.street, 'numero', d.street_number,
            'complemento', d.complement, 'bairro', d.neighborhood, 'cidade', d.city, 'uf', d.state) end,
          'itens', (select coalesce(jsonb_agg(jsonb_build_object('produto', i.product_snapshot, 'tamanho', i.size_snapshot, 'cor', i.color_snapshot,
              'quantidade', i.quantity, 'preco_unitario', i.unit_price_cents)), '[]') from sports.order_items i where i.order_id = o.id),
          'rastreio', (select s.tracking_code from sports.shipments s where s.order_id = o.id order by s.shipped_at desc nulls last limit 1))
        order by o.created_at), '[]')
        from sports.orders o left join sports.order_private_details d on d.order_id = o.id where o.customer_id = v_id),
      'avaliacoes', (select coalesce(jsonb_agg(jsonb_build_object('produto', p.name, 'nome_publico', rv.public_name, 'nota', rv.rating,
          'titulo', rv.title, 'comentario', rv.comment, 'data', rv.reviewed_at, 'situacao', rv.status)), '[]')
        from sports.product_reviews rv join sports.products p on p.id = rv.product_id
        where rv.customer_id = v_id or rv.order_id in (select o.id from sports.orders o where o.customer_id = v_id)),
      'cadastros_de_ofertas', case when to_regclass('sports.leads') is null then '[]'::jsonb else (select coalesce(jsonb_agg(jsonb_build_object(
          'nome', l.nome, 'email', l.email, 'whatsapp', l.whatsapp, 'origem', l.origem, 'consentimento_em', l.consentimento_em, 'criado', l.criado_em)), '[]')
        from sports.leads l where lower(l.email) = v_email or (length(v_fone) >= 10 and l.whatsapp in (v_fone, '55' || v_fone))) end)
    into r;
    insert into sports.admin_audit(actor_id, action, entity_id) values (auth.uid(), 'exportar_cliente', v_id::text);
    return r;

  elsif acao = 'anonimizar' then
    -- LGPD art. 18 (eliminação): troca nome, contato e endereço por dados genéricos. Pedidos, valores e itens
    -- continuam (obrigação fiscal e relatórios), sem identificar a pessoa. Não tem volta.
    if perfil <> 'superadmin' then raise insufficient_privilege; end if;
    if coalesce(dados->>'confirmacao', '') <> 'ANONIMIZAR' then raise exception 'Digite ANONIMIZAR para confirmar.'; end if;
    v_id := nullif(dados->>'id', '')::uuid;
    select email, regexp_replace(phone, '\D', '', 'g') into v_email, v_fone from sports.customers where id = v_id for update;
    if v_email is null then raise exception 'Cliente não encontrado.'; end if;
    if v_email like 'anonimizado-%@invalido.local' then raise exception 'Este cliente já foi anonimizado.'; end if;
    select min(o.order_number)::text into r from sports.orders o
      where o.customer_id = v_id and o.status in ('confirmed', 'preparing', 'shipped', 'in_transit');
    if r is not null then raise exception 'O pedido Nº % ainda está em andamento. Anonimize depois da entrega ou do cancelamento.', r #>> '{}'; end if;
    update sports.order_private_details d set buyer_name = 'Cliente anonimizado',
        buyer_email = 'anonimizado-' || left(md5(d.order_id::text), 12) || '@invalido.local', buyer_phone = '', cpf_ciphertext = null,
        street = '—', street_number = '—', complement = null, neighborhood = '—', postal_code = left(d.postal_code, 5) || '000'
      from sports.orders o where o.id = d.order_id and o.customer_id = v_id;
    get diagnostics n_pedidos = row_count;
    n_leads := 0;
    if to_regclass('sports.leads') is not null then
      delete from sports.leads l where lower(l.email) = v_email or (length(v_fone) >= 10 and l.whatsapp in (v_fone, '55' || v_fone));
      get diagnostics n_leads = row_count;
    end if;
    update sports.product_reviews set customer_id = null where customer_id = v_id;
    update sports.customers set full_name = 'Cliente anonimizado', email = 'anonimizado-' || left(md5(id::text), 12) || '@invalido.local',
      phone = '', subject_id = null where id = v_id;
    insert into sports.admin_audit(actor_id, action, entity_id) values (auth.uid(), 'anonimizar_cliente', v_id::text);
    return jsonb_build_object('ok', true, 'pedidos', n_pedidos, 'cadastros_removidos', n_leads);
  end if;
  raise exception 'Ação inválida.';
end $$;

notify pgrst, 'reload schema';
commit;
