-- Desfaz a migração 051 (relatórios gerenciais). Só apaga as duas funções: nenhum dado é tocado.
drop function if exists public.sc_relatorios(text, jsonb);
drop function if exists sports.relatorio_gasto_anuncios(date, date);
notify pgrst, 'reload schema';
