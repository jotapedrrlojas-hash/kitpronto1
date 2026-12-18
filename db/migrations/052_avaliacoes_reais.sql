-- Fase 5: avaliações reais. Rodar no SQL Editor do Supabase depois da 051.
-- Reversão: db/reverter/052_avaliacoes_reais_down.sql (as colunas novas e os pedidos de avaliação são apagados).
--
-- 1. Canal de origem (site, WhatsApp, Instagram, marketplace, e-mail, loja física, outro), destaque e ordem manual na loja,
--    resposta pública da loja e o texto original quando a ortografia é corrigida (o antes fica guardado).
-- 2. Uma avaliação pode aparecer em vários produtos (ex.: o mesmo modelo em outra cor). Nos produtos extras ela nunca
--    leva o selo "Compra verificada": o selo vale só para o produto comprado (migração 046).
-- 3. Pedido de avaliação após a entrega: ao marcar o pedido como entregue, nasce um link único (/avaliar/<token>).
--    O envio automático pelo WhatsApp (modelo aprovado na Meta) é opcional e fica desligado até você ligar.
--    Cupom opcional: entregue depois de avaliar, com qualquer nota; a loja mostra que a avaliação foi incentivada.
-- Nenhuma avaliação é criada aqui. A IA (servidor) nunca escreve avaliação: só corrige ortografia com o antes e o depois.
begin;

alter table sports.product_reviews
  add column if not exists canal text,
  add column if not exists destaque boolean not null default false,
  add column if not exists posicao integer,
  add column if not exists resposta_loja text,
  add column if not exists resposta_em timestamptz,
  add column if not exists texto_original text,
  add column if not exists incentivada boolean not null default false;
alter table sports.product_reviews drop constraint if exists product_reviews_fase5_ck;
alter table sports.product_reviews add constraint product_reviews_fase5_ck check (
  (canal is null or canal in ('site', 'whatsapp', 'instagram', 'marketplace', 'email', 'loja', 'outro'))
  and (posicao is null or posicao between 0 and 9999)
  and (resposta_loja is null or length(btrim(resposta_loja)) between 2 and 1000)
  and (texto_original is null or length(texto_original) <= 2000));
update sports.product_reviews set canal = 'site' where source = 'site' and canal is null;

create table if not exists sports.review_products (
  review_id bigint not null references sports.product_reviews on delete cascade,
  product_id uuid not null references sports.products on delete cascade,
  primary key (review_id, product_id)
);
alter table sports.review_products enable row level security;
revoke all on sports.review_products from public, anon, authenticated;

-- A loja lê esta visão. Colunas novas só no fim (as antigas continuam iguais).
create or replace view sports.public_reviews with (security_barrier = true) as
select r.id, p.slug, r.public_name, r.rating, r.title, r.comment, r.photo_keys, r.verified_purchase, r.reviewed_at,
       r.destaque, r.posicao, r.resposta_loja, r.canal, r.incentivada, true as principal
from sports.product_reviews r join sports.products p on p.id = r.product_id
where r.status = 'approved' and p.published_at is not null and p.published_at <= now()
union all
select r.id, p.slug, r.public_name, r.rating, r.title, r.comment, r.photo_keys, false, r.reviewed_at,
       r.destaque, r.posicao, r.resposta_loja, r.canal, r.incentivada, false
from sports.review_products x join sports.product_reviews r on r.id = x.review_id join sports.products p on p.id = x.product_id
where r.status = 'approved' and x.product_id <> r.product_id and p.published_at is not null and p.published_at <= now();
revoke all on sports.public_reviews from public;

-- ---------------------------------------------------------------- Pedido de avaliação após a entrega
create table if not exists sports.review_settings (
  singleton boolean primary key default true check (singleton),
  ligado boolean not null default false,
  dias integer not null default 3 check (dias between 0 and 30),
  modelo text check (modelo is null or modelo ~ '^[a-z0-9_]+$' and length(modelo) <= 512),
  idioma text not null default 'pt_BR' check (idioma ~ '^[a-z]{2}(_[A-Z]{2})?$'),
  cupom text check (cupom is null or cupom ~ '^[A-Z0-9]{3,30}$'),
  atualizado_em timestamptz not null default now(),
  atualizado_por uuid
);
insert into sports.review_settings (singleton) values (true) on conflict do nothing;
alter table sports.review_settings enable row level security;
revoke all on sports.review_settings from public, anon, authenticated;

create table if not exists sports.review_requests (
  order_id uuid primary key references sports.orders on delete cascade,
  token uuid not null unique default gen_random_uuid(),
  criado_em timestamptz not null default now(),
  enviar_em timestamptz not null default now(),
  estado text not null default 'aguardando' check (estado in ('aguardando', 'enviado', 'falhou', 'sem_telefone', 'respondido', 'desligado')),
  motivo text check (motivo is null or length(motivo) <= 60),
  enviado_em timestamptz,
  respondido_em timestamptz,
  cupom text
);
create index if not exists review_requests_fila on sports.review_requests (estado, enviar_em);
alter table sports.review_requests enable row level security;
revoke all on sports.review_requests from public, anon, authenticated;

create or replace function sports.criar_pedido_avaliacao() returns trigger
language plpgsql security definer set search_path = '' as $$
declare d integer;
begin
  if new.status = 'delivered' and old.status is distinct from 'delivered' then
    select dias into d from sports.review_settings where singleton;
    insert into sports.review_requests (order_id, enviar_em) values (new.id, now() + make_interval(days => coalesce(d, 3)))
      on conflict (order_id) do nothing;
  end if;
  return new;
end $$;
revoke all on function sports.criar_pedido_avaliacao() from public, anon, authenticated;
drop trigger if exists pedido_avaliacao on sports.orders;
create trigger pedido_avaliacao after update of status on sports.orders for each row execute function sports.criar_pedido_avaliacao();

/** Página pública /avaliar/<token>: produtos do pedido e quais já foram avaliados. Link vale 90 dias. */
create or replace function sports.pedido_para_avaliar(t uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('numero', o.order_number, 'nome', split_part(btrim(coalesce(d.buyer_name, '')), ' ', 1),
    'respondido', rr.estado = 'respondido', 'cupom', case when rr.estado = 'respondido' then rr.cupom end,
    'produtos', coalesce((select jsonb_agg(jsonb_build_object('slug', q.slug, 'nome', q.name, 'tamanho', q.tamanho,
        'avaliado', exists (select 1 from sports.product_reviews x where x.order_id = o.id and x.product_id = q.id)) order by q.name)
      from (select p.id, p.slug, p.name, min(i.size_snapshot) tamanho
            from sports.order_items i join sports.variants v on v.id = i.variant_id join sports.products p on p.id = v.product_id
            where i.order_id = o.id group by p.id, p.slug, p.name) q), '[]'))
  from sports.review_requests rr join sports.orders o on o.id = rr.order_id
  left join sports.order_private_details d on d.order_id = o.id
  where rr.token = t and o.status = 'delivered' and rr.criado_em > now() - interval '90 days'
$$;
revoke all on function sports.pedido_para_avaliar(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------- Painel
create or replace function public.sc_avaliacao_extra(acao text, dados jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  perfil text;
  rid bigint := nullif(dados->>'id', '')::bigint;
  r jsonb;
  item jsonb;
  n integer := 0;
  produto uuid;
  nota integer;
  dia date;
  canal_ text;
  nota_aut text;
  estado_ text;
  pessoais boolean;
begin
  select role::text into perfil from sports.admins where active and subject_id = auth.uid();
  if perfil is null or perfil not in ('superadmin', 'store_admin', 'gerente', 'marketing', 'atendimento') then raise insufficient_privilege; end if;
  pessoais := perfil in ('superadmin', 'store_admin', 'gerente', 'atendimento');

  if acao = 'extras' then
    -- Campos da Fase 5 das avaliações listadas (o painel junta com sc_avaliacao('listar')).
    select coalesce(jsonb_object_agg(x.id::text, jsonb_build_object('canal', x.canal, 'destaque', x.destaque, 'posicao', x.posicao,
        'resposta', x.resposta_loja, 'texto_original', x.texto_original, 'incentivada', x.incentivada,
        'vinculos', coalesce((select jsonb_agg(jsonb_build_object('slug', p.slug, 'nome', p.name) order by p.name)
                              from sports.review_products v join sports.products p on p.id = v.product_id where v.review_id = x.id and v.product_id <> x.product_id), '[]'))), '{}')
      into r from sports.product_reviews x
      where x.id in (select (jsonb_array_elements_text(coalesce(dados->'ids', '[]')))::bigint);
    return r;

  elsif acao = 'destacar' then
    update sports.product_reviews set destaque = coalesce((dados->>'destaque')::boolean, false),
      posicao = case when dados ? 'posicao' then nullif(dados->>'posicao', '')::integer else posicao end, updated_at = now() where id = rid;
  elsif acao = 'canal' then
    canal_ := nullif(dados->>'canal', '');
    update sports.product_reviews set canal = canal_, updated_at = now() where id = rid;
  elsif acao = 'responder' then
    update sports.product_reviews set resposta_loja = nullif(btrim(coalesce(dados->>'resposta', '')), ''),
      resposta_em = case when nullif(btrim(coalesce(dados->>'resposta', '')), '') is null then null else now() end, updated_at = now() where id = rid;
  elsif acao = 'vincular' then
    if not exists (select 1 from sports.product_reviews where id = rid) then raise exception 'Avaliação não encontrada.'; end if;
    if jsonb_typeof(coalesce(dados->'produtos', '[]')) <> 'array' or jsonb_array_length(coalesce(dados->'produtos', '[]')) > 20 then
      raise exception 'Até 20 produtos extras por avaliação.';
    end if;
    if exists (select 1 from jsonb_array_elements_text(dados->'produtos') s where not exists (select 1 from sports.products p where p.slug = s)) then
      raise exception 'Algum produto não existe mais. Recarregue a lista.';
    end if;
    delete from sports.review_products where review_id = rid;
    insert into sports.review_products (review_id, product_id)
      select rid, p.id from sports.products p join sports.product_reviews x on x.id = rid
      where p.slug in (select jsonb_array_elements_text(dados->'produtos')) and p.id <> x.product_id
      on conflict do nothing;
    insert into sports.admin_audit(actor_id, action, entity_id) values (auth.uid(), 'avaliacao.vincular', rid::text);
    return jsonb_build_object('ok', true);
  elsif acao = 'corrigir' then
    -- Ortografia corrigida (pela IA ou à mão) com o antes guardado. O sentido não muda: a pessoa revisa o antes e o depois.
    if length(btrim(coalesce(dados->>'comentario', ''))) not between 10 and 2000 then raise exception 'O comentário precisa ter de 10 a 2000 caracteres.'; end if;
    update sports.product_reviews set texto_original = coalesce(texto_original, comment), comment = btrim(dados->>'comentario'),
      title = coalesce(left(btrim(dados->>'titulo'), 120), title), updated_at = now() where id = rid;
  elsif acao = 'desfazer_correcao' then
    update sports.product_reviews set comment = texto_original, texto_original = null, updated_at = now() where id = rid and texto_original is not null;
  elsif acao = 'importar' then
    -- Lote (CSV ou print lido): até 300, tudo ou nada, nunca "compra verificada". Mesmas regras de sc_avaliacao_importar + canal.
    estado_ := coalesce(nullif(dados->>'status', ''), 'pending');
    nota_aut := left(btrim(coalesce(dados->>'autorizacao', '')), 300);
    if estado_ not in ('pending', 'approved') then raise exception 'Situação inválida.'; end if;
    if length(nota_aut) < 10 then raise exception 'Registre a autorização dos clientes para publicar (ex.: "Autorizaram por WhatsApp em 06/12/2026").'; end if;
    if jsonb_typeof(dados->'itens') is distinct from 'array' or jsonb_array_length(dados->'itens') not between 1 and 300 then
      raise exception 'Envie de 1 a 300 avaliações por vez.';
    end if;
    for item in select * from jsonb_array_elements(dados->'itens') loop
      n := n + 1;
      select id into produto from sports.products where slug = item->>'produto';
      if produto is null then raise exception 'Linha %: produto "%" não encontrado.', n, left(item->>'produto', 60); end if;
      nota := case when coalesce(item->>'nota', '') ~ '^[1-5]$' then (item->>'nota')::integer end;
      if nota is null then raise exception 'Linha %: informe a nota de 1 a 5.', n; end if;
      if length(btrim(coalesce(item->>'nome', ''))) not between 2 and 60 then raise exception 'Linha %: nome público de 2 a 60 caracteres.', n; end if;
      if length(btrim(coalesce(item->>'comentario', ''))) not between 10 and 2000 then raise exception 'Linha %: o texto precisa ter de 10 a 2000 caracteres.', n; end if;
      canal_ := nullif(item->>'canal', '');
      if canal_ is not null and canal_ not in ('whatsapp', 'instagram', 'marketplace', 'email', 'loja', 'outro') then raise exception 'Linha %: canal inválido.', n; end if;
      begin dia := coalesce(nullif(item->>'data', '')::date, current_date); exception when others then raise exception 'Linha %: data inválida.', n; end;
      if dia > current_date then raise exception 'Linha %: a data não pode estar no futuro.', n; end if;
      insert into sports.product_reviews (product_id, public_name, rating, title, comment, status, verified_purchase, source, canal,
          authorization_note, reviewed_at, moderated_at, moderated_by)
        values (produto, btrim(item->>'nome'), nota, left(btrim(coalesce(item->>'titulo', '')), 120), btrim(item->>'comentario'), estado_, false,
          'importacao', canal_, nota_aut, dia, case when estado_ <> 'pending' then now() end, case when estado_ <> 'pending' then auth.uid() end);
    end loop;
    insert into sports.admin_audit(actor_id, action, entity_id) values (auth.uid(), 'avaliacao.importar_lote.' || estado_, n::text);
    return jsonb_build_object('importadas', n);

  elsif acao = 'config_pedidos' then
    select to_jsonb(s) - 'singleton' into r from sports.review_settings s where singleton;
    return r || jsonb_build_object('editor', perfil in ('superadmin', 'store_admin', 'gerente'),
      'cupons', (select coalesce(jsonb_agg(code order by code), '[]') from sports.coupons where active));
  elsif acao = 'salvar_config_pedidos' then
    if perfil not in ('superadmin', 'store_admin', 'gerente') then raise insufficient_privilege; end if;
    if nullif(dados->>'cupom', '') is not null and not exists (select 1 from sports.coupons where code = dados->>'cupom' and active) then
      raise exception 'Cupom não encontrado ou inativo. Crie em Vendas → Cupons.';
    end if;
    update sports.review_settings set ligado = coalesce((dados->>'ligado')::boolean, false), dias = coalesce(nullif(dados->>'dias', '')::integer, 3),
      modelo = nullif(btrim(coalesce(dados->>'modelo', '')), ''), idioma = coalesce(nullif(dados->>'idioma', ''), 'pt_BR'),
      cupom = nullif(dados->>'cupom', ''), atualizado_em = now(), atualizado_por = auth.uid() where singleton;
    insert into sports.admin_audit(actor_id, action, entity_id) values (auth.uid(), 'avaliacao.pedidos.config', 'review_settings');
    return jsonb_build_object('ok', true);
  elsif acao = 'pedidos' then
    if not pessoais then raise insufficient_privilege; end if;
    select coalesce(jsonb_agg(to_jsonb(t) order by t.criado desc), '[]') into r from (
      select o.order_number numero, d.buyer_name nome, d.buyer_phone telefone, rr.token, rr.estado, rr.motivo, rr.criado_em criado,
             rr.enviar_em, rr.enviado_em, rr.respondido_em,
             (select count(*) from sports.product_reviews x where x.order_id = o.id) avaliacoes
      from sports.review_requests rr join sports.orders o on o.id = rr.order_id left join sports.order_private_details d on d.order_id = o.id
      order by rr.criado_em desc limit 100 offset greatest(coalesce(nullif(dados->>'pagina', '')::integer, 0), 0) * 100) t;
    return r;
  else
    raise exception 'Ação inválida.';
  end if;
  if not found then raise exception 'Avaliação não encontrada.'; end if;
  insert into sports.admin_audit(actor_id, action, entity_id) values (auth.uid(), 'avaliacao.' || acao, rid::text);
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.sc_avaliacao_extra(text, jsonb) from public, anon;
grant execute on function public.sc_avaliacao_extra(text, jsonb) to authenticated;

notify pgrst, 'reload schema';
commit;
