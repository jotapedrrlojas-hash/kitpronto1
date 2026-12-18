-- Reverte a 059: apaga os aceites de e-mail, os descadastros, as campanhas, o registro dos envios e a conexão com o Gmail.
-- ATENÇÃO: antes de rodar, exporte sports.email_aceites (prova do aceite) e sports.email_descadastros (quem pediu para sair
-- não pode voltar a receber). Os links de descadastro dos e-mails já enviados deixam de funcionar.
-- Leads, clientes e pedidos não são afetados. Para cortar o acesso ao Gmail: myaccount.google.com/permissions.
begin;
drop trigger if exists email_lead_apagado on sports.leads;
drop function if exists sports.email_lead_apagado();
drop function if exists sports.email_descadastrar(text, text);
drop function if exists sports.email_reservar(text, uuid, text, text, uuid, integer);
drop function if exists sports.email_contatos(text);
drop function if exists sports.email_celular(text);
drop table if exists sports.gmail_conexao;
drop table if exists sports.email_envios;
drop table if exists sports.email_campanhas;
drop table if exists sports.email_descadastros;
drop table if exists sports.email_aceites;
notify pgrst, 'reload schema';
commit;
