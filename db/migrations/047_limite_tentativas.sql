-- Fase 1 (segurança): limite de tentativas compartilhado entre as instâncias do servidor (login, formulários,
-- checkout, rastreio, avaliações e webhooks). Antes, cada instância da Vercel contava sozinho, na memória.
-- Rodar uma vez no SQL Editor do Supabase (pode repetir sem efeito colateral). Aditiva: só cria uma tabela.
-- Para desfazer: db/reverter/047_limite_tentativas_down.sql. Sem esta tabela, o servidor continua contando na memória.
-- Nenhum IP é gravado: a chave é um hash (SHA-256) e o registro some depois que a janela vence.
begin;

create table if not exists sports.rate_limits (
  chave text primary key check (chave ~ '^[0-9a-f]{40}$'),
  hits integer not null default 1 check (hits >= 0),
  reset_em timestamptz not null
);
create index if not exists rate_limits_reset on sports.rate_limits (reset_em);
alter table sports.rate_limits enable row level security;
revoke all on sports.rate_limits from public, anon, authenticated;

commit;
