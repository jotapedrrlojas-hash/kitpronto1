-- Desfaz a migração 052 (avaliações reais). Apaga: vínculos com produtos extras, pedidos de avaliação e sua configuração,
-- canal, destaque, ordem, resposta da loja e texto original. As avaliações em si continuam (com o texto atual).
drop function if exists public.sc_avaliacao_extra(text, jsonb);
drop function if exists sports.pedido_para_avaliar(uuid);
drop trigger if exists pedido_avaliacao on sports.orders;
drop function if exists sports.criar_pedido_avaliacao();
drop table if exists sports.review_requests;
drop table if exists sports.review_settings;
drop view if exists sports.public_reviews;
create view sports.public_reviews with (security_barrier = true) as
select r.id, p.slug, r.public_name, r.rating, r.title, r.comment, r.photo_keys, r.verified_purchase, r.reviewed_at
from sports.product_reviews r join sports.products p on p.id = r.product_id
where r.status = 'approved' and p.published_at is not null and p.published_at <= now();
revoke all on sports.public_reviews from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'sports_panel_local') then grant select on sports.public_reviews to sports_panel_local; end if;
end $$;
drop table if exists sports.review_products;
alter table sports.product_reviews drop constraint if exists product_reviews_fase5_ck;
alter table sports.product_reviews drop column if exists canal, drop column if exists destaque, drop column if exists posicao,
  drop column if exists resposta_loja, drop column if exists resposta_em, drop column if exists texto_original, drop column if exists incentivada;
notify pgrst, 'reload schema';
