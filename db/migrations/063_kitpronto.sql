-- Kit Pronto: catálogo de kits escolares por série, etiquetas com o nome da criança (order bump) e nome da criança
-- no pedido. Rodar uma vez no SQL Editor do Supabase NOVO, depois das migrações 001–062 (pode repetir sem efeito).
--
-- O que muda:
--   1. Departamentos da loja: "kits" (kits escolares) e "complementos" (etiquetas e outros extras). As categorias de
--      chuteira, bola, bolsa, garrafa, luva, camisa e acessório semeadas pelas migrações herdadas saem do banco
--      SÓ quando não têm produto nenhum (em banco novo, todas). Categorias novas: "Kits escolares" e "Complementos".
--   2. A variação continua na coluna variants.size_label (pedidos guardam size_snapshot): para kits ela é a SÉRIE,
--      com os valores "Educação Infantil", "1º ao 5º ano" e "6º ao 9º ano"; complementos usam "Único".
--   3. products.order_bump: o produto oferecido no checkout (etiquetas). No máximo um por vez. A loja só oferece se
--      ele estiver publicado e tiver variação ativa com preço (o preço é editado no painel, como qualquer produto).
--   4. order_private_details.child_name: nome da criança para as etiquetas (opcional, até 60 caracteres). Fica na tabela
--      privada do pedido, entra na exportação LGPD e é apagado na anonimização.
--   5. Textos herdados no banco: coleção "premium" sem citar chuteira; exportação LGPD sem o nome da outra loja
--      (o painel preenche com o nome configurado).
-- Segura: não apaga produto, foto, preço nem pedido.
begin;

-- 1. Departamentos e categorias ------------------------------------------------------------------------------------
alter table sports.categories drop constraint if exists categories_department_check;
delete from sports.categories c
 where c.department not in ('kits', 'complementos')
   and not exists (select 1 from sports.products p where p.category_id = c.id);
-- Os departamentos herdados continuam aceitos só para as migrações antigas poderem ser reaplicadas sem erro
-- (elas semeiam categorias de novo; vazias, não aparecem no menu). A loja só monta o menu com kits e complementos.
alter table sports.categories add constraint categories_department_check
  check (department in ('kits', 'complementos', 'chuteiras', 'bolas', 'bolsas', 'garrafas', 'acessorios', 'camisas'));
alter table sports.categories alter column department set default 'kits';

insert into sports.categories (slug, name, department, position, short_name, description) values
  ('kits-escolares', 'Kits escolares', 'kits', 10, 'Kits', null),
  ('complementos', 'Complementos', 'complementos', 20, null, null)
on conflict (slug) do nothing;

-- Funções herdadas que conferem o departamento escolhido no painel (campanhas, combos): passam a aceitar os da loja.
do $$
declare f record; def text;
begin
  for f in
    select p.oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname in ('public', 'sports') and p.prosrc like '%(''chuteiras'', ''bolas''%'
  loop
    def := pg_get_functiondef(f.oid);
    if position('''kits'', ''complementos'', ''chuteiras''' in def) = 0 then
      execute replace(def, '(''chuteiras'', ''bolas''', '(''kits'', ''complementos'', ''chuteiras'', ''bolas''');
    end if;
  end loop;
end $$;

-- 2. Séries (tamanhos do tipo de produto) --------------------------------------------------------------------------
create or replace function sports.tamanhos_da_categoria(p_categoria uuid)
returns text[] language sql stable set search_path = '' as $$
  select case
    when c.department = 'kits' then array['Educação Infantil', '1º ao 5º ano', '6º ao 9º ano']
    else array['Único'] end
  from sports.categories c where c.id = p_categoria
$$;

-- Ordem de exibição das séries (as demais variações vêm depois, em ordem alfabética).
create or replace function sports.ordem_serie(p_rotulo text)
returns integer language sql immutable set search_path = '' as $$
  select case p_rotulo when 'Educação Infantil' then 1 when '1º ao 5º ano' then 2 when '6º ao 9º ano' then 3 else 100 end
$$;

-- 3. Order bump (etiquetas) ----------------------------------------------------------------------------------------
alter table sports.products add column if not exists order_bump boolean not null default false;
create unique index if not exists products_um_order_bump on sports.products ((true)) where order_bump;

-- 4. Nome da criança no pedido -------------------------------------------------------------------------------------
alter table sports.order_private_details add column if not exists child_name text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'order_private_details_child_name_check') then
    alter table sports.order_private_details add constraint order_private_details_child_name_check
      check (child_name is null or char_length(child_name) between 1 and 60);
  end if;
end $$;

-- 5. Textos herdados -----------------------------------------------------------------------------------------------
update sports.collections set name = 'Seleção especial', description = 'Kits escolhidos a dedo pela equipe.'
 where slug = 'premium' and name = 'Chuteiras Premium';

-- LGPD (migração 048): sem o nome da outra loja; nome da criança no pedido do painel, na exportação e apagado na
-- anonimização.
do $$
declare def text;
begin
  if to_regprocedure('public.sc_dados_clientes(text, jsonb)') is null then return; end if;
  def := pg_get_functiondef('public.sc_dados_clientes(text, jsonb)'::regprocedure);
  if position('''nome_crianca''' in def) > 0 then return; end if;
  if position('''loja'', ''SportsChuteiras''' in def) = 0 or position('''complemento'', d.complement, ''bairro'', d.neighborhood, ''cidade'', d.city, ''uf'', d.state) end,
          ''itens''' in def) = 0 or position('complement = null, neighborhood' in def) = 0
     or position('''uf'', d.state))' in def) = 0 then
    raise exception 'sc_dados_clientes diferente do esperado (migração 048): revise a 063 antes de aplicar.';
  end if;
  def := replace(def, '''loja'', ''SportsChuteiras''', '''loja'', null::text');
  def := replace(def, '''complemento'', d.complement, ''bairro'', d.neighborhood, ''cidade'', d.city, ''uf'', d.state) end,
          ''itens''', '''complemento'', d.complement, ''bairro'', d.neighborhood, ''cidade'', d.city, ''uf'', d.state) end,
          ''nome_crianca'', d.child_name,
          ''itens''');
  def := replace(def, 'complement = null, neighborhood', 'complement = null, child_name = null, neighborhood');
  -- Tela Pedidos ("comprador"): o nome da criança aparece junto do contato, para as etiquetas.
  def := replace(def, '''uf'', d.state))', '''uf'', d.state), ''crianca'', d.child_name)');
  execute def;
end $$;

-- Painel → Produto → Publicação: liga ou desliga o order bump (um produto por vez). O checkout só mostra a caixa
-- quando esse produto está publicado e tem variante ativa com preço (server/loja-checkout.mjs, orderBump).
create or replace function public.sc_order_bump(acao text, produto text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  perfil text;
  v_produto uuid;
begin
  select role::text into perfil from sports.admins where active and subject_id = auth.uid();
  if perfil is null then raise insufficient_privilege; end if;
  if acao in ('ligar', 'desligar') then
    if perfil not in ('superadmin', 'store_admin', 'gerente') then raise insufficient_privilege; end if;
    select id into v_produto from sports.products where slug = produto;
    if v_produto is null then raise exception 'Produto não encontrado.'; end if;
    if acao = 'ligar' then
      update sports.products set order_bump = false where order_bump and id <> v_produto;
      update sports.products set order_bump = true where id = v_produto;
    else
      update sports.products set order_bump = false where id = v_produto;
    end if;
    insert into sports.admin_audit (actor_id, action, entity_id) values (auth.uid(), 'order_bump:' || acao, produto);
  elsif acao <> 'ver' then
    raise exception 'Ação inválida.';
  end if;
  return (select jsonb_build_object('produto', p.slug, 'nome', p.name, 'publicado', p.published_at is not null,
      'preco', (select min(c.unit_price_cents) from sports.checkout_catalog c where c.slug = p.slug))
    from sports.products p where p.order_bump);
end $$;
revoke all on function public.sc_order_bump(text, text) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on function public.sc_order_bump(text, text) from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then grant execute on function public.sc_order_bump(text, text) to authenticated; end if;
end $$;

commit;
