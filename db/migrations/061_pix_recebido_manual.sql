-- Pix recebido por fora: registra no painel (Vendas → Gerar Pix) o Pix que o cliente pagou direto numa chave da loja
-- (e-mail, CPF, CNPJ, celular ou aleatória), sem cobrança gerada pelo painel.
-- Rodar uma vez no SQL Editor do Supabase (pode repetir). Depende só da 038. Aditiva: não muda cobranças nem pedidos.
--
-- O registro fica em sports.pix_avulso com provider 'manual' e situação 'paid', então entra no faturamento, no Dashboard
-- e nos relatórios como os outros Pix avulsos. É informado pela equipe: nenhum gateway confirma. Registro errado é
-- cancelado (status 'cancelled'), nunca apagado. Reversão: db/reverter/061_pix_recebido_manual_down.sql
begin;
alter table sports.pix_avulso add column if not exists received_key text;
alter table sports.pix_avulso alter column payer_email drop not null;
alter table sports.pix_avulso drop constraint if exists pix_avulso_manual;
-- Cobrança gerada continua exigindo e-mail; registro manual exige o tipo da chave e nunca tem order do Mercado Pago.
alter table sports.pix_avulso add constraint pix_avulso_manual check (
  case when provider = 'manual'
    then received_key is not null and received_key in ('email', 'cpf', 'cnpj', 'celular', 'aleatoria', 'outra')
         and provider_order_id is null and pix_code is null and paid_at is not null and status in ('paid', 'cancelled')
    else payer_email is not null and received_key is null end);
commit;
