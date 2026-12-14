-- Forma de pagamento de cada cobrança (Pix ou cartão) e o painel mostrando "Mercado Pago / Pix" e "Mercado Pago / Cartão".
-- Rodar uma vez no SQL Editor do Supabase, depois das migrações 001–043 (pode repetir sem efeito colateral).
--
-- O que muda:
--   1. sports.payments ganha "method" (pix, cartao, dinheiro, transferencia, link), gravado pela loja em cada cobrança nova.
--      As cobranças antigas são preenchidas aqui: Stripe = cartão; Mercado Pago com código Pix = Pix, sem código = cartão;
--      venda manual = a forma escolhida no painel; demais gateways = Pix.
--   2. sports.payment_method(pagamento): a forma gravada ou, sem ela, a mesma dedução acima.
--   3. Painel: a lista de Pagamentos e "Últimos pagamentos confirmados" trazem a forma; a taxa "Pix nos últimos 7 dias"
--      passa a contar só Pix (antes contava cartão também).
-- Segura: não muda valor, situação nem pedido.
begin;

alter table sports.payments add column if not exists method text;
alter table sports.payments drop constraint if exists payments_method_check;
alter table sports.payments add constraint payments_method_check
  check (method is null or method in ('pix', 'cartao', 'dinheiro', 'transferencia', 'link'));

create or replace function sports.payment_method(p sports.payments) returns text
language sql stable set search_path = pg_catalog, pg_temp as $fn$
  select coalesce(p.method, case
    when p.provider = 'stripe' then 'cartao'
    when p.provider = 'manual' and split_part(p.provider_charge_id, '-', 2) in ('pix', 'cartao', 'dinheiro', 'transferencia', 'link')
      then split_part(p.provider_charge_id, '-', 2)
    when p.provider = 'mercadopago' and p.pix_code is null then 'cartao'
    else 'pix' end)
$fn$;
revoke all on function sports.payment_method(sports.payments) from public;

update sports.payments p set method = sports.payment_method(p) where p.method is null;

-- Painel: lista de Pagamentos (forma ao lado do gateway).
create or replace function public.sc_painel(acao text,dados jsonb default '{}') returns jsonb
language plpgsql security definer set search_path='' as $$
declare
 perfil text;
 acesso text[];
 pagina integer;
 resultado jsonb;
 registro text;
 inicio date;
 fim date;
 saldo integer;
 variante uuid;
 pedido uuid;
begin
 select role::text into perfil from sports.admins where subject_id=auth.uid() and active;
 if perfil is null then raise insufficient_privilege; end if;
 acesso:=case perfil
 when 'gerente' then array['resumo','catalogo','salvar_sku','estoque','movimentos','pedidos','preparar','historico','clientes','entregas']
 when 'atendimento' then array['pedidos','historico','clientes','entregas','chamados','abrir_chamado','alterar_chamado']
 when 'marketing' then array['campanhas','criar_campanha','arquivos']
 when 'estoque' then array['catalogo','salvar_sku','estoque','movimentos']
 when 'financeiro' then array['resumo','financeiro']
 when 'superadmin' then array['integracoes','usuarios','auditoria']
 else array[]::text[] end;
 if perfil in ('superadmin','store_admin') then
  acesso:=acesso||array['resumo','catalogo','salvar_sku','estoque','movimentos','pedidos','preparar','historico','clientes','entregas','chamados','abrir_chamado','alterar_chamado','campanhas','criar_campanha','arquivos','financeiro','vitrine','salvar_vitrine'];
 end if;
 if 'catalogo'=any(acesso) then acesso:=acesso||array['criar_produto','categorias','criar_variante']; end if;
 if 'pedidos'=any(acesso) then acesso:=array_append(acesso,'detalhe_pedido'); end if;
 if acao='perfil' then return to_jsonb(perfil); end if;
 if acao='acesso' then return to_jsonb(acesso); end if;
 if acao is null or not (acao=any(acesso)) then raise insufficient_privilege; end if;
 pagina:=coalesce((dados->>'pagina')::integer,0);
 if pagina not between 0 and 9999 then raise exception 'Página inválida.'; end if;
 if acao in ('catalogo','pedidos','integracoes','salvar_vitrine','preparar','salvar_sku') then
  if acao='salvar_sku' then
   select v.id,i.on_hand into variante,saldo from sports.variants v join sports.inventory i on i.variant_id=v.id
   where v.sku=dados->>'sku' and not v.unlimited_stock for update of v,i;
  end if;
  resultado:=sports.sc_painel(acao,dados);
  if acao='salvar_sku' and saldo is not null and saldo<>(dados->>'estoque')::integer then
   insert into sports.stock_movements(variant_id,actor_id,quantity_delta,reason) values(variante,auth.uid(),(dados->>'estoque')::integer-saldo,'adjustment');
  end if;
  if acao='preparar' and not exists(select 1 from sports.order_history h join sports.orders o on o.id=h.order_id where o.order_number=(dados->>'numero')::bigint and h.status='preparing') then
   insert into sports.order_history(order_id,status,actor_id) select id,'preparing',auth.uid() from sports.orders where order_number=(dados->>'numero')::bigint;
  end if;
  return resultado;
 end if;
 if acao='resumo' then
  fim:=coalesce((dados->>'fim')::date,(now() at time zone 'America/Sao_Paulo')::date);
  inicio:=coalesce((dados->>'inicio')::date,fim-29);
  if fim<inicio or fim-inicio>366 then raise exception 'Selecione até 367 dias consecutivos.'; end if;
  return jsonb_build_object('inicio',inicio,'fim',fim,
   'pedidos',(select count(*) from sports.orders where created_at >= (inicio::timestamp at time zone 'America/Sao_Paulo') and created_at < ((fim+1)::timestamp at time zone 'America/Sao_Paulo')),
   'pagos',(select count(distinct order_id) from sports.payments where status='paid' and (paid_at at time zone 'America/Sao_Paulo')::date between inicio and fim),
   'recebido',(select coalesce(sum(amount_cents),0) from sports.payments where status='paid' and (paid_at at time zone 'America/Sao_Paulo')::date between inicio and fim));
 end if;
 if acao='categorias' then
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'nome',name) order by name),'[]') into resultado from sports.categories;
 elsif acao='criar_produto' then
  if coalesce(length(btrim(dados->>'nome')),0) not between 1 and 150 or length(dados->>'slug')>150 then raise exception 'Confira o nome e o identificador.'; end if;
  insert into sports.products(name,slug,description,category_id)
  values(btrim(dados->>'nome'),dados->>'slug',left(coalesce(dados->>'descricao',''),4000),(dados->>'categoria')::uuid)
  returning slug into registro;
 elsif acao='criar_variante' then
  if coalesce(length(btrim(dados->>'sku')),0) not between 1 and 128 or coalesce(length(btrim(dados->>'tamanho')),0) not between 1 and 32 or coalesce(length(btrim(dados->>'cor')),0) not between 1 and 150 then raise exception 'Confira o SKU, tamanho e cor.'; end if;
  insert into sports.variants(product_id,sku,size_label,color_label,price_cents)
  values((select id from sports.products where slug=dados->>'slug'),btrim(dados->>'sku'),btrim(dados->>'tamanho'),btrim(dados->>'cor'),(dados->>'centavos')::int)
  returning id,sku into variante,registro;
  saldo:=(dados->>'saldo')::int;
  insert into sports.inventory(variant_id,on_hand) values(variante,saldo);
  if saldo>0 then insert into sports.stock_movements(variant_id,actor_id,quantity_delta,reason) values(variante,auth.uid(),saldo,'receipt'); end if;
 elsif acao='detalhe_pedido' then
  select jsonb_build_object('numero',o.order_number,'status',o.status,'subtotal',o.subtotal_cents,'frete',o.shipping_cents,'desconto',o.discount_cents,'total',o.total_cents,
   'itens',(select coalesce(jsonb_agg(jsonb_build_object('nome',product_snapshot,'sku',sku_snapshot,'tamanho',size_snapshot,'cor',color_snapshot,'quantidade',quantity,'unitario',unit_price_cents) order by sku_snapshot),'[]') from sports.order_items where order_id=o.id))
  into resultado from sports.orders o where o.order_number=(dados->>'numero')::bigint;
  if not found then raise exception 'Pedido não encontrado.'; end if;
 elsif acao='estoque' then
  select coalesce(jsonb_agg(to_jsonb(linha)),'[]') into resultado from (
   select v.sku, p.name produto, v.size_label tamanho, i.on_hand saldo, i.reserved reservado, i.on_hand-i.reserved disponivel, i.low_threshold alerta from sports.inventory i join sports.variants v on v.id=i.variant_id join sports.products p on p.id=v.product_id order by disponivel,v.sku
   limit 25 offset pagina*25
  ) linha;
elsif acao='movimentos' then
  select coalesce(jsonb_agg(to_jsonb(linha)),'[]') into resultado from (
   select v.sku, m.reason motivo,m.quantity_delta quantidade,m.created_at data from sports.stock_movements m join sports.variants v on v.id=m.variant_id order by m.id desc
   limit 25 offset pagina*25
  ) linha;
elsif acao='clientes' then
  select coalesce(jsonb_agg(to_jsonb(linha)),'[]') into resultado from (
   select c.full_name nome,c.email,c.phone telefone,count(o.id) pedidos,c.created_at cadastro from sports.customers c left join sports.orders o on o.customer_id=c.id group by c.id order by c.created_at desc,c.id
   limit 25 offset pagina*25
  ) linha;
elsif acao='entregas' then
  select coalesce(jsonb_agg(to_jsonb(linha)),'[]') into resultado from (
   select o.order_number pedido,s.carrier transportadora,s.service_label servico,s.tracking_code rastreio,s.shipped_at envio,o.status from sports.shipments s join sports.orders o on o.id=s.order_id order by o.order_number desc
   limit 25 offset pagina*25
  ) linha;
elsif acao='historico' then
  select coalesce(jsonb_agg(to_jsonb(linha)),'[]') into resultado from (
   select o.order_number pedido,h.status,h.created_at data from sports.order_history h join sports.orders o on o.id=h.order_id order by h.id desc
   limit 25 offset pagina*25
  ) linha;
elsif acao='financeiro' then
  select coalesce(jsonb_agg(to_jsonb(linha)),'[]') into resultado from (
   select o.order_number pedido,p.provider provedor,sports.payment_method(p) metodo,p.status,p.amount_cents valor_centavos,p.created_at criado,p.paid_at pago from sports.payments p join sports.orders o on o.id=p.order_id order by p.created_at desc,p.id
   limit 25 offset pagina*25
  ) linha;
elsif acao='arquivos' then
  select coalesce(jsonb_agg(to_jsonb(linha)),'[]') into resultado from (
   select p.name produto,i.storage_key arquivo,i.alt_text descricao,i.position posicao from sports.product_images i join sports.products p on p.id=i.product_id order by p.name,p.id,i.position
   limit 25 offset pagina*25
  ) linha;
elsif acao='usuarios' then
  select coalesce(jsonb_agg(to_jsonb(linha)),'[]') into resultado from (
   select a.subject_id usuario,a.role perfil,a.active ativo,a.created_at cadastro from sports.admins a order by a.created_at desc,a.subject_id
   limit 25 offset pagina*25
  ) linha;
elsif acao='auditoria' then
  select coalesce(jsonb_agg(to_jsonb(linha)),'[]') into resultado from (
   select a.action acao,a.entity_id registro,a.actor_id responsavel,a.created_at data from sports.admin_audit a order by a.id desc
   limit 25 offset pagina*25
  ) linha;
elsif acao='chamados' then
  select coalesce(jsonb_agg(to_jsonb(linha)),'[]') into resultado from (
   select t.id,t.assunto,o.order_number pedido,t.estado,t.criado from sports.chamados t left join sports.orders o on o.id=t.pedido_id order by t.id desc
   limit 25 offset pagina*25
  ) linha;
elsif acao='campanhas' then
  select coalesce(jsonb_agg(to_jsonb(linha)),'[]') into resultado from (
   select id,nome,origem,meio,criado from sports.campanhas order by id desc
   limit 25 offset pagina*25
  ) linha;
 elsif acao='abrir_chamado' then
  if nullif(dados->>'pedido','') is not null then
   select id into pedido from sports.orders where order_number=(dados->>'pedido')::bigint;
   if pedido is null then raise exception 'Pedido não encontrado.'; end if;
  end if;
  insert into sports.chamados(assunto,pedido_id) values(btrim(dados->>'assunto'),pedido) returning id::text into registro;
 elsif acao='alterar_chamado' then
  update sports.chamados set estado=dados->>'estado' where id=(dados->>'id')::bigint and estado=dados->>'anterior' returning id::text into registro;
  if not found then raise exception 'Chamado alterado. Recarregue a lista.'; end if;
 elsif acao='criar_campanha' then
  insert into sports.campanhas(nome,origem,meio) values(btrim(dados->>'nome'),btrim(dados->>'origem'),btrim(dados->>'meio')) returning id::text into registro;
 else raise exception 'Ação inválida.';
 end if;
 if registro is not null then
  insert into sports.admin_audit(actor_id,action,entity_id) values(auth.uid(),acao,registro);
  return 'true'::jsonb;
 end if;
 return resultado;
end $$;
revoke all on function public.sc_painel(text,jsonb) from public,anon;
grant execute on function public.sc_painel(text,jsonb) to authenticated;

-- Painel: visão geral (últimos pagamentos com a forma; conversão do Pix só com Pix).
create or replace function public.sc_pendencias() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  perfil text;
begin
  select role::text into perfil from sports.admins where active and subject_id = auth.uid();
  if perfil is null or perfil not in ('superadmin', 'store_admin', 'gerente', 'financeiro') then raise insufficient_privilege; end if;
  return jsonb_build_object(
    -- Pagos e ainda não separados: o mais antigo mostra há quanto tempo o cliente espera.
    'a_preparar', (select count(*) from sports.orders where status = 'confirmed'),
    'a_preparar_desde', (select min(p.paid_at) from sports.orders o join sports.payments p on p.order_id = o.id and p.status = 'paid' where o.status = 'confirmed'),
    'em_preparacao', (select count(*) from sports.orders where status = 'preparing'),
    'em_transporte', (select count(*) from sports.orders where status in ('shipped', 'in_transit')),
    'aguardando_pix', (select count(distinct o.id) from sports.orders o join sports.payments p on p.order_id = o.id
                       where o.status = 'awaiting_payment' and p.status = 'pending' and p.expires_at > now()),
    -- Eventos que o checkout marcou para conferência manual (valor divergente, pagamento após expirar etc.).
    'pagamentos_revisar', (select count(*) from sports.payment_events where event_type like 'review:%' and received_at > now() - interval '30 days'),
    'chamados_abertos', (select count(*) from sports.chamados where estado <> 'Concluído'),
    'skus_esgotados', (select count(*) from sports.variants v join sports.products pr on pr.id = v.product_id
                       left join sports.inventory i on i.variant_id = v.id
                       where v.active and pr.published_at is not null and not v.unlimited_stock and coalesce(i.on_hand - i.reserved, 0) <= 0),
    'pix_7d', jsonb_build_object(
      'gerados', (select count(*) from sports.payments p where p.created_at > now() - interval '7 days' and sports.payment_method(p) = 'pix' and p.provider <> 'manual'),
      'pagos', (select count(*) from sports.payments p where p.created_at > now() - interval '7 days' and p.status = 'paid' and sports.payment_method(p) = 'pix' and p.provider <> 'manual')),
    'ultimos_pagos', (select coalesce(jsonb_agg(to_jsonb(l) order by l.pago desc), '[]') from (
      select o.order_number::text numero, o.status, o.total_cents centavos, o.discount_cents desconto, p.provider gateway, sports.payment_method(p) metodo, p.paid_at pago
      from sports.payments p join sports.orders o on o.id = p.order_id
      where p.status = 'paid' order by p.paid_at desc nulls last limit 8) l)
  );
end $$;
revoke all on function public.sc_pendencias() from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on function public.sc_pendencias() from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then grant execute on function public.sc_pendencias() to authenticated; end if;
end $$;
notify pgrst, 'reload schema';
commit;
