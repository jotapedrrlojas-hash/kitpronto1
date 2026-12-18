-- Fase 2 (login e controle de acesso).
-- Rodar uma vez no SQL Editor do Supabase (pode repetir sem efeito colateral). Para desfazer: db/reverter/049_seguranca_acesso_down.sql.
--
-- 1. 2FA (app autenticador, MFA do Supabase Auth): o superadmin escolhe em Configurações → Segurança quais perfis
--    precisam do código. Começa VAZIO: nada muda até alguém ligar a regra. Com a regra ligada, toda chamada do painel
--    ao banco (PostgREST, via db_pre_request), os envios de imagem e as rotas /api/painel da loja exigem sessão com 2FA (aal2).
-- 2. Acessos ao painel: registro de cada entrada (aparelho e IP parcial), para o aviso de login em aparelho novo.
-- 3. Auditoria com antes e depois: preço, promoção, estoque, publicação de produto, situação de pedido e cupons,
--    sempre que a alteração vem de alguém do painel. As vendas da loja (estoque baixado no checkout) não entram.
begin;

-- =============================================================== 2FA
create table if not exists sports.seguranca_config (
  singleton boolean primary key default true check (singleton),
  exigir_2fa_perfis text[] not null default '{}',
  atualizado_em timestamptz not null default now(),
  atualizado_por uuid references sports.admins(subject_id) on delete set null
);
insert into sports.seguranca_config (singleton) values (true) on conflict do nothing;
alter table sports.seguranca_config enable row level security;
revoke all on sports.seguranca_config from public, anon, authenticated;

-- Nível da sessão (aal1 = só senha; aal2 = senha + código do app), lido do token que o PostgREST e o Storage repassam.
create or replace function sports.jwt_aal() returns text language sql stable set search_path = '' as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'aal', 'aal1')
$$;

-- true quando quem chama é um admin cujo perfil exige 2FA e a sessão ainda não passou pelo código.
create or replace function sports.mfa_pendente() returns boolean language sql stable security definer set search_path = '' as $$
  select sports.jwt_aal() <> 'aal2' and exists (
    select 1 from sports.admins a join sports.seguranca_config c on c.singleton
    where a.subject_id = auth.uid() and a.active and a.role::text = any (c.exigir_2fa_perfis))
$$;
revoke all on function sports.mfa_pendente() from public, anon;
grant execute on function sports.mfa_pendente() to authenticated;
grant usage on schema sports to authenticated;

-- Roda antes de cada chamada ao PostgREST (painel). Só sc_minha_seguranca passa sem o 2FA (o painel precisa saber o que pedir).
create or replace function public.sc_pre_request() returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if coalesce(current_setting('request.path', true), '') like '%/rpc/sc_minha_seguranca' then return; end if;
  if sports.mfa_pendente() then
    raise exception using errcode = 'P0001', message = 'MFA_NECESSARIO', hint = 'Confirme o código do app autenticador para continuar.';
  end if;
end $$;
revoke all on function public.sc_pre_request() from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    grant execute on function public.sc_pre_request() to anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticator') then
    execute $q$alter role authenticator set pgrst.db_pre_request to 'public.sc_pre_request'$q$;
  end if;
end $$;

-- Envio de imagens pelo Storage: mesma exigência.
create or replace function public.sc_pode_enviar_vitrine() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from sports.admins a where a.subject_id = auth.uid() and a.active
                 and a.role::text in ('superadmin', 'store_admin', 'gerente', 'marketing', 'atendimento'))
    and not sports.mfa_pendente();
$$;

create or replace function public.sc_pode_editar_fotos() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from sports.admins a where a.subject_id = auth.uid() and a.active
                 and a.role::text in ('superadmin', 'store_admin', 'gerente', 'estoque', 'marketing'))
    and not sports.mfa_pendente();
$$;

-- Situação de segurança de quem está logado (liberada mesmo sem o 2FA).
create or replace function public.sc_minha_seguranca() returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare perfil text; regra text[];
begin
  select role::text into perfil from sports.admins where active and subject_id = auth.uid();
  if perfil is null then raise insufficient_privilege; end if;
  select exigir_2fa_perfis into regra from sports.seguranca_config where singleton;
  return jsonb_build_object('perfil', perfil, 'exige_2fa', perfil = any (coalesce(regra, '{}')), 'aal', sports.jwt_aal(),
    'regra', case when perfil = 'superadmin' then to_jsonb(coalesce(regra, '{}')) end);
end $$;
revoke all on function public.sc_minha_seguranca() from public, anon;
grant execute on function public.sc_minha_seguranca() to authenticated;

-- E-mail de login de um admin (auth.users só existe no Supabase).
create or replace function sports.email_admin(id uuid) returns text language plpgsql stable security definer set search_path = '' as $$
declare e text;
begin
  if to_regclass('auth.users') is null then return null; end if;
  execute 'select email from auth.users where id = $1' into e using id;
  return e;
end $$;
revoke all on function sports.email_admin(uuid) from public, anon, authenticated;

-- =============================================================== ACESSOS AO PAINEL (gravados pelo servidor da loja)
create table if not exists sports.admin_acessos (
  id bigint generated always as identity primary key,
  admin_id uuid not null references sports.admins(subject_id) on delete cascade,
  aparelho text not null check (length(aparelho) between 1 and 80),
  aparelho_hash text not null check (aparelho_hash ~ '^[0-9a-f]{40}$'),
  ip_parcial text check (ip_parcial is null or length(ip_parcial) <= 60),
  novo boolean not null default false,
  com_2fa boolean not null default false,
  criado_em timestamptz not null default now()
);
create index if not exists admin_acessos_admin on sports.admin_acessos (admin_id, criado_em desc);
alter table sports.admin_acessos enable row level security;
revoke all on sports.admin_acessos from public, anon, authenticated;

create or replace function public.sc_seguranca(acao text, dados jsonb default '{}') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  perfil text;
  r jsonb;
  perfis text[];
  validos constant text[] := array['superadmin', 'store_admin', 'gerente', 'financeiro', 'marketing', 'atendimento', 'estoque'];
begin
  select role::text into perfil from sports.admins where active and subject_id = auth.uid();
  if perfil is null then raise insufficient_privilege; end if;
  if acao = 'acessos' then
    select coalesce(jsonb_agg(to_jsonb(t)), '[]') into r from (
      select x.id, x.admin_id = auth.uid() meu, sports.email_admin(x.admin_id) email, a.role::text perfil, x.aparelho, x.ip_parcial ip,
             x.novo, x.com_2fa, x.criado_em criado
      from sports.admin_acessos x join sports.admins a on a.subject_id = x.admin_id
      where x.admin_id = auth.uid() or perfil = 'superadmin'
      order by x.criado_em desc limit 50) t;
    return r;
  elsif acao = 'salvar_regra' then
    if perfil <> 'superadmin' then raise insufficient_privilege; end if;
    if sports.jwt_aal() <> 'aal2' then raise exception 'Ative e confirme o seu 2FA antes de exigir dos outros.'; end if;
    select coalesce(array_agg(distinct x), '{}') into perfis from jsonb_array_elements_text(coalesce(dados->'perfis', '[]')) x;
    if exists (select 1 from unnest(perfis) p where p <> all (validos)) then raise exception 'Perfil inválido.'; end if;
    update sports.seguranca_config set exigir_2fa_perfis = perfis, atualizado_em = now(), atualizado_por = auth.uid() where singleton;
    insert into sports.admin_audit (actor_id, action, depois) values (auth.uid(), 'seguranca.exigir_2fa', jsonb_build_object('perfis', perfis));
    return jsonb_build_object('perfis', perfis);
  end if;
  raise exception 'Ação inválida.';
end $$;

-- =============================================================== AUDITORIA COM ANTES E DEPOIS
alter table sports.admin_audit add column if not exists antes jsonb;
alter table sports.admin_audit add column if not exists depois jsonb;
create index if not exists admin_audit_ator_data on sports.admin_audit (actor_id, created_at desc);

-- Gatilho genérico: grava só as colunas vigiadas (argumentos do gatilho) que mudaram, e só quando quem mudou é do painel.
create or replace function sports.auditar_alteracao() returns trigger language plpgsql security definer set search_path = '' as $$
declare
  ator uuid := auth.uid();
  velho jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  novo jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  antes jsonb := '{}';
  depois jsonb := '{}';
  c text;
begin
  if ator is null or not exists (select 1 from sports.admins where subject_id = ator) then return null; end if;
  foreach c in array tg_argv loop
    if (velho->c) is distinct from (novo->c) then
      antes := antes || jsonb_build_object(c, velho->c);
      depois := depois || jsonb_build_object(c, novo->c);
    end if;
  end loop;
  if tg_op = 'UPDATE' and depois = '{}' then return null; end if;
  insert into sports.admin_audit (actor_id, action, entity_id, antes, depois)
  values (ator, tg_table_name || '.' || lower(tg_op),
    coalesce(novo, velho)->>(case tg_table_name when 'inventory' then 'variant_id' else 'id' end),
    case when tg_op = 'INSERT' then null else antes end, case when tg_op = 'DELETE' then null else depois end);
  return null;
end $$;
revoke all on function sports.auditar_alteracao() from public, anon, authenticated;

drop trigger if exists auditar on sports.variants;
create trigger auditar after insert or update or delete on sports.variants for each row
  execute function sports.auditar_alteracao('price_cents', 'sale_price_cents', 'active', 'unlimited_stock', 'sku');
drop trigger if exists auditar on sports.inventory;
create trigger auditar after insert or update on sports.inventory for each row
  execute function sports.auditar_alteracao('on_hand', 'low_threshold');
drop trigger if exists auditar on sports.products;
create trigger auditar after insert or update or delete on sports.products for each row
  execute function sports.auditar_alteracao('name', 'slug', 'published_at', 'category_id');
drop trigger if exists auditar on sports.orders;
create trigger auditar after update or delete on sports.orders for each row
  execute function sports.auditar_alteracao('status');
do $$ begin
  if to_regclass('sports.coupons') is not null then
    drop trigger if exists auditar on sports.coupons;
    create trigger auditar after insert or update or delete on sports.coupons for each row
      execute function sports.auditar_alteracao('code', 'kind', 'value', 'min_subtotal_cents', 'starts_at', 'ends_at', 'max_uses', 'active');
  end if;
end $$;

-- Tela Auditoria: filtros por pessoa, tipo de ação e período; e-mail de quem fez e o que mudou.
create or replace function public.sc_auditoria(dados jsonb default '{}') returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  pagina integer := greatest(coalesce(nullif(dados->>'pagina', '')::integer, 0), 0);
  pessoa uuid := nullif(dados->>'pessoa', '')::uuid;
  tipo text := left(coalesce(dados->>'tipo', ''), 40);
  de date := nullif(dados->>'de', '')::date;
  ate date := nullif(dados->>'ate', '')::date;
  r jsonb;
begin
  if not exists (select 1 from sports.admins where active and subject_id = auth.uid() and role::text = 'superadmin') then raise insufficient_privilege; end if;
  if pagina > 9999 then raise exception 'Página inválida.'; end if;
  select coalesce(jsonb_agg(to_jsonb(t)), '[]') into r from (
    select a.id, a.action acao, a.entity_id registro, a.actor_id responsavel, sports.email_admin(a.actor_id) email, a.created_at data,
      a.antes, a.depois,
      case
        when a.action like 'variants.%' or a.action like 'inventory.%' then (select v.sku from sports.variants v where v.id::text = a.entity_id)
        when a.action like 'products.%' then (select p.name from sports.products p where p.id::text = a.entity_id)
        when a.action like 'orders.%' then (select '#' || o.order_number from sports.orders o where o.id::text = a.entity_id)
        when a.action like 'coupons.%' then (select c.code from sports.coupons c where c.id::text = a.entity_id)
      end descricao
    from sports.admin_audit a
    where (pessoa is null or a.actor_id = pessoa)
      and (tipo = '' or a.action like tipo || '%')
      and (de is null or a.created_at >= (de::timestamp at time zone 'America/Sao_Paulo'))
      and (ate is null or a.created_at < ((ate + 1)::timestamp at time zone 'America/Sao_Paulo'))
    order by a.id desc limit 50 offset pagina * 50) t;
  return jsonb_build_object('linhas', r, 'pessoas', (select coalesce(jsonb_agg(jsonb_build_object('id', s.subject_id,
    'email', sports.email_admin(s.subject_id), 'perfil', s.role) order by s.created_at), '[]') from sports.admins s));
end $$;

do $$ begin
  revoke all on function public.sc_seguranca(text, jsonb), public.sc_auditoria(jsonb) from public;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public.sc_seguranca(text, jsonb), public.sc_auditoria(jsonb) from anon;
    grant execute on function public.sc_seguranca(text, jsonb), public.sc_auditoria(jsonb) to authenticated;
  end if;
end $$;

notify pgrst, 'reload schema';
notify pgrst, 'reload config';
commit;
