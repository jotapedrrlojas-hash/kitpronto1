-- Fase 1 (segurança): o Storage passa a recusar, no servidor, arquivos fora do formato e do tamanho esperados.
-- Antes, tipo e tamanho só eram conferidos no navegador do painel.
-- Rodar uma vez no SQL Editor do Supabase (pode repetir sem efeito colateral). Não apaga nenhum arquivo.
-- Para desfazer: db/reverter/045_upload_seguro_down.sql.
--
-- 1. Regras de envio do painel (perfis continuam os mesmos das migrações 022, 024 e 033), agora com extensão:
--    banners/, avaliacoes/ e fotos/ → jpg, jpeg, png, webp;  clientes/ → webp, mp4, mov.
-- 2. Bucket "produtos": limite de 50 MB por arquivo e lista de tipos aceitos (fotos e vídeos curtos).
--    Se você já tinha configurado uma lista de tipos no Supabase, ela é mantida.
--    A configuração anterior fica guardada em sports.storage_bucket_backup para a reversão.
begin;

create or replace function public.sc_extensao_arquivo(nome text) returns text
language sql immutable set search_path = '' as $$ select lower(substring(nome from '\.([A-Za-z0-9]+)$')) $$;
revoke all on function public.sc_extensao_arquivo(text) from public, anon;
grant execute on function public.sc_extensao_arquivo(text) to authenticated;

create table if not exists sports.storage_bucket_backup (
  bucket_id text primary key,
  file_size_limit bigint,
  allowed_mime_types text[],
  salvo_em timestamptz not null default now()
);
alter table sports.storage_bucket_backup enable row level security;
revoke all on sports.storage_bucket_backup from public, anon, authenticated;

do $$ begin
  if to_regclass('storage.objects') is not null then
    execute 'drop policy if exists sc_painel_upload_vitrine on storage.objects';
    execute $p$create policy sc_painel_upload_vitrine on storage.objects for insert to authenticated
      with check (bucket_id = 'produtos' and (storage.foldername(name))[1] in ('banners', 'avaliacoes')
        and public.sc_extensao_arquivo(name) in ('jpg', 'jpeg', 'png', 'webp')
        and public.sc_pode_enviar_vitrine())$p$;
    execute 'drop policy if exists sc_painel_upload_fotos on storage.objects';
    execute $p$create policy sc_painel_upload_fotos on storage.objects for insert to authenticated
      with check (bucket_id = 'produtos' and (storage.foldername(name))[1] = 'fotos'
        and public.sc_extensao_arquivo(name) in ('jpg', 'jpeg', 'png', 'webp')
        and public.sc_pode_editar_fotos())$p$;
    execute 'drop policy if exists sc_painel_upload_clientes on storage.objects';
    execute $p$create policy sc_painel_upload_clientes on storage.objects for insert to authenticated
      with check (bucket_id = 'produtos' and (storage.foldername(name))[1] = 'clientes'
        and public.sc_extensao_arquivo(name) in ('webp', 'mp4', 'mov')
        and public.sc_pode_enviar_vitrine())$p$;
  end if;
  if to_regclass('storage.buckets') is not null then
    -- Guarda só a primeira configuração vista (repetir a migração não sobrescreve o backup).
    insert into sports.storage_bucket_backup (bucket_id, file_size_limit, allowed_mime_types)
      select id, file_size_limit, allowed_mime_types from storage.buckets where id = 'produtos'
      on conflict (bucket_id) do nothing;
    update storage.buckets set
      file_size_limit = least(coalesce(file_size_limit, 52428800), 52428800),
      allowed_mime_types = coalesce(allowed_mime_types,
        array['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif', 'video/mp4', 'video/quicktime'])
    where id = 'produtos';
  end if;
end $$;

notify pgrst, 'reload schema';
commit;
