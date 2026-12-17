-- Desfaz db/migrations/046_selo_compra_verificada.sql: tira o gatilho, devolve o selo de antes
-- e volta a função do painel à versão da migração 017 (com a caixinha "Compra verificada").
begin;

drop trigger if exists selo_compra_verificada on sports.product_reviews;
drop function if exists sports.selo_compra_verificada();
do $$ begin
  if to_regclass('sports.review_verified_backup') is not null then
    update sports.product_reviews r set verified_purchase = k.verified_purchase
      from sports.review_verified_backup k where k.review_id = r.id;
  end if;
end $$;
drop table if exists sports.review_verified_backup;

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
             r.photo_keys fotos, r.status, r.verified_purchase verificada, r.source origem, r.authorization_note autorizacao,
             r.reviewed_at data, r.created_at criado, r.moderated_at moderado_em
      from sports.product_reviews r join sports.products p on p.id = r.product_id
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
    if acao = 'criar' then
      -- Cadastro manual: exige o registro da autorização do cliente.
      if length(btrim(coalesce(dados->>'autorizacao', ''))) < 5 then
        raise exception 'Registre de onde veio a avaliação e a autorização do cliente para publicar.';
      end if;
      insert into sports.product_reviews (product_id, public_name, rating, title, comment, photo_keys, status, verified_purchase, source,
        authorization_note, reviewed_at, moderated_at, moderated_by)
      values (produto, btrim(dados->>'nome'), nota, btrim(coalesce(dados->>'titulo', '')), btrim(dados->>'comentario'), fotos, estado,
        coalesce((dados->>'verificada')::boolean, false), 'admin', left(btrim(dados->>'autorizacao'), 300),
        coalesce(nullif(dados->>'data', '')::date, current_date),
        case when estado <> 'pending' then now() end, case when estado <> 'pending' then auth.uid() end)
      returning id into rid;
    else
      update sports.product_reviews set product_id = produto, public_name = btrim(dados->>'nome'), rating = nota,
        title = btrim(coalesce(dados->>'titulo', '')), comment = btrim(dados->>'comentario'), photo_keys = fotos,
        verified_purchase = coalesce((dados->>'verificada')::boolean, verified_purchase),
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

drop function if exists sports.pedido_comprou_produto(uuid, uuid);

notify pgrst, 'reload schema';
commit;
