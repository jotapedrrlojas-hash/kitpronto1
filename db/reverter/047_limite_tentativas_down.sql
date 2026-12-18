-- Desfaz db/migrations/047_limite_tentativas.sql. O servidor volta a contar as tentativas na memória de cada instância.
begin;
drop table if exists sports.rate_limits;
commit;
