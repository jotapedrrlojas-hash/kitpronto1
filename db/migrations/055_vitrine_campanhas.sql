-- Fase 9: vitrine separada da /oferta e custo por pedido pago nas campanhas.
-- Rodar uma vez no SQL Editor do Supabase, depois da 054 (pode repetir sem efeito colateral).
-- Reversível: db/reverter/055_vitrine_campanhas_down.sql. Não apaga nem muda dados.
--
-- * sc_home: igual à da 017 com a ação nova "publicar_parte" ({ partes: ['offer_page'] }): publica só os textos da
--   pré-página /oferta, sem levar junto as mudanças salvas da página inicial e dos banners.
-- * sc_custos_campanha: gasto por utm_campaign no período (TikTok sincronizado + gasto manual), para mostrar o custo
--   por pedido pago na tela Campanhas. Mesmas regras de ligação da 031 (ID da campanha ou nome igual ao identificador).
begin;

create or replace function public.sc_home(acao text, dados jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  perfil text;
  h sports.home_settings%rowtype;
begin
  select role::text into perfil from sports.admins where active and subject_id = auth.uid();
  if perfil is null or perfil not in ('superadmin', 'store_admin', 'gerente', 'marketing') then raise insufficient_privilege; end if;
  select * into h from sports.home_settings where singleton for update;
  if acao = 'obter' then
    return jsonb_build_object('publicado', h.published, 'rascunho', h.draft, 'revisao', h.revision, 'publicado_em', h.published_at,
      'previa', case when h.preview_expires_at > now() then h.preview_token end);
  end if;
  if coalesce((dados->>'revisao')::integer, -1) <> h.revision then raise exception 'A página inicial foi alterada por outra pessoa. Recarregue.'; end if;
  if acao = 'salvar_rascunho' then
    if jsonb_typeof(dados->'config') <> 'object' then raise exception 'Configuração inválida.'; end if;
    if jsonb_array_length(coalesce(dados->'config'->'banners', '[]')) > 4 then raise exception 'No máximo 4 banners.'; end if;
    update sports.home_settings set draft = dados->'config', revision = revision + 1, preview_token = gen_random_uuid(),
      preview_expires_at = now() + interval '2 hours', updated_at = now(), updated_by = auth.uid() where singleton returning * into h;
  elsif acao = 'publicar' then
    update sports.home_settings set published = draft, published_at = now(), revision = revision + 1, updated_at = now(), updated_by = auth.uid()
      where singleton returning * into h;
  elsif acao = 'publicar_parte' then
    -- Publica só as partes pedidas (hoje: a pré-página /oferta). O resto do rascunho continua esperando.
    if jsonb_typeof(dados->'partes') is distinct from 'array' or jsonb_array_length(dados->'partes') = 0
       or exists (select 1 from jsonb_array_elements_text(dados->'partes') k where k not in ('offer_page')) then
      raise exception 'Parte inválida.';
    end if;
    update sports.home_settings set
      published = (coalesce(published, '{}') - array(select jsonb_array_elements_text(dados->'partes')))
                  || coalesce((select jsonb_object_agg(k, draft->k) from jsonb_array_elements_text(dados->'partes') k where coalesce(draft, '{}') ? k), '{}'),
      published_at = now(), revision = revision + 1, updated_at = now(), updated_by = auth.uid()
      where singleton returning * into h;
  elsif acao = 'descartar' then
    update sports.home_settings set draft = published, revision = revision + 1, preview_token = null, updated_at = now(), updated_by = auth.uid()
      where singleton returning * into h;
  else
    raise exception 'Ação inválida.';
  end if;
  insert into sports.admin_audit(actor_id, action, entity_id) values (auth.uid(), 'home.' || acao, h.revision::text);
  return jsonb_build_object('revisao', h.revision, 'previa', h.preview_token);
end $$;
revoke all on function public.sc_home(text, jsonb) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on function public.sc_home(text, jsonb) from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then grant execute on function public.sc_home(text, jsonb) to authenticated; end if;
end $$;

create or replace function public.sc_custos_campanha(dados jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  perfil text;
  dias integer := coalesce(nullif(dados->>'dias', '')::integer, 30);
  hoje date := (now() at time zone 'America/Sao_Paulo')::date;
  inicio date;
begin
  select role::text into perfil from sports.admins where active and subject_id = auth.uid();
  if perfil is null or perfil not in ('superadmin', 'store_admin', 'gerente', 'marketing') then raise insufficient_privilege; end if;
  if dias not between 1 and 400 then raise exception 'Período inválido.'; end if;
  inicio := hoje - (dias - 1);
  return (
    with tiktok as (
      select d.campanha_id, max(d.campanha_nome) nome, sum(d.gasto_centavos)::bigint gasto
      from sports.ads_campanhas_dia d where d.plataforma = 'tiktok' and d.dia between inicio and hoje group by d.campanha_id
    ), ligado as (
      -- Cada campanha do TikTok vai para um identificador: o da campanha cadastrada com o mesmo ID ou, sem isso, o nome.
      select coalesce(
               (select c.utm_campaign from sports.campanhas c where c.ads_campanha_id = t.campanha_id and c.utm_campaign is not null limit 1),
               trim(both '-' from regexp_replace(translate(lower(coalesce(t.nome, '')), 'áàâãäåéèêëíìîïóòôõöúùûüçñ', 'aaaaaaeeeeiiiiooooouuuucn'), '[^a-z0-9]+', '-', 'g'))
             ) utm, t.gasto
      from tiktok t
    ), manual as (
      select g.campanha utm, sum(g.valor_cents)::bigint gasto from sports.ads_gastos_manuais g where g.dia between inicio and hoje group by g.campanha
    ), juntos as (
      select utm, sum(gasto) filter (where fonte = 'tiktok')::bigint tiktok, sum(gasto) filter (where fonte = 'manual')::bigint manual
      from (select utm, gasto, 'tiktok' fonte from ligado where utm <> '' union all select utm, gasto, 'manual' from manual) x group by utm
    )
    select jsonb_build_object('dias', dias, 'inicio', inicio, 'fim', hoje,
      'custos', coalesce(jsonb_object_agg(utm, jsonb_build_object('tiktok', coalesce(tiktok, 0), 'manual', coalesce(manual, 0), 'total', coalesce(tiktok, 0) + coalesce(manual, 0))), '{}'))
    from juntos
  );
end $$;
revoke all on function public.sc_custos_campanha(jsonb) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on function public.sc_custos_campanha(jsonb) from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then grant execute on function public.sc_custos_campanha(jsonb) to authenticated; end if;
end $$;

notify pgrst, 'reload schema';
commit;
