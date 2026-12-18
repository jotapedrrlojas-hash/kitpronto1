-- Fase 12: cupom com limite de usos POR CLIENTE (além do limite total) e "quem usou" no painel.
-- Rodar uma vez no SQL Editor do Supabase, depois da 055 (pode repetir sem efeito colateral).
-- Reversível: db/reverter/056_cupom_por_cliente_down.sql. Não apaga cupom, pedido nem histórico de uso.
--
-- * coupons.max_uses_per_customer: quantas vezes o MESMO cliente pode usar o cupom (vazio = sem limite, como hoje).
-- * O cliente é reconhecido pelo e-mail (sem +apelido; no Gmail, sem pontos), pelo celular (sem o 55) ou pelo CPF.
--   O CPF nunca é gravado aberto: o servidor manda só um HMAC dele (chave CPF_ENCRYPTION_KEY, que não está no banco).
--   Basta UMA dessas coincidir para contar como o mesmo cliente.
-- * Como o limite total, conta pedidos com cupom que não foram cancelados (Pix expirado devolve o uso).
-- * Usos antigos ganham as chaves pelo e-mail e celular do pedido (o CPF antigo não entra: o banco não tem a chave).
-- * sc_cupom: igual à da 015 com o limite por cliente em listar/criar, a ação "limite_cliente" (mudar o limite de
--   um cupom existente) e "usos" (pedidos que usaram o cupom, com o cliente mascarado e quem repetiu).
-- * As funções antigas de 2 argumentos continuam (servidor antigo segue funcionando, sem o limite por cliente).
begin;

alter table sports.coupons add column if not exists max_uses_per_customer integer;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'coupons_max_uses_per_customer_check') then
    alter table sports.coupons add constraint coupons_max_uses_per_customer_check check (max_uses_per_customer is null or max_uses_per_customer > 0);
  end if;
end $$;
alter table sports.coupon_redemptions add column if not exists buyer_keys text[] not null default '{}';
create index if not exists coupon_redemptions_buyer_keys on sports.coupon_redemptions using gin (buyer_keys);

-- Chaves de um cliente: e:<email normalizado>, t:<celular com DDD>, c:<hmac do CPF>.
create or replace function sports.chaves_cliente(p_email text, p_telefone text, p_cpf_hash text default null)
returns text[] language plpgsql immutable set search_path = '' as $$
declare
  e text := lower(btrim(coalesce(p_email, '')));
  usuario text; dominio text;
  t text := regexp_replace(coalesce(p_telefone, ''), '\D', '', 'g');
  chaves text[] := '{}';
begin
  if e ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    usuario := split_part(split_part(e, '@', 1), '+', 1);
    dominio := split_part(e, '@', 2);
    if dominio in ('gmail.com', 'googlemail.com') then usuario := replace(usuario, '.', ''); dominio := 'gmail.com'; end if;
    if usuario <> '' then chaves := chaves || ('e:' || usuario || '@' || dominio); end if;
  end if;
  if length(t) in (12, 13) and t like '55%' then t := substr(t, 3); end if;
  if length(t) in (10, 11) then chaves := chaves || ('t:' || t); end if;
  if coalesce(p_cpf_hash, '') ~ '^[0-9a-f]{32,64}$' then chaves := chaves || ('c:' || p_cpf_hash); end if;
  return chaves;
end $$;
revoke all on function sports.chaves_cliente(text, text, text) from public;

update sports.coupon_redemptions r set buyer_keys = sports.chaves_cliente(d.buyer_email, d.buyer_phone)
  from sports.order_private_details d where d.order_id = r.order_id and r.buyer_keys = '{}';

-- Mesmo resultado da versão de 2 argumentos + reason 'ja_usado' quando este cliente já chegou ao limite dele.
create or replace function sports.coupon_evaluate(p_code text, p_subtotal integer, p_chaves text[])
returns table(coupon_id bigint, code text, discount_cents integer, reason text, min_subtotal_cents integer)
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  e record;
  limite integer;
  usados integer;
begin
  select * into e from sports.coupon_evaluate(p_code, p_subtotal);
  if e.reason is null and e.coupon_id is not null and cardinality(coalesce(p_chaves, '{}')) > 0 then
    select c.max_uses_per_customer into limite from sports.coupons c where c.id = e.coupon_id;
    if limite is not null then
      select count(*) into usados from sports.coupon_redemptions r join sports.orders o on o.id = r.order_id
        where r.coupon_id = e.coupon_id and o.status <> 'cancelled' and r.buyer_keys && p_chaves;
      if usados >= limite then
        return query select e.coupon_id, e.code, 0, 'ja_usado'::text, e.min_subtotal_cents; return;
      end if;
    end if;
  end if;
  return query select e.coupon_id, e.code, e.discount_cents, e.reason, e.min_subtotal_cents;
end $$;
revoke all on function sports.coupon_evaluate(text, integer, text[]) from public;

-- Igual à da 020 (cupom soma com a campanha), conferindo o limite por cliente e guardando as chaves do comprador.
create or replace function sports.apply_order_coupon(p_order uuid, p_code text, p_chaves text[])
returns jsonb language plpgsql volatile security definer set search_path = pg_catalog, pg_temp as $$
declare
  o sports.orders%rowtype;
  previous sports.coupon_redemptions%rowtype;
  e record;
  campaign integer;
begin
  select * into o from sports.orders where id = p_order for update;
  if not found then
    raise exception using errcode = 'P0110', message = 'Pedido indisponível para cupom.';
  end if;
  select * into previous from sports.coupon_redemptions where order_id = p_order;
  if found then
    if (select c.code from sports.coupons c where c.id = previous.coupon_id) = upper(btrim(p_code)) then
      return jsonb_build_object('discount_cents', o.discount_cents, 'total_cents', o.total_cents, 'coupon_cents', previous.discount_cents);
    end if;
    raise exception using errcode = 'P0110', message = 'O pedido já tem outro cupom.';
  end if;
  if o.status <> 'awaiting_payment' then
    raise exception using errcode = 'P0110', message = 'Pedido indisponível para cupom.';
  end if;
  if exists (select 1 from sports.payments p where p.order_id = p_order and p.status in ('pending', 'paid', 'refunded')) then
    raise exception using errcode = 'P0110', message = 'O pedido já tem cobrança.';
  end if;
  campaign := coalesce((select r.campaign_discount_cents from sports.order_campaign_runs r where r.order_id = p_order), 0);
  if o.discount_cents <> campaign then
    raise exception using errcode = 'P0110', message = 'Pedido indisponível para cupom.';
  end if;
  -- Trava o cupom: limite total e por cliente valem mesmo com pedidos simultâneos.
  perform 1 from sports.coupons c where c.code = upper(btrim(coalesce(p_code, ''))) for update;
  select * into e from sports.coupon_evaluate(p_code, o.subtotal_cents - campaign, coalesce(p_chaves, '{}'));
  if e.reason is not null or e.discount_cents < 1 then
    raise exception using errcode = 'P0111', message = coalesce(e.reason, 'invalido');
  end if;
  update sports.orders set discount_cents = campaign + e.discount_cents where id = p_order returning * into o;
  insert into sports.coupon_redemptions(order_id, coupon_id, discount_cents, buyer_keys) values (p_order, e.coupon_id, e.discount_cents, coalesce(p_chaves, '{}'));
  return jsonb_build_object('discount_cents', o.discount_cents, 'total_cents', o.total_cents, 'coupon_cents', e.discount_cents);
end $$;
revoke all on function sports.apply_order_coupon(uuid, text, text[]) from public;

create or replace function public.sc_cupom(acao text, dados jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  perfil text;
  codigo text := upper(btrim(coalesce(dados->>'codigo', '')));
  tipo text := coalesce(dados->>'tipo', '');
  valor integer;
  minimo integer;
  limite integer;
  limite_cliente integer;
  inicio timestamptz;
  fim timestamptz;
  resultado jsonb;
  cupom bigint;
  ve_contato boolean;
begin
  select role::text into perfil from sports.admins where active and subject_id = auth.uid();
  if perfil is null or perfil not in ('superadmin', 'store_admin', 'gerente', 'marketing') then raise insufficient_privilege; end if;
  if acao = 'listar' then
    select coalesce(jsonb_agg(to_jsonb(l) order by l.criado desc), '[]') into resultado from (
      select c.code codigo, c.kind tipo, c.value valor, c.min_subtotal_cents minimo, c.starts_at inicio, c.ends_at fim,
             c.max_uses limite, c.max_uses_per_customer limite_cliente, c.active ativo, c.created_at criado,
             (select count(*) from sports.coupon_redemptions r join sports.orders o on o.id = r.order_id
               where r.coupon_id = c.id and o.status <> 'cancelled')::int usos,
             (select count(*) from sports.coupon_redemptions r join sports.orders o on o.id = r.order_id
               where r.coupon_id = c.id and o.status not in ('awaiting_payment', 'cancelled'))::int pagos
      from sports.coupons c order by c.created_at desc limit 200) l;
    return resultado;
  end if;
  if codigo !~ '^[A-Z0-9]{3,30}$' then raise exception 'Código: 3 a 30 letras ou números, sem espaços.'; end if;
  if acao = 'usos' then
    select id into cupom from sports.coupons where code = codigo;
    if cupom is null then raise exception 'Cupom não encontrado.'; end if;
    -- Contato completo só para quem administra; marketing vê mascarado (mesma regra da 048).
    ve_contato := perfil in ('superadmin', 'store_admin', 'gerente');
    select coalesce(jsonb_agg(to_jsonb(u) order by u.criado desc), '[]') into resultado from (
      select o.order_number::text numero, r.created_at criado, r.discount_cents desconto, o.status::text situacao,
             o.total_cents total, d.buyer_name cliente,
             case when ve_contato then d.buyer_email else sports.mascarar_email(d.buyer_email) end email,
             (select count(*) from sports.coupon_redemptions r2 join sports.orders o2 on o2.id = r2.order_id
               where r2.coupon_id = r.coupon_id and r2.order_id <> r.order_id and o2.status <> 'cancelled'
                 and r2.buyer_keys && r.buyer_keys and cardinality(r.buyer_keys) > 0)::int outros_usos
      from sports.coupon_redemptions r join sports.orders o on o.id = r.order_id
      left join sports.order_private_details d on d.order_id = r.order_id
      where r.coupon_id = cupom order by r.created_at desc limit 300) u;
    return resultado;
  end if;
  if acao = 'criar' then
    if tipo not in ('percent', 'fixed') then raise exception 'Escolha o tipo de desconto.'; end if;
    begin
      valor := (dados->>'valor')::integer;
      minimo := coalesce(nullif(dados->>'minimo', ''), '0')::integer;
      limite := nullif(dados->>'limite', '')::integer;
      limite_cliente := nullif(dados->>'limite_cliente', '')::integer;
      inicio := nullif(dados->>'inicio', '')::timestamptz;
      fim := nullif(dados->>'fim', '')::timestamptz;
    exception when others then raise exception 'Confira os números e as datas.';
    end;
    if valor is null or valor < 1 or (tipo = 'percent' and valor > 90) then raise exception 'Percentual de 1 a 90, ou valor maior que zero.'; end if;
    if tipo = 'fixed' and minimo <= valor then raise exception 'No desconto em reais, o pedido mínimo precisa ser maior que o desconto.'; end if;
    if minimo < 0 or (limite is not null and limite < 1) or (limite_cliente is not null and limite_cliente < 1) then raise exception 'Pedido mínimo e limites de uso não podem ser negativos.'; end if;
    if limite is not null and limite_cliente is not null and limite_cliente > limite then raise exception 'O limite por cliente não pode passar do limite total.'; end if;
    if fim is not null and fim <= coalesce(inicio, now()) then raise exception 'A data final precisa ser depois do início.'; end if;
    if exists (select 1 from sports.coupons where code = codigo) then raise exception 'Já existe um cupom com esse código.'; end if;
    insert into sports.coupons(code, kind, value, min_subtotal_cents, starts_at, ends_at, max_uses, max_uses_per_customer, created_by)
      values (codigo, tipo, valor, minimo, inicio, fim, limite, limite_cliente, auth.uid());
  elsif acao = 'limite_cliente' then
    begin limite_cliente := nullif(dados->>'limite_cliente', '')::integer;
    exception when others then raise exception 'Limite por cliente: um número a partir de 1, ou vazio para sem limite.'; end;
    if limite_cliente is not null and limite_cliente < 1 then raise exception 'Limite por cliente: um número a partir de 1, ou vazio para sem limite.'; end if;
    update sports.coupons set max_uses_per_customer = limite_cliente where code = codigo returning max_uses into limite;
    if not found then raise exception 'Cupom não encontrado.'; end if;
    if limite is not null and limite_cliente is not null and limite_cliente > limite then raise exception 'O limite por cliente não pode passar do limite total.'; end if;
  elsif acao in ('ativar', 'desativar') then
    update sports.coupons set active = (acao = 'ativar') where code = codigo;
    if not found then raise exception 'Cupom não encontrado.'; end if;
  else
    raise exception 'Ação inválida.';
  end if;
  insert into sports.admin_audit(actor_id, action, entity_id) values (auth.uid(), 'cupom.' || acao, codigo);
  return 'true'::jsonb;
end $$;
revoke all on function public.sc_cupom(text, jsonb) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public.sc_cupom(text, jsonb) from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant execute on function public.sc_cupom(text, jsonb) to authenticated;
  end if;
end $$;
notify pgrst, 'reload schema';
commit;
