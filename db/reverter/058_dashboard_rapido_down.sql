-- Reverte a 058: apaga as funções e os índices do Dashboard rápido. Nenhum dado é afetado.
-- O painel volta sozinho às chamadas antigas (sc_painel, sc_relatorio, sc_relatorios, sc_leads e Pix avulso).
begin;
drop function if exists public.sc_dashboard(date, date, text);
drop function if exists sports.dashboard_periodo(date, date, text, boolean);
drop function if exists sports.dashboard_resultado(date, date);
drop index if exists sports.payments_pagos_em;
drop index if exists sports.orders_criados_em;
notify pgrst, 'reload schema';
commit;
