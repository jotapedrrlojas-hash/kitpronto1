-- Fase 8: importação de produtos com conferência.
-- Rodar uma vez no SQL Editor do Supabase, depois da 053 (pode repetir sem efeito colateral).
-- Reversível: db/reverter/054_importacao_conferencia_down.sql. Aditiva: não apaga produtos, fotos, preços nem pedidos.
--
-- * sports.products.estoque_conferido: false quando as numerações e o estoque ilimitado foram criados pela importação
--   (tamanhos padrão do tipo, ex.: 32 ao 46) e ninguém conferiu ainda. Produtos cadastrados à mão continuam true.
--   Rascunhos que já vieram da importação (registro "produto_importado") e só têm estoque ilimitado ficam false.
-- * sc_importar_produtos: igual à da 042, mas o produto importado nasce com estoque_conferido = false.
-- * sc_importar_conferencia: "parecidos" (produto já cadastrado com o mesmo nome, para comparar lado a lado antes de
--   importar), "checar" (fatos para os avisos antes de publicar: capa, categoria, solado e estoque) e "conferir"
--   (marca o estoque como conferido). Fotos novas num produto existente usam sc_fotos_produto('adicionar') (024).
begin;

alter table sports.products add column if not exists estoque_conferido boolean not null default true;

update sports.products p set estoque_conferido = false
where p.published_at is null and p.estoque_conferido
  and exists (select 1 from sports.admin_audit a where a.action = 'produto_importado' and a.entity_id = p.slug)
  and not exists (select 1 from sports.variants v where v.product_id = p.id and v.active and not v.unlimited_stock);

-- Nome ou cor sem acentos, minúsculo e com hífens (o que vem depois de "•" é a cor e não entra).
create or replace function sports.chave_nome(p_nome text) returns text
language sql immutable set search_path = '' as $$
  select trim(both '-' from regexp_replace(lower(translate(split_part(coalesce(p_nome, ''), '•', 1),
    'ÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇÑáàâãäéèêëíìîïóòôõöúùûüçñ', 'AAAAAEEEEIIIIOOOOOUUUUCNaaaaaeeeeiiiiooooouuuucn')), '[^a-z0-9]+', '-', 'g'));
$$;

-- Igual à 042; única mudança: estoque_conferido = false no produto criado.
create or replace function public.sc_importar_produtos(acao text, dados jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  perfil text;
  v_slug text := dados->>'slug';
  v_nome text := btrim(coalesce(dados->>'nome', ''));
  v_cor text := btrim(coalesce(dados->>'cor', ''));
  v_marca text := btrim(coalesce(dados->>'marca', ''));
  v_marca_slug text;
  v_preco integer;
  v_categoria uuid;
  v_marca_id uuid;
  v_produto uuid;
  v_luva boolean;
  v_fotos jsonb := coalesce(dados->'fotos', '[]');
  f record;
begin
  select role::text into perfil from sports.admins where active and subject_id = auth.uid();
  if perfil is null or perfil not in ('superadmin', 'store_admin', 'gerente', 'estoque') then raise insufficient_privilege; end if;

  if acao = 'verificar' then
    if jsonb_typeof(dados->'slugs') <> 'array' or jsonb_array_length(dados->'slugs') > 500 then raise exception 'Envie até 500 identificadores.'; end if;
    return (select coalesce(jsonb_agg(p.slug order by p.slug), '[]') from sports.products p
            where p.slug in (select jsonb_array_elements_text(dados->'slugs')));
  elsif acao is distinct from 'criar' then
    raise exception 'Ação desconhecida.';
  end if;

  if v_slug is null or v_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' or length(v_slug) > 120 then raise exception 'Identificador inválido.'; end if;
  if length(v_nome) not between 1 and 150 then raise exception 'Informe o nome do modelo (até 150 caracteres).'; end if;
  if length(v_cor) not between 1 and 55 then raise exception 'Informe a cor (até 55 caracteres).'; end if;
  if length(v_marca) > 80 then raise exception 'Marca com mais de 80 caracteres.'; end if;
  if length(coalesce(dados->>'descricao', '')) > 4000 then raise exception 'Descrição com mais de 4.000 caracteres.'; end if;
  if coalesce(dados->>'preco_centavos', '') !~ '^[0-9]{3,7}$' then raise exception 'Preço inválido.'; end if;
  v_preco := (dados->>'preco_centavos')::integer;
  if v_preco < 100 then raise exception 'Preço inválido.'; end if;
  select id into v_categoria from sports.categories where slug = dados->>'categoria';
  if v_categoria is null then raise exception 'Categoria não encontrada.'; end if;
  -- Luva marcada como chuteira por engano (painel antigo em cache) vai para Luvas de goleiro.
  v_luva := lower(v_nome) ~ '^luvas?( |$)';
  if v_luva and exists (select 1 from sports.categories where id = v_categoria and department = 'chuteiras') then
    select id into v_categoria from sports.categories where slug = 'luvas-goleiro';
  end if;
  if jsonb_typeof(v_fotos) <> 'array' or jsonb_array_length(v_fotos) not between 1 and 16 then raise exception 'Cada produto precisa de 1 a 16 fotos.'; end if;
  if exists (select 1 from jsonb_array_elements(v_fotos) x
             where coalesce(x->>'chave', '') !~ ('^fotos/' || v_slug || '/[A-Za-z0-9][A-Za-z0-9_.-]{0,80}\.(jpg|png|webp)$')
                or length(btrim(coalesce(x->>'descricao', ''))) not between 1 and 180) then
    raise exception 'Foto inválida ou sem descrição.';
  end if;
  if (select count(distinct x->>'chave') from jsonb_array_elements(v_fotos) x) <> jsonb_array_length(v_fotos) then raise exception 'Foto repetida.'; end if;
  if exists (select 1 from sports.products where slug = v_slug) then raise exception 'Já existe um produto com o identificador %.', v_slug; end if;

  if v_marca <> '' then
    v_marca_slug := trim(both '-' from regexp_replace(lower(translate(v_marca,
      'ÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇÑáàâãäéèêëíìîïóòôõöúùûüçñ', 'AAAAAEEEEIIIIOOOOOUUUUCNaaaaaeeeeiiiiooooouuuucn')), '[^a-z0-9]+', '-', 'g'));
    if v_marca_slug = '' then raise exception 'Marca inválida.'; end if;
    select id into v_marca_id from sports.brands where slug = v_marca_slug or lower(name) = lower(v_marca) order by (slug = v_marca_slug) desc limit 1;
    if v_marca_id is null then
      insert into sports.brands (slug, name) values (v_marca_slug, v_marca) returning id into v_marca_id;
    end if;
  end if;

  insert into sports.products (category_id, brand_id, slug, name, description, published_at, estoque_conferido)
  values (v_categoria, v_marca_id, v_slug, v_nome, btrim(coalesce(dados->>'descricao', '')), null, false)
  returning id into v_produto;

  -- Tamanhos do tipo de produto: chuteira 32–46, luva 5–12, camisa P–XGG, o resto "Único".
  insert into sports.variants (product_id, sku, size_label, color_label, price_cents, active, unlimited_stock)
  select v_produto, 'SC-' || v_slug || '-' || case when t ~ '^(3[2-9]|4[0-6])$' then t else 'T' || regexp_replace(upper(t), '[^A-Z0-9]', 'U', 'g') end,
    t, v_cor, v_preco, true, true
  from unnest(sports.tamanhos_da_categoria(v_categoria)) t;

  for f in select x->>'chave' as chave, btrim(x->>'descricao') as descricao, (o - 1)::integer as pos
           from jsonb_array_elements(v_fotos) with ordinality t(x, o) loop
    insert into sports.product_images (product_id, storage_key, alt_text, position) values (v_produto, f.chave, f.descricao, f.pos);
  end loop;

  insert into sports.admin_audit (actor_id, action, entity_id) values (auth.uid(), 'produto_importado', v_slug);
  return jsonb_build_object('slug', v_slug, 'modelo', (select model_key from sports.products where id = v_produto));
end $$;
revoke all on function public.sc_importar_produtos(text, jsonb) from public, anon;
grant execute on function public.sc_importar_produtos(text, jsonb) to authenticated;

create or replace function public.sc_importar_conferencia(acao text, dados jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  perfil text;
  v_slug text;
begin
  select role::text into perfil from sports.admins where active and subject_id = auth.uid();
  if perfil is null or perfil not in ('superadmin', 'store_admin', 'gerente', 'estoque', 'marketing') then raise insufficient_privilege; end if;

  if acao = 'parecidos' then
    if jsonb_typeof(dados->'itens') is distinct from 'array' or jsonb_array_length(dados->'itens') > 500 then raise exception 'Envie até 500 itens.'; end if;
    return (
      with base as (
        select p.id, p.slug, p.name, p.published_at, p.estoque_conferido, cat.slug as categoria, cat.name as categoria_nome, b.name as marca,
               sports.chave_nome(p.name) as k1, coalesce(sports.chave_nome(b.name), '') as km
        from sports.products p join sports.categories cat on cat.id = p.category_id left join sports.brands b on b.id = p.brand_id
      ), itens as (
        select it->>'chave' as chave, it->>'slug' as slug, sports.chave_nome(it->>'nome') as k, sports.chave_nome(it->>'cor') as cor, it->>'categoria' as categoria
        from jsonb_array_elements(dados->'itens') it
      )
      select coalesce(jsonb_object_agg(i.chave, (
        select coalesce(jsonb_agg(jsonb_build_object(
          'slug', x.slug, 'nome', x.name, 'marca', x.marca, 'categoria', x.categoria, 'categoria_nome', x.categoria_nome,
          'exato', x.slug = i.slug, 'mesma_categoria', x.categoria = i.categoria,
          'mesma_cor', x.cor_igual,
          'cores', (select coalesce(jsonb_agg(distinct v.color_label), '[]') from sports.variants v where v.product_id = x.id),
          'preco_min', (select min(v.price_cents) from sports.variants v where v.product_id = x.id and v.active),
          'numeracoes', (select count(*) from sports.variants v where v.product_id = x.id and v.active),
          'publicado', x.published_at is not null, 'estoque_conferido', x.estoque_conferido,
          'total_fotos', (select count(*) from sports.product_images pi where pi.product_id = x.id),
          'fotos', (select coalesce(jsonb_agg(f.storage_key order by f.position), '[]')
                    from (select pi.storage_key, pi.position from sports.product_images pi where pi.product_id = x.id order by pi.position limit 8) f)
        ) order by x.ordem, x.cor_igual desc, x.slug), '[]')
        from (select b.*, case when b.slug = i.slug then 0 else 1 end as ordem,
                     exists (select 1 from sports.variants v where v.product_id = b.id and sports.chave_nome(v.color_label) = i.cor) as cor_igual
              from base b
              -- Mesmo nome, com ou sem a marca na frente ("Nike Tiempo" = "Tiempo" quando a marca do produto é Nike).
              where b.slug = i.slug or (i.k <> '' and (i.k = b.k1 or (b.km <> '' and (i.k = b.km || '-' || b.k1 or b.km || '-' || i.k = b.k1))))
              order by ordem, cor_igual desc, b.slug limit 5) x
      )), '{}')
      from itens i where i.chave is not null
    );

  elsif acao = 'checar' then
    if jsonb_typeof(dados->'slugs') is distinct from 'array' or jsonb_array_length(dados->'slugs') > 500 then raise exception 'Envie até 500 produtos.'; end if;
    return (select coalesce(jsonb_agg(jsonb_build_object(
        'slug', p.slug, 'nome', p.name, 'categoria', cat.slug, 'categoria_nome', cat.name, 'departamento', cat.department,
        'capa', exists (select 1 from sports.product_images pi where pi.product_id = p.id),
        'fotos', (select count(*) from sports.product_images pi where pi.product_id = p.id),
        'tipo_trava', nullif(btrim(coalesce(p.attributes->>'tipo_trava', '')), ''),
        'estoque_conferido', p.estoque_conferido,
        'numeracoes', (select count(*) from sports.variants v where v.product_id = p.id and v.active),
        'ilimitadas', (select count(*) from sports.variants v where v.product_id = p.id and v.active and v.unlimited_stock),
        'publicado', p.published_at is not null) order by p.slug), '[]')
      from sports.products p join sports.categories cat on cat.id = p.category_id
      where p.slug in (select jsonb_array_elements_text(dados->'slugs')));

  elsif acao = 'conferir' then
    if perfil not in ('superadmin', 'store_admin', 'gerente', 'estoque') then raise insufficient_privilege; end if;
    update sports.products set estoque_conferido = true where slug = dados->>'slug' returning slug into v_slug;
    if v_slug is null then raise exception 'Produto não encontrado.'; end if;
    insert into sports.admin_audit (actor_id, action, entity_id) values (auth.uid(), 'estoque_conferido', v_slug);
    return jsonb_build_object('slug', v_slug, 'estoque_conferido', true);
  end if;
  raise exception 'Ação desconhecida.';
end $$;
revoke all on function public.sc_importar_conferencia(text, jsonb) from public, anon;
grant execute on function public.sc_importar_conferencia(text, jsonb) to authenticated;

notify pgrst, 'reload schema';
commit;
