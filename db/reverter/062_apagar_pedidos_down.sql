-- Reverte a 062: some a opção de apagar. Os pedidos já apagados não voltam; com registros guardados, para com erro.
begin;
do $$ begin
  if exists (select 1 from sports.pedidos_apagados) then
    raise exception 'Há registros em sports.pedidos_apagados. Exporte e remova antes de reverter a 062.';
  end if;
end $$;
drop function if exists public.sc_pedidos_apagar(text, jsonb);
drop function if exists sports.bloqueio_apagar_pedido(sports.orders);
drop table if exists sports.pedidos_apagados;
commit;
