-- Reverte a 061. Atenção: se já houver Pix registrado à mão, para com erro em vez de apagar dinheiro do faturamento.
begin;
do $$ begin
  if exists (select 1 from sports.pix_avulso where provider = 'manual') then
    raise exception 'Há Pix registrado à mão em sports.pix_avulso. Exporte e remova esses registros antes de reverter a 061.';
  end if;
end $$;
alter table sports.pix_avulso drop constraint if exists pix_avulso_manual;
alter table sports.pix_avulso alter column payer_email set not null;
alter table sports.pix_avulso drop column if exists received_key;
commit;
