-- Reverte a 057: apaga a função do painel e a tabela de contatos de carrinho abandonado.
-- Atenção: os contatos guardados (nome, e-mail, celular e itens) são apagados. Pedidos não são afetados.
begin;
drop function if exists public.sc_recuperacao(text, jsonb);
drop table if exists sports.checkout_drafts;
notify pgrst, 'reload schema';
commit;
