-- Desfaz a migração 054 (conferência da importação). Volta a sc_importar_produtos da 042 e apaga a marca
-- "estoque conferido" dos produtos. Produtos, fotos, numerações e preços continuam como estão.
begin;
drop function if exists public.sc_importar_conferencia(text, jsonb);
drop function if exists sports.chave_nome(text);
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

  insert into sports.products (category_id, brand_id, slug, name, description, published_at)
  values (v_categoria, v_marca_id, v_slug, v_nome, btrim(coalesce(dados->>'descricao', '')), null)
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
alter table sports.products drop column if exists estoque_conferido;
notify pgrst, 'reload schema';
commit;
