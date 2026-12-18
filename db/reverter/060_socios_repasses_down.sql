-- Reverte a 060: apaga a tela Sócios e repasses do banco.
-- Atenção: apaga sócios, percentuais, lançamentos, comprovantes e fechamentos. Exporte o extrato em CSV antes.
-- Pedidos, pagamentos, custos e a Auditoria não são afetados.
begin;
drop function if exists public.sc_socios(text, jsonb);
drop function if exists sports.socios_extrato(uuid);
drop function if exists sports.socios_resumo(date, boolean);
drop function if exists sports.socios_acerto();
drop function if exists sports.socios_dividir(bigint, bigint);
drop function if exists sports.socios_apurar(date);
drop function if exists sports.socios_itens(date);
drop function if exists sports.socios_reais(bigint);
drop table if exists sports.socios_fechamento_itens, sports.socios_fechamento_partes, sports.socios_fechamentos, sports.socios_meses,
  sports.socios_pix, sports.socios_comprovantes, sports.socios_lancamentos, sports.socios_divisao_itens, sports.socios_divisoes, sports.socios;
drop function if exists sports.socios_divisao_100();
drop function if exists sports.socios_imutavel();
notify pgrst, 'reload schema';
commit;
