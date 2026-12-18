-- Desfaz a 056 (cupom por cliente). Volta o sc_cupom da 015 e tira o limite por cliente.
-- Cupons e usos continuam; somem só a coluna do limite por cliente e as chaves de cliente dos usos.
begin;
drop function if exists sports.apply_order_coupon(uuid, text, text[]);
drop function if exists sports.coupon_evaluate(text, integer, text[]);
drop function if exists sports.chaves_cliente(text, text, text);
drop index if exists sports.coupon_redemptions_buyer_keys;
alter table sports.coupon_redemptions drop column if exists buyer_keys;
alter table sports.coupons drop constraint if exists coupons_max_uses_per_customer_check;
alter table sports.coupons drop column if exists max_uses_per_customer;

create or replace function public.sc_cupom(acao text, dados jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  perfil text;
  codigo text := upper(btrim(coalesce(dados->>'codigo', '')));
  tipo text := coalesce(dados->>'tipo', '');
  valor integer;
  minimo integer;
  limite integer;
  inicio timestamptz;
  fim timestamptz;
  resultado jsonb;
begin
  select role::text into perfil from sports.admins where active and subject_id = auth.uid();
  if perfil is null or perfil not in ('superadmin', 'store_admin', 'gerente', 'marketing') then raise insufficient_privilege; end if;
  if acao = 'listar' then
    select coalesce(jsonb_agg(to_jsonb(l) order by l.criado desc), '[]') into resultado from (
      select c.code codigo, c.kind tipo, c.value valor, c.min_subtotal_cents minimo, c.starts_at inicio, c.ends_at fim,
             c.max_uses limite, c.active ativo, c.created_at criado,
             (select count(*) from sports.coupon_redemptions r join sports.orders o on o.id = r.order_id
               where r.coupon_id = c.id and o.status <> 'cancelled')::int usos,
             (select count(*) from sports.coupon_redemptions r join sports.orders o on o.id = r.order_id
               where r.coupon_id = c.id and o.status not in ('awaiting_payment', 'cancelled'))::int pagos
      from sports.coupons c order by c.created_at desc limit 200) l;
    return resultado;
  end if;
  if codigo !~ '^[A-Z0-9]{3,30}$' then raise exception 'Código: 3 a 30 letras ou números, sem espaços.'; end if;
  if acao = 'criar' then
    if tipo not in ('percent', 'fixed') then raise exception 'Escolha o tipo de desconto.'; end if;
    begin
      valor := (dados->>'valor')::integer;
      minimo := coalesce(nullif(dados->>'minimo', ''), '0')::integer;
      limite := nullif(dados->>'limite', '')::integer;
      inicio := nullif(dados->>'inicio', '')::timestamptz;
      fim := nullif(dados->>'fim', '')::timestamptz;
    exception when others then raise exception 'Confira os números e as datas.';
    end;
    if valor is null or valor < 1 or (tipo = 'percent' and valor > 90) then raise exception 'Percentual de 1 a 90, ou valor maior que zero.'; end if;
    if tipo = 'fixed' and minimo <= valor then raise exception 'No desconto em reais, o pedido mínimo precisa ser maior que o desconto.'; end if;
    if minimo < 0 or (limite is not null and limite < 1) then raise exception 'Pedido mínimo e limite de usos não podem ser negativos.'; end if;
    if fim is not null and fim <= coalesce(inicio, now()) then raise exception 'A data final precisa ser depois do início.'; end if;
    if exists (select 1 from sports.coupons where code = codigo) then raise exception 'Já existe um cupom com esse código.'; end if;
    insert into sports.coupons(code, kind, value, min_subtotal_cents, starts_at, ends_at, max_uses, created_by)
      values (codigo, tipo, valor, minimo, inicio, fim, limite, auth.uid());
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
