-- API de Conversões da Meta (server/meta-conversoes.mjs). Rodar uma vez no SQL Editor do Supabase (pode repetir).
-- Aditiva: não mexe em pedidos existentes.
--
-- Guarda, só para quem aceitou medição/publicidade no aviso de cookies, os sinais do navegador no momento da compra
-- (cookies _fbp/_fbc da Meta, IP e navegador) até o pagamento ser confirmado e o evento "Purchase" ser enviado.
-- Depois do envio, esses campos são apagados; fica só a data do envio (evita mandar a mesma compra duas vezes).
-- Acesso só pelo servidor da loja; o painel e o navegador não leem esta tabela.
CREATE TABLE IF NOT EXISTS sports.order_meta_signals (
  order_id uuid PRIMARY KEY REFERENCES sports.orders ON DELETE CASCADE,
  fbp text CHECK (length(fbp) <= 200),
  fbc text CHECK (length(fbc) <= 320),
  client_ip text CHECK (length(client_ip) <= 64),
  user_agent text CHECK (length(user_agent) <= 500),
  source_url text CHECK (length(source_url) <= 500),
  purchase_sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON sports.order_meta_signals FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON sports.order_meta_signals FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON sports.order_meta_signals FROM authenticated; END IF;
END $$;
ALTER TABLE sports.order_meta_signals ENABLE ROW LEVEL SECURITY;
