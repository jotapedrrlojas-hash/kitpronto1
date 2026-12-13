-- Luvas de goleiro com tamanho de luva (5 a 12) em vez da numeração de chuteira (32 a 46).
-- Rodar uma vez no SQL Editor do Supabase, depois das migrações 001–040 (pode repetir sem efeito colateral).
--
-- O que acontece:
--   1. Produtos cujo NOME começa com "Luva" e que estão numa categoria do departamento Chuteiras passam para
--      "Acessórios" (a página deixa de dizer "chuteira de campo" e passa a mostrar "Tamanho").
--   2. Em cada luva + cor que só tem numerações de chuteira ativas (32–46), são criados os tamanhos 5 a 12
--      com o mesmo preço, o mesmo promocional e o mesmo modo de estoque (ilimitado/controlado).
--      As numerações 32–46 são DESATIVADAS (não apagadas: pedidos antigos continuam apontando para elas)
--      e o saldo livre delas, se houver, fica no tamanho 9 (ajuste depois no painel, se for o caso).
--   3. A importação por pastas passa a criar luvas já em Acessórios, com os tamanhos 5 a 12.
-- Segura: não apaga produto, foto, preço nem pedido. O endereço do produto (slug) não muda.
begin;

insert into sports.categories (slug, name, department, position, short_name)
values ('acessorios', 'Acessórios', 'acessorios', 400, null)
on conflict (slug) do nothing;

create temporary table _luvas on commit drop as
select p.id from sports.products p
where lower(translate(btrim(p.name), 'ÁÀÂÃÄáàâãä', 'AAAAAaaaaa')) ~ '^luvas?( |$)';

-- 1. Categoria
update sports.products p set category_id = (select id from sports.categories where slug = 'acessorios')
from _luvas l, sports.categories atual
where p.id = l.id and atual.id = p.category_id and atual.department = 'chuteiras';

-- 2. Tamanhos: só nas cores em que TODAS as opções ativas são numeração de chuteira.
create temporary table _cor on commit drop as
select v.product_id, v.color_label,
  (array_agg(v.id order by v.size_label))[1] as modelo,
  bool_or(v.unlimited_stock) as ilimitado
from sports.variants v join _luvas l on l.id = v.product_id
where v.active
group by v.product_id, v.color_label
having bool_and(v.size_label ~ '^(3[2-9]|4[0-6])$');

insert into sports.variants (product_id, sku, size_label, color_label, price_cents, sale_price_cents, active, unlimited_stock)
select c.product_id,
  left(regexp_replace(m.sku, '-?(3[2-9]|4[0-6])$', ''), 120) || '-T' || t, t::text, c.color_label,
  m.price_cents, m.sale_price_cents, true, c.ilimitado
from _cor c join sports.variants m on m.id = c.modelo
cross join generate_series(5, 12) t
on conflict (product_id, size_label, color_label) do update set active = true;

insert into sports.inventory (variant_id, on_hand)
select v.id, 0 from sports.variants v join _cor c on c.product_id = v.product_id and c.color_label = v.color_label
where v.size_label ~ '^([5-9]|1[0-2])$'
  and not exists (select 1 from sports.inventory i where i.variant_id = v.id);

-- Saldo livre das numerações 32–46 (estoque controlado) vai para o tamanho 9.
update sports.inventory i set on_hand = i.on_hand + s.livre
from (select c.product_id, c.color_label, sum(greatest(i2.on_hand - i2.reserved, 0))::int as livre
      from _cor c join sports.variants v on v.product_id = c.product_id and v.color_label = c.color_label and v.active
        and v.size_label ~ '^(3[2-9]|4[0-6])$'
      join sports.inventory i2 on i2.variant_id = v.id
      group by c.product_id, c.color_label) s,
     sports.variants nove
where nove.product_id = s.product_id and nove.color_label = s.color_label and nove.size_label = '9'
  and i.variant_id = nove.id and s.livre > 0;
update sports.inventory i set on_hand = i.reserved
from sports.variants v join _cor c on c.product_id = v.product_id and c.color_label = v.color_label
where i.variant_id = v.id and v.size_label ~ '^(3[2-9]|4[0-6])$' and i.on_hand > i.reserved;

update sports.variants v set active = false
from _cor c where v.product_id = c.product_id and v.color_label = c.color_label and v.size_label ~ '^(3[2-9]|4[0-6])$';

commit;

-- 3. Importação por pastas: luvas entram em Acessórios com tamanhos 5 a 12 (o resto continua 32 a 46).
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
  v_luva := lower(v_nome) ~ '^luvas?( |$)';
  select id into v_categoria from sports.categories where slug = case when v_luva then 'acessorios' else dados->>'categoria' end;
  if v_categoria is null then raise exception 'Categoria não encontrada.'; end if;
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

  if v_luva then
    insert into sports.variants (product_id, sku, size_label, color_label, price_cents, active, unlimited_stock)
    select v_produto, 'SC-' || v_slug || '-T' || n, n::text, v_cor, v_preco, true, true from generate_series(5, 12) n;
  else
    insert into sports.variants (product_id, sku, size_label, color_label, price_cents, active, unlimited_stock)
    select v_produto, 'SC-' || v_slug || '-' || n, n::text, v_cor, v_preco, true, true from generate_series(32, 46) n;
  end if;

  for f in select x->>'chave' as chave, btrim(x->>'descricao') as descricao, (o - 1)::integer as pos
           from jsonb_array_elements(v_fotos) with ordinality t(x, o) loop
    insert into sports.product_images (product_id, storage_key, alt_text, position) values (v_produto, f.chave, f.descricao, f.pos);
  end loop;

  insert into sports.admin_audit (actor_id, action, entity_id) values (auth.uid(), 'produto_importado', v_slug);
  return jsonb_build_object('slug', v_slug, 'modelo', (select model_key from sports.products where id = v_produto));
end $$;
revoke all on function public.sc_importar_produtos(text, jsonb) from public, anon;
grant execute on function public.sc_importar_produtos(text, jsonb) to authenticated;
