-- Desfaz db/migrations/045_upload_seguro.sql: volta as regras de envio das migrações 022, 024 e 033
-- e a configuração do bucket "produtos" guardada antes da 045. Não apaga nenhum arquivo.
begin;

do $$ begin
  if to_regclass('storage.objects') is not null then
    execute 'drop policy if exists sc_painel_upload_vitrine on storage.objects';
    execute $p$create policy sc_painel_upload_vitrine on storage.objects for insert to authenticated
      with check (bucket_id = 'produtos' and (storage.foldername(name))[1] in ('banners', 'avaliacoes')
        and public.sc_pode_enviar_vitrine())$p$;
    execute 'drop policy if exists sc_painel_upload_fotos on storage.objects';
    execute $p$create policy sc_painel_upload_fotos on storage.objects for insert to authenticated
      with check (bucket_id = 'produtos' and (storage.foldername(name))[1] = 'fotos'
        and public.sc_pode_editar_fotos())$p$;
    execute 'drop policy if exists sc_painel_upload_clientes on storage.objects';
    execute $p$create policy sc_painel_upload_clientes on storage.objects for insert to authenticated
      with check (bucket_id = 'produtos' and (storage.foldername(name))[1] = 'clientes' and public.sc_pode_enviar_vitrine())$p$;
  end if;
  if to_regclass('storage.buckets') is not null and to_regclass('sports.storage_bucket_backup') is not null then
    update storage.buckets b set file_size_limit = k.file_size_limit, allowed_mime_types = k.allowed_mime_types
      from sports.storage_bucket_backup k where k.bucket_id = b.id and b.id = 'produtos';
  end if;
end $$;

drop table if exists sports.storage_bucket_backup;
drop function if exists public.sc_extensao_arquivo(text);

notify pgrst, 'reload schema';
commit;
