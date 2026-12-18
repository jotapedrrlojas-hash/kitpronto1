-- Desfaz a migração 053 (filas de pedidos). Apaga o histórico de consultas ao gateway e a data de aceite da RastroCode.
-- Pedidos, cobranças e envios continuam como estão.
drop function if exists public.sc_pedidos_fila(text, jsonb);
drop function if exists sports.fila_do_pedido(sports.orders);
drop table if exists sports.payment_checks;
alter table sports.shipments drop column if exists aceito_em;
notify pgrst, 'reload schema';
