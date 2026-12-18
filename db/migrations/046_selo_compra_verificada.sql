-- Fase 1 (segurança e confiança): selo "Compra verificada" deixa de ser marcado à mão no painel.
-- Rodar uma vez no SQL Editor do Supabase (pode repetir sem efeito colateral). Para desfazer: db/reverter/046_selo_compra_verificada_down.sql.
--
-- * O selo vale só quando a avaliação está ligada a um pedido pago (confirmado, em preparação, enviado, em trânsito
--   ou entregue) que contém o produto. Um gatilho no banco garante isso em qualquer caminho (painel, loja, importação).
-- * No painel, a caixinha "Compra verificada" vira o campo "Nº do pedido" (opcional).
-- * ATENÇÃO: avaliações que hoje têm o selo SEM pedido ligado perdem o selo (continuam publicadas, só sem o selo).
--   O valor anterior fica guardado em sports.review_verified_backup e volta com a reversão.
begin;

create or replace function sports.pedido_comprou_produto(pedido uuid, produto uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from sports.orders o join sports.order_items oi on oi.order_id = o.id
    join sports.variants v on v.id = oi.variant_id
    where o.id = pedido and v.product_id = produto
      and o.status in ('confirmed', 'preparing', 'shipped', 'in_transit', 'delivered'))
$$;
revoke all on function sports.pedido_comprou_produto(uuid, uuid) from public, anon, authenticated;

create table if not exists sports.review_verified_backup (
  review_id bigint primary key,
  verified_purchase boolean not null,
  salvo_em timestamptz not null default now()
);
alter table sports.review_verified_backup enable row level security;
revoke all on sports.review_verified_backup from public, anon, authenticated;

create or replace function sports.selo_compra_verificada() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.verified_purchase := new.order_id is not null and sports.pedido_comprou_produto(new.order_id, new.product_id);
  return new;
end $$;
revoke all on function sports.selo_compra_verificada() from public, anon, authenticated;

-- Guarda o selo de quem vai perdê-lo (só na primeira execução) e recalcula todas.
insert into sports.review_verified_backup (review_id, verified_purchase)
  select r.id, r.verified_purchase from sports.product_reviews r
  where r.verified_purchase and not (r.order_id is not null and sports.pedido_comprou_produto(r.order_id, r.product_id))
  on conflict (review_id) do nothing;
drop trigger if exists selo_compra_verificada on sports.product_reviews;
create trigger selo_compra_verificada before insert or update on sports.product_reviews
  for each row execute function sports.selo_compra_verificada();
update sports.product_reviews set verified_purchase = verified_purchase
  where verified_purchase is distinct from (order_id is not null and sports.pedido_comprou_produto(order_id, product_id));

create or replace function public.sc_avaliacao(acao text, dados jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  perfil text;
  resultado jsonb;
  pagina integer := coalesce(nullif(dados->>'pagina', '')::integer, 0);
  rid bigint := nullif(dados->>'id', '')::bigint;
  produto uuid;
  nota integer;
  estado text;
  fotos text[];
  pedido_num bigint;
  pedido uuid;
begin
  select role::text into perfil from sports.admins where active and subject_id = auth.uid();
  if perfil is null or perfil not in ('superadmin', 'store_admin', 'gerente', 'marketing', 'atendimento') then raise insufficient_privilege; end if;
  if pagina not between 0 and 9999 then raise exception 'Página inválida.'; end if;

  if acao = 'painel' then
    return jsonb_build_object(
      'total', (select count(*) from sports.product_reviews),
      'pendentes', (select count(*) from sports.product_reviews where status = 'pending'),
      'aprovadas', (select count(*) from sports.product_reviews where status = 'approved'),
      'media', (select round(avg(rating)::numeric, 2) from sports.product_reviews where status = 'approved'),
      'produtos_sem_avaliacao', (select count(*) from sports.products p where p.published_at is not null
         and not exists (select 1 from sports.product_reviews r where r.product_id = p.id and r.status = 'approved')),
      'mais_avaliados', (select coalesce(jsonb_agg(to_jsonb(t)), '[]') from (
         select p.slug, p.name nome, count(*)::int avaliacoes, round(avg(r.rating)::numeric, 1) media
         from sports.product_reviews r join sports.products p on p.id = r.product_id
         where r.status = 'approved' group by p.slug, p.name order by count(*) desc, p.name limit 5) t));
  end if;

  if acao = 'listar' then
    select coalesce(jsonb_agg(to_jsonb(t)), '[]') into resultado from (
      select r.id, p.slug produto, p.name produto_nome, r.public_name nome, r.rating nota, r.title titulo, r.comment comentario,
             r.photo_keys fotos, r.status, r.verified_purchase verificada, o.order_number pedido, r.source origem, r.authorization_note autorizacao,
             r.reviewed_at data, r.created_at criado, r.moderated_at moderado_em
      from sports.product_reviews r join sports.products p on p.id = r.product_id left join sports.orders o on o.id = r.order_id
      where (coalesce(dados->>'produto', '') = '' or strpos(lower(p.slug || ' ' || p.name), lower(left(dados->>'produto', 100))) > 0)
        and (coalesce(dados->>'status', '') = '' or r.status = dados->>'status')
        and (coalesce(dados->>'nota', '') = '' or r.rating = (dados->>'nota')::integer)
      order by (r.status = 'pending') desc, r.created_at desc
      limit 25 offset pagina * 25) t;
    return resultado;
  end if;

  if acao = 'produtos' then
    select coalesce(jsonb_agg(to_jsonb(t)), '[]') into resultado from (
      select p.slug, p.name nome from sports.products p
      where p.published_at is not null and strpos(lower(p.slug || ' ' || p.name), lower(left(coalesce(dados->>'busca', ''), 100))) > 0
      order by p.name, p.slug limit 30) t;
    return resultado;
  end if;

  if acao in ('criar', 'editar') then
    select id into produto from sports.products where slug = dados->>'produto';
    if produto is null then raise exception 'Escolha um produto cadastrado.'; end if;
    nota := nullif(dados->>'nota', '')::integer;
    if nota is null or nota not between 1 and 5 then raise exception 'A nota vai de 1 a 5 estrelas.'; end if;
    if length(btrim(coalesce(dados->>'nome', ''))) not between 2 and 60 then raise exception 'Informe o nome público (2 a 60 caracteres).'; end if;
    if length(btrim(coalesce(dados->>'comentario', ''))) not between 10 and 2000 then raise exception 'O comentário precisa ter de 10 a 2000 caracteres.'; end if;
    estado := coalesce(nullif(dados->>'status', ''), 'pending');
    if estado not in ('pending', 'approved', 'rejected', 'hidden') then raise exception 'Situação inválida.'; end if;
    select coalesce(array_agg(btrim(x)), '{}') into fotos
      from jsonb_array_elements_text(coalesce(dados->'fotos', '[]'::jsonb)) x where btrim(x) <> '';
    if cardinality(fotos) > 4 then raise exception 'No máximo 4 fotos por avaliação.'; end if;
    if exists (select 1 from unnest(fotos) f where f !~ '^avaliacoes/[A-Za-z0-9][A-Za-z0-9_.-]{0,120}$') then
      raise exception 'Fotos precisam estar na pasta avaliacoes/ do armazenamento.';
    end if;
    -- Selo "Compra verificada": só com o número de um pedido pago que contém este produto (nunca marcado à mão).
    pedido_num := nullif(regexp_replace(coalesce(dados->>'pedido', ''), '[^0-9]', '', 'g'), '')::bigint;
    if pedido_num is not null then
      select o.id into pedido from sports.orders o where o.order_number = pedido_num and sports.pedido_comprou_produto(o.id, produto);
      if pedido is null then raise exception 'O pedido Nº % não está pago ou não tem este produto.', pedido_num; end if;
      if exists (select 1 from sports.product_reviews x where x.order_id = pedido and x.product_id = produto and x.id is distinct from rid) then
        raise exception 'O pedido Nº % já tem uma avaliação deste produto.', pedido_num;
      end if;
    end if;
    if acao = 'criar' then
      -- Cadastro manual: exige o registro da autorização do cliente.
      if length(btrim(coalesce(dados->>'autorizacao', ''))) < 5 then
        raise exception 'Registre de onde veio a avaliação e a autorização do cliente para publicar.';
      end if;
      insert into sports.product_reviews (product_id, order_id, public_name, rating, title, comment, photo_keys, status, verified_purchase, source,
        authorization_note, reviewed_at, moderated_at, moderated_by)
      values (produto, pedido, btrim(dados->>'nome'), nota, btrim(coalesce(dados->>'titulo', '')), btrim(dados->>'comentario'), fotos, estado,
        pedido is not null, 'admin', left(btrim(dados->>'autorizacao'), 300),
        coalesce(nullif(dados->>'data', '')::date, current_date),
        case when estado <> 'pending' then now() end, case when estado <> 'pending' then auth.uid() end)
      returning id into rid;
    else
      update sports.product_reviews set product_id = produto, public_name = btrim(dados->>'nome'), rating = nota,
        title = btrim(coalesce(dados->>'titulo', '')), comment = btrim(dados->>'comentario'), photo_keys = fotos,
        order_id = pedido, verified_purchase = pedido is not null,
        reviewed_at = coalesce(nullif(dados->>'data', '')::date, reviewed_at),
        status = estado, updated_at = now(),
        moderated_at = case when status is distinct from estado then now() else moderated_at end,
        moderated_by = case when status is distinct from estado then auth.uid() else moderated_by end
      where id = rid;
      if not found then raise exception 'Avaliação não encontrada.'; end if;
    end if;
  elsif acao = 'moderar' then
    estado := dados->>'status';
    if estado not in ('pending', 'approved', 'rejected', 'hidden') then raise exception 'Situação inválida.'; end if;
    update sports.product_reviews set status = estado, moderated_at = now(), moderated_by = auth.uid(), updated_at = now() where id = rid;
    if not found then raise exception 'Avaliação não encontrada.'; end if;
  elsif acao = 'remover' then
    if perfil not in ('superadmin', 'store_admin', 'gerente') then raise insufficient_privilege; end if;
    delete from sports.product_reviews where id = rid;
    if not found then raise exception 'Avaliação não encontrada.'; end if;
  else
    raise exception 'Ação inválida.';
  end if;
  insert into sports.admin_audit(actor_id, action, entity_id) values (auth.uid(), 'avaliacao.' || acao || coalesce('.' || estado, ''), rid::text);
  return jsonb_build_object('id', rid);
end $$;

notify pgrst, 'reload schema';
commit;
