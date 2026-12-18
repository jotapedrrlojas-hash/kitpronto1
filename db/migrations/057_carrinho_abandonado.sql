-- Fase 13: carrinho abandonado ANTES de criar o pedido, com consentimento do cliente.
-- Rodar uma vez no SQL Editor do Supabase, depois da 056 (pode repetir sem efeito colateral).
-- Reversível: db/reverter/057_carrinho_abandonado_down.sql (apaga só esta tabela de contatos e a função do painel).
--
-- * sports.checkout_drafts: um registro por navegador (scope_hash = SHA-256 do cookie de escopo; o cookie em si
--   nunca é gravado). Só existe quando o cliente MARCOU "pode me lembrar deste carrinho" na finalização.
--   Desmarcar apaga o registro. Guarda nome, e-mail, celular, os itens (para refazer o carrinho) e o subtotal.
-- * O servidor da loja grava direto (conexão do servidor); o navegador não tem acesso à tabela (RLS sem política).
-- * Ao criar o pedido, o servidor liga o pedido ao registro (order_id); o painel mostra "pedido criado" ou "pago".
-- * Retenção: registros com mais de 30 dias são apagados pelo próprio servidor a cada novo contato e pelo painel.
-- * public.sc_recuperacao(acao, dados) para o painel (mesmos perfis que veem "Pedidos não pagos"):
--     listar     {dias}  contatos do período, com situação (aberto, pedido criado, pago por outro pedido)
--     contatado  {id}    marca que alguém da loja chamou o cliente (com data e quem chamou)
--     descartar  {id}    apaga o contato (ex.: cliente pediu para não ser chamado)
begin;

create table if not exists sports.checkout_drafts (
  id uuid primary key default gen_random_uuid(),
  scope_hash text not null unique check (scope_hash ~ '^[0-9a-f]{64}$'),
  buyer_name text not null default '' check (length(buyer_name) <= 120),
  buyer_email text not null default '' check (length(buyer_email) <= 160),
  buyer_phone text not null check (buyer_phone ~ '^[0-9]{10,11}$'),
  cart text not null check (length(cart) between 1 and 2000),
  items jsonb not null default '[]',
  subtotal_cents integer not null check (subtotal_cents >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  contacted_at timestamptz,
  contacted_by uuid,
  order_id uuid references sports.orders(id) on delete set null
);
create index if not exists checkout_drafts_updated on sports.checkout_drafts (updated_at desc);
alter table sports.checkout_drafts enable row level security;
revoke all on sports.checkout_drafts from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on sports.checkout_drafts from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then revoke all on sports.checkout_drafts from authenticated; end if;
end $$;

create or replace function public.sc_recuperacao(acao text, dados jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  perfil text;
  dias integer := least(greatest(coalesce(nullif(dados->>'dias', '')::integer, 7), 1), 30);
  alvo uuid;
  r jsonb;
begin
  select role::text into perfil from sports.admins where active and subject_id = auth.uid();
  if perfil is null or perfil not in ('superadmin', 'store_admin', 'gerente', 'atendimento') then raise insufficient_privilege; end if;
  -- Retenção de 30 dias (vale também quando ninguém mais finaliza compra).
  delete from sports.checkout_drafts where updated_at < now() - interval '30 days';

  if acao = 'listar' then
    with base as (
      select d.*, o.order_number, o.status pedido_status,
        -- Pagou depois (este pedido ou outro com o mesmo e-mail ou celular): carrinho recuperado.
        exists (select 1 from sports.orders o2 join sports.order_private_details p on p.order_id = o2.id
                where o2.created_at >= d.created_at
                  and o2.status in ('confirmed', 'preparing', 'shipped', 'in_transit', 'delivered')
                  and (o2.id = d.order_id or (d.buyer_email <> '' and lower(p.buyer_email) = d.buyer_email)
                       or right(regexp_replace(p.buyer_phone, '\D', '', 'g'), 11) = d.buyer_phone)) pago,
        case when d.contacted_by is not null then sports.email_admin(d.contacted_by) end contatado_por
      from sports.checkout_drafts d left join sports.orders o on o.id = d.order_id
      where d.updated_at >= now() - make_interval(days => dias)
        -- Só depois de 20 min parado: quem ainda está preenchendo não aparece.
        and d.updated_at < now() - interval '20 minutes')
    select jsonb_build_object(
      'quantidade', (select count(*) from base),
      'valor', (select coalesce(sum(subtotal_cents), 0) from base where not pago),
      'recuperados', (select count(*) from base where pago),
      'valor_recuperado', (select coalesce(sum(subtotal_cents), 0) from base where pago),
      'contatados', (select count(*) from base where contacted_at is not null),
      'lista', coalesce((select jsonb_agg(jsonb_build_object(
          'id', b.id, 'criado', b.created_at, 'atualizado', b.updated_at, 'nome', b.buyer_name, 'email', b.buyer_email,
          'telefone', b.buyer_phone, 'itens', b.items, 'subtotal', b.subtotal_cents, 'contatado_em', b.contacted_at,
          'contatado_por', b.contatado_por, 'pedido', b.order_number,
          'situacao', case when b.pago then 'pago' when b.order_id is not null then 'pedido' else 'aberto' end)
          order by b.updated_at desc) from (select * from base order by updated_at desc limit 300) b), '[]')) into r;
    return r;
  end if;

  begin alvo := (dados->>'id')::uuid; exception when others then alvo := null; end;
  if alvo is null then raise exception 'Contato não encontrado.'; end if;
  if acao = 'contatado' then
    update sports.checkout_drafts set contacted_at = now(), contacted_by = auth.uid() where id = alvo;
  elsif acao = 'descartar' then
    delete from sports.checkout_drafts where id = alvo;
  else
    raise exception 'Ação desconhecida.';
  end if;
  if not found then raise exception 'Contato não encontrado (pode ter passado de 30 dias).'; end if;
  insert into sports.admin_audit(actor_id, action, entity_id) values (auth.uid(), 'recuperacao.' || acao, alvo::text);
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.sc_recuperacao(text, jsonb) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public.sc_recuperacao(text, jsonb) from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant execute on function public.sc_recuperacao(text, jsonb) to authenticated;
  end if;
end $$;
notify pgrst, 'reload schema';
commit;
