-- Kit Pronto: catálogo inicial (rodar UMA vez no SQL Editor do Supabase, depois de todas as migrações, até a 063).
--
-- Cria, como RASCUNHO (não aparecem na loja até serem publicados no painel):
--   • Kit Essencial (R$ 99,00), Kit Completo (R$ 149,00) e Kit Premium (R$ 219,00), cada um nas 3 séries
--     (Educação Infantil, 1º ao 5º ano, 6º ao 9º ano), mesmo preço em todas, estoque "sob encomenda" (ilimitado).
--   • Etiquetas com o nome da criança: complemento oferecido no checkout (order bump), SEM preço. A caixa só aparece
--     na finalização depois que o preço for cadastrado no painel (Produto → Séries e preços → Adicionar variações,
--     tamanho "Único") e o produto for publicado.
--
-- As descrições ficam vazias de propósito: o conteúdo real de cada kit é preenchido no painel (não inventamos itens).
-- Pode rodar de novo sem duplicar: produtos e SKUs que já existem são mantidos como estão.
begin;

with kits(slug, name) as (values
  ('kit-essencial', 'Kit Essencial'),
  ('kit-completo', 'Kit Completo'),
  ('kit-premium', 'Kit Premium'))
insert into sports.products (category_id, slug, name, description, published_at)
select c.id, k.slug, k.name, '', null
from kits k cross join sports.categories c
where c.slug = 'kits-escolares'
on conflict (slug) do nothing;

with kits(slug, prefix, price_cents) as (values
  ('kit-essencial', 'KIT-ESS', 9900),
  ('kit-completo', 'KIT-COMP', 14900),
  ('kit-premium', 'KIT-PREM', 21900)),
series(label, code, ordem) as (values
  ('Educação Infantil', 'INF', 1),
  ('1º ao 5º ano', 'F1', 2),
  ('6º ao 9º ano', 'F2', 3))
insert into sports.variants (product_id, sku, size_label, color_label, price_cents, active, unlimited_stock)
select p.id, k.prefix || '-' || s.code, s.label, 'Única', k.price_cents, true, true
from kits k join sports.products p on p.slug = k.slug cross join series s
on conflict do nothing;

insert into sports.inventory (variant_id)
select v.id from sports.variants v join sports.products p on p.id = v.product_id
where p.slug in ('kit-essencial', 'kit-completo', 'kit-premium')
on conflict (variant_id) do nothing;

-- Etiquetas: sem variante (sem preço) até o lojista definir no painel.
insert into sports.products (category_id, slug, name, description, published_at, order_bump)
select c.id, 'etiquetas-nome-crianca', 'Etiquetas com o nome da criança', '', null,
  not exists (select 1 from sports.products where order_bump)
from sports.categories c where c.slug = 'complementos'
on conflict (slug) do nothing;

commit;
