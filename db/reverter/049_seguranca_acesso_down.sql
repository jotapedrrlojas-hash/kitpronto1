-- Desfaz db/migrations/049_seguranca_acesso.sql: tira a exigência de 2FA, o registro de acessos, os gatilhos
-- de auditoria e as telas novas. As linhas de auditoria já gravadas continuam (só as colunas antes/depois saem).
begin;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'authenticator') then
    execute 'alter role authenticator reset pgrst.db_pre_request';
  end if;
end $$;

create or replace function public.sc_pode_enviar_vitrine() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from sports.admins a where a.subject_id = auth.uid() and a.active
                 and a.role::text in ('superadmin', 'store_admin', 'gerente', 'marketing', 'atendimento'));
$$;

create or replace function public.sc_pode_editar_fotos() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from sports.admins a where a.subject_id = auth.uid() and a.active
                 and a.role::text in ('superadmin', 'store_admin', 'gerente', 'estoque', 'marketing'));
$$;

drop trigger if exists auditar on sports.variants;
drop trigger if exists auditar on sports.inventory;
drop trigger if exists auditar on sports.products;
drop trigger if exists auditar on sports.orders;
do $$ begin
  if to_regclass('sports.coupons') is not null then drop trigger if exists auditar on sports.coupons; end if;
end $$;
drop function if exists sports.auditar_alteracao();
drop function if exists public.sc_auditoria(jsonb);
drop function if exists public.sc_seguranca(text, jsonb);
drop function if exists public.sc_minha_seguranca();
drop function if exists public.sc_pre_request();
drop function if exists sports.mfa_pendente();
drop function if exists sports.jwt_aal();
drop function if exists sports.email_admin(uuid);
drop table if exists sports.admin_acessos;
drop table if exists sports.seguranca_config;
drop index if exists sports.admin_audit_ator_data;
alter table sports.admin_audit drop column if exists antes;
alter table sports.admin_audit drop column if exists depois;

notify pgrst, 'reload schema';
notify pgrst, 'reload config';
commit;
