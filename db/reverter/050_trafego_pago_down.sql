-- Desfaz a migração 050 (tráfego pago). Apaga as métricas por anúncio, os gastos manuais, a configuração,
-- os custos dos produtos e os sinais da Events API do TikTok. Pedidos, preços e estoque não são tocados.
drop function if exists public.sc_trafego(text, jsonb);
drop function if exists sports.trafego_dados(date, date, text);
drop table if exists sports.order_tiktok_signals;
drop table if exists sports.ads_gastos_manuais;
drop table if exists sports.ads_config;
drop table if exists sports.ads_anuncios_dia;
-- Auditoria de variações volta à lista da 049 (sem o custo).
drop trigger if exists auditar on sports.variants;
create trigger auditar after insert or update or delete on sports.variants for each row
  execute function sports.auditar_alteracao('price_cents', 'sale_price_cents', 'active', 'unlimited_stock', 'sku');
alter table sports.variants drop constraint if exists variants_cost_ck;
alter table sports.variants drop column if exists cost_cents;
drop index if exists sports.order_attribution_ad;
alter table sports.order_attribution drop constraint if exists order_attribution_ids_ck;
alter table sports.order_attribution drop column if exists ad_id, drop column if exists ttclid, drop column if exists fbclid,
  drop column if exists gclid, drop column if exists clicked_at;
