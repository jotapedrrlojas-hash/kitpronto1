-- Promoção principal (regra única): uma campanha do painel vira A promoção da loja. A home, a página do produto
-- e o carrinho mostram a mesma regra, escrita a partir dos campos da campanha (produtos participantes, quantidade
-- mínima, valor mínimo e brinde), e o carrinho diz quanto falta ("Falta 1 item para ganhar a Society").
-- Rodar uma vez no SQL Editor do Supabase, depois das migrações 001–042 (pode repetir sem efeito colateral).
--
-- O que muda:
--   1. sports.campaigns ganha "featured" (só uma campanha pode ser a principal) e "gift_label", o nome curto do
--      brinde na loja (ex.: "a Society"); sem nome curto, vale o nome do produto do brinde.
--   2. sports.public_campaign_promo: as duas informações das campanhas em vigor, para a loja.
--   3. sports.campaign_eval: o carrinho recebe o nome curto do brinde, qual é a principal e as metas (para a barra
--      de progresso). O cálculo do benefício NÃO muda: mesma regra no carrinho e no pedido.
--   4. public.sc_campanha: ações "principal", "principal_remover" e "rotulo"; "criar" aceita principal e nome
--      curto; o departamento Camisas (migração 042) passa a valer nas campanhas.
-- Segura: não apaga campanha, pedido nem brinde concedido.
begin;

-- 1. Colunas novas ------------------------------------------------------------------------------------------------
alter table sports.campaigns add column if not exists featured boolean not null default false;
alter table sports.campaigns add column if not exists gift_label text;
alter table sports.campaigns drop constraint if exists campaigns_gift_label_check;
alter table sports.campaigns add constraint campaigns_gift_label_check
  check (gift_label is null or (benefit = 'gift' and length(btrim(gift_label)) between 2 and 40));
create unique index if not exists campaigns_one_featured on sports.campaigns ((true)) where featured;

-- 2. Para a loja --------------------------------------------------------------------------------------------------
create or replace view sports.public_campaign_promo with (security_barrier = true) as
select c.id, c.featured, nullif(btrim(c.gift_label), '') as gift_label
from sports.campaigns c
where c.active and now() >= c.starts_at and now() < c.ends_at;
revoke all on sports.public_campaign_promo from public;

-- 3. Carrinho -----------------------------------------------------------------------------------------------------
create or replace function sports.campaign_eval(p_items jsonb) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  c sports.campaigns%rowtype;
  qty integer; sub bigint; total bigint; d integer;
  combo_qty integer; base bigint; ok boolean;
  best_d integer := 0; best jsonb := null;
  gifts jsonb := '[]'; hints jsonb := '[]';
  g record;
  gift_name text;
  skus text[];
begin
  if jsonb_typeof(p_items) is distinct from 'array' then return jsonb_build_object('subtotal_cents', 0, 'discount_cents', 0, 'gifts', '[]'::jsonb, 'hints', '[]'::jsonb); end if;
  select coalesce(sum((x->>'quantity')::bigint * (x->>'unit_price_cents')::bigint), 0), coalesce(array_agg(x->>'sku'), '{}')
    into total, skus from jsonb_array_elements(p_items) x;
  for c in select * from sports.campaigns k where k.active and now() >= k.starts_at and now() < k.ends_at order by k.featured desc, k.id loop
    select coalesce(sum((x->>'quantity')::integer), 0), coalesce(sum((x->>'quantity')::bigint * (x->>'unit_price_cents')::bigint), 0)
      into qty, sub
      from jsonb_array_elements(p_items) x where sports.campaign_matches(c, (x->>'product_id')::uuid);
    combo_qty := 1; base := sub;
    if c.combo_scope is not null then
      select coalesce(sum((x->>'quantity')::integer), 0) into combo_qty
        from jsonb_array_elements(p_items) x where sports.scope_matches(c.combo_scope, c.combo_value, (x->>'product_id')::uuid);
      select coalesce(sum((x->>'quantity')::bigint * (x->>'unit_price_cents')::bigint), 0) into base
        from jsonb_array_elements(p_items) x
        where sports.campaign_matches(c, (x->>'product_id')::uuid) or sports.scope_matches(c.combo_scope, c.combo_value, (x->>'product_id')::uuid);
    end if;
    gift_name := null;
    if c.benefit = 'gift' then
      select v.id, v.sku, p.name, p.slug, v.size_label, v.color_label,
             (select i.storage_key from sports.product_images i where i.product_id = p.id order by i.position limit 1) as storage_key
        into g from sports.variants v join sports.products p on p.id = v.product_id where v.id = c.gift_variant_id;
      if g.id is null or not sports.gift_available(g.id) or g.sku = any(skus) then continue; end if;
      gift_name := coalesce(nullif(btrim(c.gift_label), ''), g.name);
    end if;
    ok := qty >= c.min_quantity and sub >= c.min_subtotal_cents and qty > 0 and combo_qty > 0;
    if ok then
      if c.benefit = 'gift' then
        gifts := gifts || jsonb_build_array(jsonb_build_object('campaign_id', c.id, 'campaign', c.name, 'headline', c.headline,
          'variant_id', g.id, 'sku', g.sku, 'product_name', g.name, 'gift', gift_name, 'featured', c.featured, 'slug', g.slug, 'size', g.size_label, 'color', g.color_label, 'storage_key', g.storage_key));
      else
        d := case when c.benefit = 'percent' then (base * c.value / 100)::integer else least(c.value, base)::integer end;
        if d > best_d then best_d := d; best := jsonb_build_object('campaign_id', c.id, 'campaign', c.name, 'headline', c.headline); end if;
      end if;
    elsif qty > 0 or c.scope = 'all' or (c.combo_scope is not null and combo_qty > 0) then
      hints := hints || jsonb_build_array(jsonb_build_object('campaign_id', c.id, 'campaign', c.name, 'headline', c.headline, 'benefit', c.benefit,
        'missing_cents', greatest(c.min_subtotal_cents - sub, 0), 'missing_quantity', greatest(c.min_quantity - qty, 0),
        'missing_combo', case when c.combo_scope is not null and combo_qty = 0 then c.combo_label end,
        'gift', gift_name, 'featured', c.featured, 'min_quantity', c.min_quantity, 'min_subtotal_cents', c.min_subtotal_cents,
        'quantity', qty, 'subtotal_cents', sub));
    end if;
  end loop;
  best_d := least(best_d, greatest(total - 1, 0)::integer);
  return jsonb_build_object('subtotal_cents', total, 'discount_cents', best_d, 'discount', case when best_d > 0 then best end,
    'gifts', gifts, 'hints', hints);
end $$;
revoke all on function sports.campaign_eval(jsonb) from public;

-- 4. Painel -------------------------------------------------------------------------------------------------------
create or replace function public.sc_campanha(acao text, dados jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  perfil text;
  resultado jsonb;
  cid bigint := nullif(dados->>'id', '')::bigint;
  beneficio text := coalesce(dados->>'beneficio', '');
  escopo text := coalesce(dados->>'escopo', '');
  alvo text := nullif(btrim(coalesce(dados->>'alvo', '')), '');
  combo text := nullif(btrim(coalesce(dados->>'combo_escopo', '')), '');
  combo_alvo text := nullif(btrim(coalesce(dados->>'combo_alvo', '')), '');
  combo_nome text := nullif(btrim(coalesce(dados->>'combo_nome', '')), '');
  valor integer; minimo integer; qtd integer; inicio timestamptz; fim timestamptz;
  brinde uuid; slugs text[];
  rotulo text := nullif(btrim(coalesce(dados->>'brinde_rotulo', '')), '');
  principal boolean := coalesce((dados->>'principal')::boolean, false);
begin
  select role::text into perfil from sports.admins where active and subject_id = auth.uid();
  if perfil is null or perfil not in ('superadmin', 'store_admin', 'gerente', 'marketing') then raise insufficient_privilege; end if;
  if acao = 'listar' then
    select coalesce(jsonb_agg(to_jsonb(t) order by t.principal desc, t.inicio desc), '[]') into resultado from (
      select c.id, c.name nome, c.headline chamada, c.benefit beneficio, c.value valor, c.scope escopo, c.scope_value alvo, c.product_slugs produtos,
        c.min_quantity qtd_minima, c.min_subtotal_cents minimo, c.starts_at inicio, c.ends_at fim, c.active ativa,
        c.combo_scope combo_escopo, c.combo_value combo_alvo, c.combo_label combo_nome, c.featured principal, c.gift_label brinde_rotulo,
        case when not c.active then 'Desativada' when now() < c.starts_at then 'Agendada' when now() >= c.ends_at then 'Encerrada' else 'Em andamento' end situacao,
        gv.sku brinde_sku, gp.name brinde_nome, gv.size_label brinde_tamanho,
        case when gv.id is null then null when gv.unlimited_stock then -1 else coalesce(gi.on_hand - gi.reserved, 0) end brinde_disponivel,
        (select count(*) from sports.order_campaigns oc join sports.orders o on o.id = oc.order_id
          where oc.campaign_id = c.id and o.status in ('confirmed', 'preparing', 'shipped', 'in_transit', 'delivered'))::int pedidos_pagos,
        (select coalesce(sum(oc.discount_cents), 0) from sports.order_campaigns oc join sports.orders o on o.id = oc.order_id
          where oc.campaign_id = c.id and o.status in ('confirmed', 'preparing', 'shipped', 'in_transit', 'delivered'))::int desconto_concedido
      from sports.campaigns c left join sports.variants gv on gv.id = c.gift_variant_id
      left join sports.products gp on gp.id = gv.product_id left join sports.inventory gi on gi.variant_id = gv.id
      order by c.starts_at desc limit 200) t;
    return resultado;
  end if;
  if acao = 'brindes' then
    select coalesce(jsonb_agg(to_jsonb(t)), '[]') into resultado from (
      select v.sku, p.name nome, v.size_label tamanho, v.color_label cor, k.name categoria, (p.published_at is not null) publicado,
        case when v.unlimited_stock then -1 else coalesce(i.on_hand - i.reserved, 0) end disponivel
      from sports.variants v join sports.products p on p.id = v.product_id join sports.categories k on k.id = p.category_id
      left join sports.inventory i on i.variant_id = v.id
      where v.active and strpos(lower(p.name || ' ' || v.sku || ' ' || k.name), lower(left(btrim(coalesce(dados->>'busca', '')), 100))) > 0
      order by (k.department = 'chuteiras'), p.name, v.sku limit 40) t;
    return resultado;
  end if;
  if acao = 'criar' then
    if length(btrim(coalesce(dados->>'nome', ''))) not between 3 and 80 then raise exception 'Dê um nome à campanha (3 a 80 caracteres).'; end if;
    if length(coalesce(dados->>'chamada', '')) > 140 then raise exception 'Texto da loja: até 140 caracteres.'; end if;
    if beneficio not in ('gift', 'percent', 'fixed') then raise exception 'Escolha o benefício: brinde, desconto percentual ou desconto em reais.'; end if;
    if escopo not in ('all', 'department', 'category', 'collection', 'products') then raise exception 'Escolha em quais produtos a regra vale.'; end if;
    begin
      valor := nullif(dados->>'valor', '')::integer;
      minimo := coalesce(nullif(dados->>'minimo', ''), '0')::integer;
      qtd := coalesce(nullif(dados->>'qtd_minima', ''), '1')::integer;
      inicio := (dados->>'inicio')::timestamptz;
      fim := (dados->>'fim')::timestamptz;
    exception when others then raise exception 'Confira os números e as datas.';
    end;
    if inicio is null or fim is null or fim <= inicio then raise exception 'A data final precisa ser depois do início.'; end if;
    if qtd not between 1 and 99 or minimo < 0 then raise exception 'Quantidade mínima de 1 a 99 e valor mínimo não negativo.'; end if;
    if rotulo is not null and length(rotulo) not between 2 and 40 then raise exception 'Nome do brinde na loja: 2 a 40 caracteres (ex.: "a Society").'; end if;
    if beneficio = 'gift' then
      select v.id into brinde from sports.variants v where v.sku = dados->>'brinde_sku' and v.active;
      if brinde is null then raise exception 'Escolha o SKU do brinde (produto cadastrado e ativo).'; end if;
      valor := null;
    elsif beneficio = 'percent' and (valor is null or valor not between 1 and 90) then raise exception 'Desconto de 1 a 90 por cento.';
    elsif beneficio = 'fixed' and (valor is null or valor < 1 or minimo <= valor) then raise exception 'No desconto em reais, o valor mínimo da compra precisa ser maior que o desconto.';
    end if;
    if escopo = 'department' and alvo not in ('chuteiras', 'bolas', 'bolsas', 'garrafas', 'acessorios', 'camisas') then raise exception 'Departamento inválido.'; end if;
    if escopo = 'category' and not exists (select 1 from sports.categories where slug = alvo) then raise exception 'Categoria não encontrada.'; end if;
    if escopo = 'collection' and not exists (select 1 from sports.collections where slug = alvo and mode = 'manual') then
      raise exception 'Use uma coleção escolhida no painel (ex.: Premium).';
    end if;
    -- Combo (opcional): segundo grupo de produtos que precisa estar no carrinho.
    if combo is not null then
      if combo not in ('department', 'category', 'collection') then raise exception 'Combo: escolha um departamento, categoria ou coleção.'; end if;
      if combo = 'department' and combo_alvo not in ('chuteiras', 'bolas', 'bolsas', 'garrafas', 'acessorios', 'camisas') then raise exception 'Combo: departamento inválido.'; end if;
      if combo = 'category' and not exists (select 1 from sports.categories where slug = combo_alvo) then raise exception 'Combo: categoria não encontrada.'; end if;
      if combo = 'collection' and not exists (select 1 from sports.collections where slug = combo_alvo and mode = 'manual') then raise exception 'Combo: coleção não encontrada.'; end if;
      if combo_nome is null or length(combo_nome) not between 2 and 40 then raise exception 'Combo: diga como o item aparece para o cliente (ex.: "uma garrafa").'; end if;
      if combo = escopo and combo_alvo is not distinct from alvo then raise exception 'O combo precisa ser um grupo diferente do principal.'; end if;
    else
      combo_alvo := null; combo_nome := null;
    end if;
    select coalesce(array_agg(distinct btrim(x)), '{}') into slugs from jsonb_array_elements_text(coalesce(dados->'produtos', '[]'::jsonb)) x where btrim(x) <> '';
    if escopo = 'products' then
      if cardinality(slugs) = 0 then raise exception 'Informe ao menos um produto.'; end if;
      if exists (select 1 from unnest(slugs) s where not exists (select 1 from sports.products p where p.slug = s)) then raise exception 'Algum identificador de produto não existe. Confira a lista.'; end if;
    else
      slugs := '{}';
    end if;
    -- Promoção principal: uma só por vez (a anterior deixa de ser).
    if principal then update sports.campaigns set featured = false where featured; end if;
    insert into sports.campaigns (featured, gift_label, name, headline, benefit, value, gift_variant_id, scope, scope_value, product_slugs, min_quantity, min_subtotal_cents, starts_at, ends_at, created_by,
        combo_scope, combo_value, combo_label)
      values (principal, case when beneficio = 'gift' then rotulo end, btrim(dados->>'nome'), btrim(coalesce(dados->>'chamada', '')), beneficio, valor, brinde, escopo,
              case when escopo in ('department', 'category', 'collection') then alvo end, slugs, qtd, minimo, inicio, fim, auth.uid(),
              combo, combo_alvo, combo_nome)
      returning id into cid;
  elsif acao = 'principal' then
    -- Torna esta a promoção principal (home, ficha e carrinho); a anterior deixa de ser.
    if rotulo is not null and length(rotulo) not between 2 and 40 then raise exception 'Nome do brinde na loja: 2 a 40 caracteres (ex.: "a Society").'; end if;
    if not exists (select 1 from sports.campaigns where id = cid) then raise exception 'Campanha não encontrada.'; end if;
    update sports.campaigns set featured = false where featured and id <> cid;
    update sports.campaigns set featured = true, gift_label = case when benefit = 'gift' then coalesce(rotulo, gift_label) end where id = cid;
  elsif acao = 'principal_remover' then
    update sports.campaigns set featured = false where id = cid;
    if not found then raise exception 'Campanha não encontrada.'; end if;
  elsif acao = 'rotulo' then
    if rotulo is not null and length(rotulo) not between 2 and 40 then raise exception 'Nome do brinde na loja: 2 a 40 caracteres (ex.: "a Society").'; end if;
    update sports.campaigns set gift_label = rotulo where id = cid and benefit = 'gift';
    if not found then raise exception 'Só campanhas de brinde têm nome do brinde.'; end if;
  elsif acao in ('ativar', 'desativar') then
    update sports.campaigns set active = (acao = 'ativar') where id = cid;
    if not found then raise exception 'Campanha não encontrada.'; end if;
  else
    raise exception 'Ação inválida.';
  end if;
  insert into sports.admin_audit(actor_id, action, entity_id) values (auth.uid(), 'campanha.' || acao, cid::text);
  return jsonb_build_object('id', cid);
end $$;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'sports_panel_local') then
    grant select on sports.public_campaign_promo to sports_panel_local;
  end if;
end $$;

commit;
