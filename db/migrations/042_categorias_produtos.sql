-- Categorias além de chuteira: Luvas de goleiro e Camisas, tamanhos certos por tipo de produto, troca de categoria
-- pelo painel e correção dos produtos que entraram como chuteira (Campo/Society/Futsal/Trava mista) por engano.
-- Rodar uma vez no SQL Editor do Supabase, depois das migrações 001–041 (pode repetir sem efeito colateral).
--
-- O que muda:
--   1. Novas categorias: "Luvas de goleiro" (departamento Acessórios, aparece como "Luvas") e "Camisas" (novo
--      departamento Camisas). As luvas que estão em Acessórios passam para Luvas de goleiro.
--   2. sports.ajustar_tamanhos(produto): produto que NÃO é chuteira e só tem numeração de chuteira (32–46) passa a ter
--        luvas → 5 a 12 · camisas → P, M, G, GG, XGG · bolas, bolsas, garrafas, acessórios → "Único".
--      As numerações 32–46 são DESATIVADAS (não apagadas: pedidos antigos continuam válidos); preço, promocional e
--      modo de estoque são mantidos; saldo livre vai para o tamanho 9 / M / Único.
--   3. Produtos que hoje estão numa categoria de chuteira e cujo nome começa com bola, luva, camisa, caneleira,
--      canelito, meia, kit, bolsa, garrafa, prancheta etc. vão para a categoria certa (e têm os tamanhos ajustados).
--   4. public.sc_produto_categoria(slug, categoria): o painel troca a categoria de um produto (e ajusta os tamanhos).
--   5. Importação por pastas: aceita qualquer categoria e cria os tamanhos certos para cada tipo.
-- Segura: não apaga produto, foto, preço nem pedido. O endereço do produto (slug) não muda.
begin;

-- 1. Departamento e categorias novas -------------------------------------------------------------------------------
alter table sports.categories drop constraint if exists categories_department_check;
alter table sports.categories add constraint categories_department_check
  check (department in ('chuteiras', 'bolas', 'bolsas', 'garrafas', 'acessorios', 'camisas'));

insert into sports.categories (slug, name, department, position, short_name) values
  ('acessorios', 'Acessórios', 'acessorios', 400, null),
  ('luvas-goleiro', 'Luvas de goleiro', 'acessorios', 390, 'Luvas'),
  ('camisas', 'Camisas', 'camisas', 500, null)
on conflict (slug) do nothing;

-- 2. Tamanhos por tipo de produto ----------------------------------------------------------------------------------
create or replace function sports.tamanhos_da_categoria(p_categoria uuid)
returns text[] language sql stable set search_path = '' as $$
  select case
    when c.department = 'chuteiras' then array['32','33','34','35','36','37','38','39','40','41','42','43','44','45','46']
    when c.slug = 'luvas-goleiro' then array['5','6','7','8','9','10','11','12']
    when c.department = 'camisas' then array['P','M','G','GG','XGG']
    else array['Único'] end
  from sports.categories c where c.id = p_categoria
$$;

create or replace function sports.ajustar_tamanhos(p_produto uuid)
returns integer language plpgsql set search_path = '' as $$
declare
  alvo text[];
  g record;
  manter uuid;
  meio text;
  feitos integer := 0;
begin
  select sports.tamanhos_da_categoria(p.category_id) into alvo from sports.products p where p.id = p_produto;
  if alvo is null or alvo[1] = '32' then return 0; end if; -- chuteira: nada a ajustar
  meio := case when alvo[1] = 'Único' then 'Único' when 'M' = any(alvo) then 'M' else '9' end;

  -- Só as cores em que TODAS as opções ativas são numeração de chuteira.
  for g in
    select v.color_label, bool_or(v.unlimited_stock) ilimitado,
      (array_agg(v.id order by (exists (select 1 from sports.campaigns c where c.gift_variant_id = v.id)) desc,
        case when v.size_label ~ '^[0-9]{1,3}$' then v.size_label::int end, v.sku))[1] modelo
    from sports.variants v where v.product_id = p_produto and v.active
    group by v.color_label
    having bool_and(v.size_label ~ '^(3[2-9]|4[0-6])$')
  loop
    if alvo[1] = 'Único' and not exists (select 1 from sports.variants u where u.product_id = p_produto and u.color_label = g.color_label and u.size_label = 'Único') then
      -- Tamanho único: a própria variante mantida vira "Único" (brinde de campanha continua apontando para ela).
      manter := g.modelo;
    else
      insert into sports.variants (product_id, sku, size_label, color_label, price_cents, sale_price_cents, active, unlimited_stock)
      select p_produto, left(regexp_replace(m.sku, '-?(3[2-9]|4[0-6])$', ''), 110) || '-T' || regexp_replace(upper(t), '[^A-Z0-9]', 'U', 'g'),
        t, g.color_label, m.price_cents, m.sale_price_cents, true, g.ilimitado
      from sports.variants m cross join unnest(alvo) t where m.id = g.modelo
      on conflict (product_id, size_label, color_label) do update set active = true;
      select id into manter from sports.variants where product_id = p_produto and color_label = g.color_label and size_label = meio;
    end if;

    insert into sports.inventory (variant_id, on_hand)
    select v.id, 0 from sports.variants v where v.product_id = p_produto and v.color_label = g.color_label and v.size_label = any(alvo)
      and not exists (select 1 from sports.inventory i where i.variant_id = v.id);
    if manter = g.modelo then
      insert into sports.inventory (variant_id, on_hand) values (manter, 0) on conflict (variant_id) do nothing;
    end if;

    -- Saldo livre das numerações 32–46 (fora a mantida) vai para o tamanho do meio / Único.
    update sports.inventory i set on_hand = i.on_hand + s.livre
    from (select sum(greatest(i2.on_hand - i2.reserved, 0))::int livre from sports.variants v
          join sports.inventory i2 on i2.variant_id = v.id
          where v.product_id = p_produto and v.color_label = g.color_label and v.active and v.id <> manter
            and v.size_label ~ '^(3[2-9]|4[0-6])$') s
    where i.variant_id = manter and s.livre > 0;
    update sports.inventory i set on_hand = i.reserved from sports.variants v
    where i.variant_id = v.id and v.product_id = p_produto and v.color_label = g.color_label and v.id <> manter
      and v.size_label ~ '^(3[2-9]|4[0-6])$' and i.on_hand > i.reserved;

    update sports.variants v set active = false
    where v.product_id = p_produto and v.color_label = g.color_label and v.id <> manter and v.size_label ~ '^(3[2-9]|4[0-6])$';
    if manter = g.modelo then
      update sports.variants set size_label = 'Único', unlimited_stock = g.ilimitado where id = manter;
    end if;
    feitos := feitos + 1;
  end loop;
  return feitos;
end $$;

-- 3. Produtos que não são chuteira dentro de uma categoria de chuteira ----------------------------------------------
create temporary table _destino (ordem int, padrao text, categoria text) on commit drop;
insert into _destino values
  (10, '^bola (de futebol )?society( |$)', 'bola-society'),
  (20, '^bola (de )?.*futsal( |$)', 'bola-futsal'),
  (30, '^bola (de futebol |de campo )?.*( train| treino)( |$)', 'bola-treino'),
  (40, '^bola( |$)', 'bola-campo'),
  (45, '^luvas?( |$)', 'luvas-goleiro'),
  (48, '^(camisa|camiseta|uniforme)( |$)', 'camisas'),
  (50, '^(bolsa|mala|mochila|sacola|porta[- ]chuteiras?)( |$)', 'bolsas-mochilas'),
  (60, '^(garrafa|squeeze|cantil|coqueteleira)( |$)', 'garrafas-hidratacao'),
  (70, '^(barreira|bomba de ar|bracadeira|caneleira|canelito|cinto de treino|colete|cone|cones|escada de agilidade|kit|massageador|meia|meiao|meias|mini caneleira|prancheta|rede|rolo de massagem|cotoveleira|joelheira|tornozeleira|apito|bandagem|faixa|munhequeira|toalha)( |$)', 'acessorios');

create temporary table _mover on commit drop as
select distinct on (p.id) p.id, dest.id as categoria
from sports.products p
join sports.categories atual on atual.id = p.category_id
join _destino d on lower(translate(btrim(p.name), 'ÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇÑáàâãäéèêëíìîïóòôõöúùûüçñ',
                                   'AAAAAEEEEIIIIOOOOOUUUUCNaaaaaeeeeiiiiooooouuuucn')) ~ d.padrao
join sports.categories dest on dest.slug = d.categoria
where atual.department = 'chuteiras'
   or (d.categoria = 'luvas-goleiro' and atual.slug = 'acessorios') -- luvas que a migração 041 pôs em Acessórios
order by p.id, d.ordem;

update sports.products p set category_id = m.categoria from _mover m where p.id = m.id;
select sports.ajustar_tamanhos(id) from _mover;

-- 4. Painel: trocar a categoria de um produto ----------------------------------------------------------------------
create or replace function public.sc_produto_categoria(produto text, categoria text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  perfil text;
  v_produto uuid;
  v_categoria uuid;
  ajustadas integer;
begin
  select role::text into perfil from sports.admins where active and subject_id = auth.uid();
  if perfil is null or perfil not in ('superadmin', 'store_admin', 'gerente', 'estoque') then raise insufficient_privilege; end if;
  select id into v_produto from sports.products where slug = produto;
  if v_produto is null then raise exception 'Produto não encontrado.'; end if;
  select id into v_categoria from sports.categories where slug = categoria;
  if v_categoria is null then raise exception 'Categoria não encontrada.'; end if;
  update sports.products set category_id = v_categoria where id = v_produto;
  ajustadas := sports.ajustar_tamanhos(v_produto);
  insert into sports.admin_audit (actor_id, action, entity_id) values (auth.uid(), 'produto_categoria:' || categoria, produto);
  return jsonb_build_object('categoria', categoria, 'cores_ajustadas', ajustadas,
    'tamanhos', (select coalesce(jsonb_agg(distinct size_label), '[]') from sports.variants where product_id = v_produto and active));
end $$;
revoke all on function public.sc_produto_categoria(text, text) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on function public.sc_produto_categoria(text, text) from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then grant execute on function public.sc_produto_categoria(text, text) to authenticated; end if;
end $$;

commit;

-- 5. Importação por pastas: qualquer categoria, com os tamanhos do tipo de produto -----------------------------------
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
