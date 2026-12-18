-- Recuperação por e-mail (Marketing → Leads): aceite de e-mail, descadastro, campanhas e registro dos envios pelo Gmail.
-- Rodar uma vez no SQL Editor do Supabase, DEPOIS das anteriores (pode repetir sem efeito colateral).
-- Aditiva: não altera leads, pedidos nem o checkout. Reversível: db/reverter/059_recuperacao_email_down.sql.
--
-- Regras:
-- * sports.email_aceites guarda a prova do aceite: e-mail, quando, onde (origem e página) e o TEXTO exato que a pessoa
--   marcou no formulário da loja. Só o servidor da loja grava, e só quando a própria pessoa envia o formulário.
--   leads.consentimento_em NÃO serve de prova: a importação (CSV do TikTok, planilhas) preenche esse campo com a data da
--   importação e o pop-up autoriza só o WhatsApp. Por isso nada é copiado dos leads antigos: eles ficam sem aceite.
-- * sports.email_descadastros: quem pediu para sair. Vale para sempre, mesmo que o lead seja apagado ou cadastrado de novo.
-- * sports.email_envios: um registro por destinatário. Na mesma campanha ninguém recebe duas vezes, e quem recebeu há
--   menos de 30 dias fica de fora de outra campanha. Envio sem resposta do Gmail ("incerto") conta como enviado.
-- * O token do Gmail fica cifrado (AES-256-GCM, chave só no servidor da loja). O painel não lê nenhuma destas tabelas.
begin;

create table if not exists sports.email_aceites (
  id bigint generated always as identity primary key,
  email text not null check (length(email) <= 254 and email = lower(email)),
  lead_id bigint references sports.leads(id) on delete cascade,
  aceito_em timestamptz not null default now(),
  origem text not null check (length(origem) between 1 and 40),
  pagina text check (pagina is null or length(pagina) <= 300),
  texto text not null check (length(texto) between 10 and 500)
);
create index if not exists email_aceites_email on sports.email_aceites (email, aceito_em desc);
create index if not exists email_aceites_lead on sports.email_aceites (lead_id);

create table if not exists sports.email_campanhas (
  id uuid primary key default gen_random_uuid(),
  assunto text not null check (length(assunto) between 3 and 120),
  mensagem text not null check (length(mensagem) between 10 and 4000),
  criado_por uuid not null,
  criado_em timestamptz not null default now()
);

create table if not exists sports.email_envios (
  id uuid primary key default gen_random_uuid(),
  tipo text not null check (tipo in ('campanha', 'teste')),
  campanha_id uuid references sports.email_campanhas(id) on delete cascade,
  email text check (email is null or length(email) <= 254), -- null: lead apagado (LGPD)
  lead_id bigint references sports.leads(id) on delete set null,
  situacao text not null default 'enviando' check (situacao in ('enviando', 'enviado', 'falhou', 'incerto')),
  codigo text check (codigo is null or length(codigo) <= 60),
  gmail_id text check (gmail_id is null or length(gmail_id) <= 100),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  criado_por uuid not null,
  criado_em timestamptz not null default now(),
  concluido_em timestamptz,
  check (tipo = 'teste' or campanha_id is not null)
);
-- A trava contra duplicidade: só uma tentativa que falhou de vez pode ser refeita.
create unique index if not exists email_envios_sem_duplicar on sports.email_envios (campanha_id, email)
  where tipo = 'campanha' and situacao <> 'falhou';
create index if not exists email_envios_email on sports.email_envios (email, criado_em desc);
create index if not exists email_envios_recentes on sports.email_envios (criado_em desc);

create table if not exists sports.email_descadastros (
  email text primary key check (length(email) <= 254 and email = lower(email)),
  descadastrado_em timestamptz not null default now(),
  origem text not null check (origem in ('link', 'um_clique', 'painel'))
);

-- Conexão com o Gmail (uma linha): token de atualização cifrado e o pedido de autorização em andamento.
create table if not exists sports.gmail_conexao (
  singleton boolean primary key default true check (singleton),
  token_cifrado text,
  situacao text not null default 'desconectado' check (situacao in ('desconectado', 'conectado', 'expirado')),
  conectado_em timestamptz,
  conectado_por uuid,
  estado_hash text,
  estado_expira timestamptz,
  estado_por uuid
);

do $$ declare t text; p text; begin
  foreach t in array array['email_aceites', 'email_campanhas', 'email_envios', 'email_descadastros', 'gmail_conexao'] loop
    execute format('alter table sports.%I enable row level security', t);
    execute format('revoke all on sports.%I from public', t);
    foreach p in array array['anon', 'authenticated'] loop
      if exists (select 1 from pg_roles where rolname = p) then execute format('revoke all on sports.%I from %I', t, p); end if;
    end loop;
  end loop;
end $$;

-- Lead apagado (pedido do titular ou anonimização): some o aceite e o e-mail dos envios. O descadastro continua.
create or replace function sports.email_lead_apagado() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update sports.email_envios e set email = null
    where e.lead_id = old.id or e.email = old.email
      or e.email in (select a.email from sports.email_aceites a where a.lead_id = old.id);
  delete from sports.email_aceites a where a.lead_id = old.id or a.email = old.email;
  return old;
end $$;
drop trigger if exists email_lead_apagado on sports.leads;
create trigger email_lead_apagado before delete on sports.leads for each row execute function sports.email_lead_apagado();

-- Celular só com DDD + número (o lead guarda com 55; o pedido, normalmente sem).
create or replace function sports.email_celular(t text) returns text language sql immutable set search_path = '' as $$
  select nullif(regexp_replace(regexp_replace(coalesce(t, ''), '\D', '', 'g'), '^55(\d{10,11})$', '\1'), '')
$$;

-- Contatos com e-mail e TODOS os motivos que impedem o envio (lista vazia = pode receber).
create or replace function sports.email_contatos(p_email text default null)
returns table (email text, lead_id bigint, nome text, origem text, criado_em timestamptz,
  aceite_em timestamptz, aceite_origem text, aceite_pagina text, aceite_texto text, motivos text[])
language sql stable security definer set search_path = '' as $$
  with pares as (
    select l.email, l.id from sports.leads l where l.email is not null and (p_email is null or l.email = p_email)
    union
    select a.email, a.lead_id from sports.email_aceites a where p_email is null or a.email = p_email
  ), base as (
    select p.email, max(p.id) filter (where l.email = p.email) dono, max(p.id) algum,
      bool_or(l.status = 'cliente') cliente, bool_or(l.status = 'descartado') descartado,
      array_remove(array_agg(sports.email_celular(l.whatsapp)), null) celulares
    from pares p left join sports.leads l on l.id = p.id group by p.email
  ), pedidos as (
    select o.id, o.customer_id from sports.orders o
    where o.status in ('confirmed', 'preparing', 'shipped', 'in_transit', 'delivered', 'refunded')
      or exists (select 1 from sports.payments g where g.order_id = o.id and (g.status in ('paid', 'refunded') or g.paid_at is not null))
  ), compradores as materialized (
    select lower(btrim(d.buyer_email)) email, sports.email_celular(d.buyer_phone) celular
      from pedidos o join sports.order_private_details d on d.order_id = o.id
    union select lower(btrim(c.email)), sports.email_celular(c.phone) from pedidos o join sports.customers c on c.id = o.customer_id
    union select lower(btrim(x.payer_email)), null from sports.pix_avulso x where x.status in ('paid', 'refunded') or x.paid_at is not null
  )
  select b.email, coalesce(b.dono, b.algum), l.nome, l.origem, l.criado_em, a.aceito_em, a.origem, a.pagina, a.texto,
    array_remove(array[
      case when a.id is null then 'sem_aceite' end,
      case when exists (select 1 from sports.email_descadastros s where s.email = b.email) then 'descadastrado' end,
      case when coalesce(b.cliente, false) or exists (select 1 from compradores c where c.email = b.email)
        or exists (select 1 from compradores c where c.celular = any (b.celulares)) then 'ja_comprou' end,
      case when coalesce(b.descartado, false) then 'descartado' end,
      case when b.email !~ '^[a-z0-9._%+-]{1,64}@([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,24}$' then 'email_invalido' end,
      case when exists (select 1 from sports.email_envios e where e.tipo = 'campanha' and e.email = b.email
        and e.situacao <> 'falhou' and e.criado_em > now() - interval '30 days') then 'ja_recebeu' end
    ], null)
  from base b
  left join sports.leads l on l.id = coalesce(b.dono, b.algum)
  left join lateral (select * from sports.email_aceites x where x.email = b.email order by x.aceito_em desc, x.id desc limit 1) a on true
$$;

-- Reserva o envio ANTES de chamar o Gmail. Confere de novo a elegibilidade e o limite de 24 h, um por vez (trava).
create or replace function sports.email_reservar(p_tipo text, p_campanha uuid, p_email text, p_token_hash text, p_ator uuid, p_limite integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare c record; v_id uuid;
begin
  perform pg_advisory_xact_lock(hashtext('sports.email_envios'));
  if (select count(*) from sports.email_envios where situacao <> 'falhou' and criado_em > now() - interval '24 hours') >= p_limite then
    return jsonb_build_object('motivo', 'limite_dia');
  end if;
  if p_tipo = 'campanha' then
    select * into c from sports.email_contatos(p_email);
    if not found then return jsonb_build_object('motivo', 'nao_encontrado'); end if;
    if cardinality(c.motivos) > 0 then return jsonb_build_object('motivo', c.motivos[1]); end if;
    if exists (select 1 from sports.email_envios where tipo = 'campanha' and campanha_id = p_campanha and email = p_email and situacao <> 'falhou') then
      return jsonb_build_object('motivo', 'ja_recebeu');
    end if;
    insert into sports.email_envios (tipo, campanha_id, email, lead_id, token_hash, criado_por)
      values ('campanha', p_campanha, p_email, c.lead_id, p_token_hash, p_ator) returning id into v_id;
    return jsonb_build_object('id', v_id, 'nome', c.nome, 'aceite_em', c.aceite_em);
  end if;
  insert into sports.email_envios (tipo, email, token_hash, criado_por) values ('teste', p_email, p_token_hash, p_ator) returning id into v_id;
  return jsonb_build_object('id', v_id);
end $$;

-- Descadastro pelo link do e-mail: 'ok', 'teste' (link de um e-mail de teste) ou 'invalido'.
create or replace function sports.email_descadastrar(p_token_hash text, p_origem text)
returns text language plpgsql security definer set search_path = '' as $$
declare e record;
begin
  select tipo, email into e from sports.email_envios where token_hash = p_token_hash;
  if not found then return 'invalido'; end if;
  if e.tipo = 'teste' then return 'teste'; end if;
  if e.email is not null then
    insert into sports.email_descadastros (email, origem) values (e.email, p_origem) on conflict (email) do nothing;
  end if;
  return 'ok';
end $$;

do $$ declare f text; p text; begin
  foreach f in array array['sports.email_lead_apagado()', 'sports.email_celular(text)', 'sports.email_contatos(text)',
    'sports.email_reservar(text, uuid, text, text, uuid, integer)', 'sports.email_descadastrar(text, text)'] loop
    execute 'revoke all on function ' || f || ' from public';
    foreach p in array array['anon', 'authenticated'] loop
      if exists (select 1 from pg_roles where rolname = p) then execute 'revoke all on function ' || f || ' from ' || p; end if;
    end loop;
  end loop;
end $$;

notify pgrst, 'reload schema';
commit;
