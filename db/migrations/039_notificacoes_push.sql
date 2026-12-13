-- Notificações push do painel (celular e computador): venda paga, pagamento gerado, lead, avaliação e resumos do dia.
-- Rodar uma vez no SQL Editor do Supabase (pode repetir sem efeito colateral). Aditiva: não mexe em pedidos.
--
-- * sports.push_inscricoes: um aparelho (navegador) por linha, ligado ao admin que ativou. As chaves p256dh/auth
--   são as públicas do navegador (servem para criptografar a mensagem para aquele aparelho); não são senhas.
--   "tipos" = o que aquele aparelho quer receber. O servidor confere de novo o perfil do admin a cada envio.
-- * sports.push_envios: histórico das notificações (tela "Notificações" do painel) e trava contra repetição:
--   a mesma "chave" (ex.: venda:<pedido>, resumo:2026-12-13:manha) nunca é enviada duas vezes.
-- Acesso só pelo servidor da loja (rotas /api/painel/notificacoes); o painel não lê as tabelas direto.
CREATE TABLE IF NOT EXISTS sports.push_inscricoes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id uuid NOT NULL REFERENCES sports.admins(subject_id) ON DELETE CASCADE,
  endpoint text NOT NULL UNIQUE CHECK (endpoint ~ '^https://' AND length(endpoint) <= 1000),
  p256dh text NOT NULL CHECK (p256dh ~ '^[A-Za-z0-9_-]{80,100}$'),
  auth text NOT NULL CHECK (auth ~ '^[A-Za-z0-9_-]{16,32}$'),
  aparelho text CHECK (aparelho IS NULL OR length(aparelho) <= 80),
  tipos text[] NOT NULL DEFAULT '{}' CHECK (cardinality(tipos) <= 20),
  falhas integer NOT NULL DEFAULT 0 CHECK (falhas >= 0),
  ultimo_envio_em timestamptz,
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS push_inscricoes_admin ON sports.push_inscricoes (admin_id);

CREATE TABLE IF NOT EXISTS sports.push_envios (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tipo text NOT NULL CHECK (tipo ~ '^[a-z_]{2,30}$'),
  chave text UNIQUE CHECK (chave IS NULL OR length(chave) <= 120),
  titulo text NOT NULL CHECK (length(titulo) <= 200),
  corpo text NOT NULL CHECK (length(corpo) <= 1500),
  url text CHECK (url IS NULL OR (url ~ '^#/' AND length(url) <= 200)),
  enviados integer NOT NULL DEFAULT 0,
  falhas integer NOT NULL DEFAULT 0,
  criado_em timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS push_envios_recentes ON sports.push_envios (criado_em DESC);

ALTER TABLE sports.push_inscricoes ENABLE ROW LEVEL SECURITY;
ALTER TABLE sports.push_envios ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON sports.push_inscricoes FROM PUBLIC;
REVOKE ALL ON sports.push_envios FROM PUBLIC;
DO $$ BEGIN
  REVOKE ALL ON sports.push_inscricoes, sports.push_envios FROM anon, authenticated;
EXCEPTION WHEN undefined_object THEN NULL; END $$;
