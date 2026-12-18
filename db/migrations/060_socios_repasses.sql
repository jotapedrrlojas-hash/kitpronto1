-- Financeiro → Sócios e repasses. Rodar uma vez no SQL Editor do Supabase, depois da 059.
-- Reversão: db/reverter/060_socios_repasses_down.sql (apaga sócios, lançamentos, comprovantes e fechamentos).
--
-- Só cria tabelas e funções novas; não altera pedidos, pagamentos, checkout nem gateway. Nada aqui movimenta dinheiro.
-- Acesso: perfis com a permissão "financeiro" do painel (superadmin, store_admin, financeiro), conferida em cada chamada.
-- Sócios, percentuais, fechar e reabrir mês: só superadmin e store_admin.
--
-- Regras:
--   * Tudo em centavos inteiros; mês pelo fuso de Brasília.
--   * Venda = pagamento pago no mês (pela data do pagamento) + Pix avulso pago que não seja de um pedido já lançado.
--   * Estorno entra no mês em que aconteceu e não devolve custo, taxa, imposto nem envio (padrão conservador).
--   * Um mês fechado guarda a cópia dos números, dos percentuais e da lista de vendas/estornos contados; a mesma venda
--     não pode entrar em dois fechamentos (índice único). O que chegar atrasado entra no próximo mês aberto.
--   * Meses são fechados em ordem. Só o último pode ser reaberto, com motivo; a versão antiga continua guardada.
--   * Prejuízo acumula e é abatido dos lucros seguintes antes de qualquer reserva ou divisão.
--   * Centavo que sobra na divisão: maior resto; empate, maior percentual; depois, sócio cadastrado primeiro.
--   * Lançamento não é apagado nem editado: é anulado com motivo.
begin;

-- ======================================================================= TABELAS
create table sports.socios (
  id uuid primary key default gen_random_uuid(),
  nome text not null check (length(btrim(nome)) between 2 and 120),
  ativo boolean not null default true,
  criado_em timestamptz not null default clock_timestamp()
);
create unique index socios_nome on sports.socios (lower(btrim(nome)));

-- Divisão do lucro: vale a partir do mês "vigencia" até a próxima.
create table sports.socios_divisoes (
  id bigint generated always as identity primary key,
  vigencia date not null unique check (extract(day from vigencia) = 1),
  criado_por uuid,
  criado_em timestamptz not null default now()
);
create table sports.socios_divisao_itens (
  divisao_id bigint not null references sports.socios_divisoes on delete cascade,
  socio_id uuid not null references sports.socios,
  percentual_bp integer not null check (percentual_bp between 1 and 10000), -- 1 bp = 0,01%
  primary key (divisao_id, socio_id)
);
-- O próprio banco recusa uma divisão que não some 100% (conferido no fim da transação).
create function sports.socios_divisao_100() returns trigger language plpgsql security definer set search_path = '' as $$
declare alvo bigint;
begin
  if tg_table_name = 'socios_divisoes' then alvo := new.id;
  elsif tg_op = 'DELETE' then alvo := old.divisao_id;
  else alvo := new.divisao_id; end if;
  if exists (select 1 from sports.socios_divisoes where id = alvo)
     and (select coalesce(sum(percentual_bp), 0) from sports.socios_divisao_itens where divisao_id = alvo) <> 10000 then
    raise exception 'Os percentuais da divisão precisam somar 100%%.';
  end if;
  return null;
end $$;
create constraint trigger divisao_100 after insert on sports.socios_divisoes deferrable initially deferred
  for each row execute function sports.socios_divisao_100();
create constraint trigger divisao_itens_100 after insert or update or delete on sports.socios_divisao_itens deferrable initially deferred
  for each row execute function sports.socios_divisao_100();

create table sports.socios_lancamentos (
  id uuid primary key,                                  -- criado pelo painel: clicar duas vezes não duplica
  tipo text not null check (tipo in ('aporte', 'despesa_socio', 'reembolso', 'devolucao_aporte', 'repasse', 'despesa_empresa', 'estorno', 'ajuste')),
  socio_id uuid references sports.socios,
  valor_cents bigint not null check (valor_cents between 1 and 100000000000),
  dia date not null,
  observacao text check (observacao is null or length(observacao) <= 500),
  categoria text check (categoria is null or categoria in ('estoque', 'frete', 'anuncios', 'taxas', 'impostos', 'ferramentas', 'equipe', 'embalagem', 'outras')),
  entra_no_resultado boolean not null default false,
  sentido text check (sentido in ('credito', 'debito')),
  despesa_id uuid references sports.socios_lancamentos,  -- reembolso → despesa paga pelo sócio
  order_id uuid references sports.orders,                -- estorno manual → pedido
  criado_por uuid,
  criado_em timestamptz not null default clock_timestamp(),
  anulado_em timestamptz,
  anulado_por uuid,
  anulado_motivo text check (anulado_motivo is null or length(anulado_motivo) <= 300),
  check ((socio_id is not null) = (tipo in ('aporte', 'despesa_socio', 'reembolso', 'devolucao_aporte', 'repasse'))),
  check ((despesa_id is not null) = (tipo = 'reembolso')),
  check ((order_id is not null) = (tipo = 'estorno')),
  check ((sentido is not null) = (tipo = 'ajuste')),
  check ((categoria is not null) = (tipo in ('despesa_socio', 'despesa_empresa'))),
  -- Aporte, reembolso, devolução e repasse nunca mudam o resultado da loja.
  check (not entra_no_resultado or tipo in ('despesa_socio', 'despesa_empresa', 'estorno', 'ajuste')),
  check (entra_no_resultado or tipo not in ('estorno', 'ajuste')),
  check ((anulado_em is null) = (anulado_motivo is null))
);
create index socios_lancamentos_dia on sports.socios_lancamentos (dia);
create index socios_lancamentos_socio on sports.socios_lancamentos (socio_id, tipo);
create index socios_lancamentos_despesa on sports.socios_lancamentos (despesa_id) where despesa_id is not null;

-- Comprovante: documento privado, dentro do banco. Não existe URL; só sai por sc_socios, com perfil financeiro.
create table sports.socios_comprovantes (
  id uuid primary key default gen_random_uuid(),
  lancamento_id uuid not null references sports.socios_lancamentos,
  nome text not null check (length(nome) between 1 and 120),
  tipo text not null check (tipo in ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')),
  conteudo bytea not null check (octet_length(conteudo) between 12 and 3145728),
  enviado_por uuid,
  enviado_em timestamptz not null default now()
);
create index socios_comprovantes_lancamento on sports.socios_comprovantes (lancamento_id);

-- O que é cada Pix avulso: venda própria, pagamento de um pedido já lançado (não soma de novo) ou dinheiro que não é venda.
create table sports.socios_pix (
  pix_id uuid primary key references sports.pix_avulso,
  situacao text not null check (situacao in ('venda', 'pedido', 'nao_venda')),
  order_id uuid references sports.orders,
  custo_cents bigint check (custo_cents between 0 and 100000000000),
  atualizado_por uuid,
  atualizado_em timestamptz not null default now(),
  check ((order_id is not null) = (situacao = 'pedido')),
  check (custo_cents is null or situacao = 'venda')
);

-- Valores reais do mês que substituem a estimativa (ex.: tarifa do extrato do Mercado Pago, fatura dos Correios).
create table sports.socios_meses (
  competencia date primary key check (extract(day from competencia) = 1),
  taxas_reais_cents bigint check (taxas_reais_cents between 0 and 100000000000),
  frete_real_cents bigint check (frete_real_cents between 0 and 100000000000),
  atualizado_por uuid,
  atualizado_em timestamptz not null default now()
);

create table sports.socios_fechamentos (
  id bigint generated always as identity primary key,
  competencia date not null check (extract(day from competencia) = 1),
  situacao text not null default 'fechado' check (situacao in ('fechado', 'reaberto')),
  numeros jsonb not null,
  provisorio boolean not null,
  lucro_cents bigint not null,
  prejuizo_anterior_cents bigint not null check (prejuizo_anterior_cents >= 0),
  reserva_cents bigint not null check (reserva_cents >= 0),
  distribuido_cents bigint not null check (distribuido_cents >= 0),
  prejuizo_final_cents bigint not null check (prejuizo_final_cents >= 0),
  fechado_por uuid,
  fechado_em timestamptz not null default now(),
  reaberto_por uuid,
  reaberto_em timestamptz,
  reaberto_motivo text,
  -- Lucro − prejuízo anterior = reserva + dividido − prejuízo que sobra.
  check (lucro_cents - prejuizo_anterior_cents = reserva_cents + distribuido_cents - prejuizo_final_cents),
  check (prejuizo_final_cents = 0 or reserva_cents + distribuido_cents = 0)
);
create unique index socios_fechamentos_mes on sports.socios_fechamentos (competencia) where situacao = 'fechado';
create table sports.socios_fechamento_partes (
  fechamento_id bigint not null references sports.socios_fechamentos,
  socio_id uuid not null references sports.socios,
  nome text not null,
  percentual_bp integer not null,
  valor_cents bigint not null check (valor_cents >= 0),
  primary key (fechamento_id, socio_id)
);
create table sports.socios_fechamento_itens (
  fechamento_id bigint not null references sports.socios_fechamentos,
  tipo text not null check (tipo in ('venda', 'estorno')),
  ref uuid not null,
  valor_cents bigint not null,
  ativo boolean not null default true,
  primary key (fechamento_id, tipo, ref)
);
-- A mesma venda (ou estorno) nunca entra em dois meses fechados.
create unique index socios_itens_uma_vez on sports.socios_fechamento_itens (tipo, ref) where ativo;

-- Fechamento gravado não muda: só pode ser marcado como reaberto.
create function sports.socios_imutavel() returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and tg_table_name = 'socios_fechamentos'
     and to_jsonb(old)->>'situacao' = 'fechado' and to_jsonb(new)->>'situacao' = 'reaberto'
     and to_jsonb(new) - array['situacao', 'reaberto_por', 'reaberto_em', 'reaberto_motivo']
       = to_jsonb(old) - array['situacao', 'reaberto_por', 'reaberto_em', 'reaberto_motivo'] then return new; end if;
  raise exception 'Fechamento gravado não pode ser alterado.';
end $$;
create trigger imutavel before update or delete on sports.socios_fechamentos for each row execute function sports.socios_imutavel();
create trigger imutavel before update or delete on sports.socios_fechamento_partes for each row execute function sports.socios_imutavel();

alter table sports.socios enable row level security;
alter table sports.socios_divisoes enable row level security;
alter table sports.socios_divisao_itens enable row level security;
alter table sports.socios_lancamentos enable row level security;
alter table sports.socios_comprovantes enable row level security;
alter table sports.socios_pix enable row level security;
alter table sports.socios_meses enable row level security;
alter table sports.socios_fechamentos enable row level security;
alter table sports.socios_fechamento_partes enable row level security;
alter table sports.socios_fechamento_itens enable row level security;
revoke all on sports.socios, sports.socios_divisoes, sports.socios_divisao_itens, sports.socios_lancamentos, sports.socios_comprovantes,
  sports.socios_pix, sports.socios_meses, sports.socios_fechamentos, sports.socios_fechamento_partes, sports.socios_fechamento_itens
  from public, anon, authenticated;

-- ======================================================================= CÁLCULO
/** 123456 → "1.234,56" (mensagens de erro). */
create function sports.socios_reais(cents bigint) returns text language sql immutable set search_path = '' as $$
  select translate(trim(to_char(cents / 100.0, 'FM999,999,999,990.00')), ',.', '.,')
$$;

/** Vendas e estornos que entram no mês (só meses ainda não fechados). Atrasado = de mês já fechado, mas que não foi contado lá. */
create function sports.socios_itens(mes date)
returns table (tipo text, origem text, ref uuid, order_id uuid, dia date, valor bigint, metodo text, provedor text, sem_data boolean, atrasado boolean)
language sql stable security definer set search_path = '' as $$
  with ctl as (select min(competencia) ini, max(competencia) ult from sports.socios_fechamentos where situacao = 'fechado'),
  todos as (
    select 'venda' tipo, 'pagamento' origem, p.id ref, p.order_id, (p.paid_at at time zone 'America/Sao_Paulo')::date dia,
           p.amount_cents::bigint valor, sports.payment_method(p) metodo, p.provider provedor, false sem_data
    from sports.payments p where p.status in ('paid', 'refunded')
    union all
    select 'venda', 'avulso', a.id, null, (a.paid_at at time zone 'America/Sao_Paulo')::date, a.amount_cents, 'pix', a.provider, false
    from sports.pix_avulso a left join sports.socios_pix x on x.pix_id = a.id
    where a.status in ('paid', 'refunded') and a.paid_at is not null and coalesce(x.situacao, 'venda') = 'venda'
    union all
    -- Estorno do gateway, descontado do que já foi lançado à mão para o mesmo pedido.
    select 'estorno', 'pagamento', p.id, p.order_id, (coalesce(e.em, h.em, p.paid_at) at time zone 'America/Sao_Paulo')::date,
           p.amount_cents - least(p.amount_cents, coalesce(m.valor, 0)), sports.payment_method(p), p.provider, coalesce(e.em, h.em) is null
    from sports.payments p
    left join lateral (select min(received_at) em from sports.payment_events where payment_id = p.id and event_type = 'refunded') e on true
    left join lateral (select min(created_at) em from sports.order_history where order_id = p.order_id and status = 'refunded') h on true
    left join lateral (select sum(l.valor_cents) valor from sports.socios_lancamentos l where l.order_id = p.order_id and l.tipo = 'estorno' and l.anulado_em is null) m on true
    where p.status = 'refunded'
    union all
    -- Pix ligado a pedido também conta aqui: o pagamento manual do pedido não muda quando o Pix é devolvido.
    select 'estorno', 'avulso', a.id, null, (a.updated_at at time zone 'America/Sao_Paulo')::date, a.amount_cents, 'pix', a.provider, false
    from sports.pix_avulso a left join sports.socios_pix x on x.pix_id = a.id
    where a.status = 'refunded' and a.paid_at is not null and coalesce(x.situacao, 'venda') <> 'nao_venda')
  select t.tipo, t.origem, t.ref, t.order_id, t.dia, t.valor::bigint, t.metodo, t.provedor, t.sem_data, t.dia < mes
  from todos t cross join ctl
  where t.valor > 0
    and not exists (select 1 from sports.socios_fechamento_itens i where i.ativo and i.tipo = t.tipo and i.ref = t.ref)
    and ((t.dia >= mes and t.dia < mes + interval '1 month')
      or (mes = ctl.ult + interval '1 month' and t.dia >= ctl.ini and t.dia < mes))
$$;

/** Resultado do mês, com as mesmas fontes e regras de Relatórios (051) e Tráfego pago (050). */
create function sports.socios_apurar(mes date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  fim date := (mes + interval '1 month')::date - 1;
  hoje date := (now() at time zone 'America/Sao_Paulo')::date;
  c sports.ads_config;
  m sports.socios_meses;
  x record;
  d record;
  s record;
  taxas bigint; envio bigint; anuncios bigint; lucro bigint;
  pend jsonb := '[]';
  avisos jsonb := '[]';
  conferir integer;
begin
  select * into c from sports.ads_config where singleton;
  if not found then c := row(true, 0, 0, 0, null, null, 0, 30, null, null, null, now(), null)::sports.ads_config; end if;
  select * into m from sports.socios_meses where competencia = mes;

  with i as materialized (select * from sports.socios_itens(mes)),
  pedidos as (
    select o.id, coalesce(c.frete_custo_cents, o.shipping_cents)::bigint frete, o.shipping_cents, o.status::text status, k.produtos, k.estimado, k.sem_custo
    from (select distinct i.order_id from i where i.tipo = 'venda' and i.origem = 'pagamento') u
    join sports.orders o on o.id = u.order_id
    left join lateral (
      select coalesce(sum(oi.quantity * coalesce(v.cost_cents, oi.unit_price_cents * c.custo_padrao_bp / 10000)), 0)::bigint produtos,
             coalesce(bool_or(v.cost_cents is null and c.custo_padrao_bp is not null), false) estimado,
             coalesce(bool_or(v.cost_cents is null and c.custo_padrao_bp is null), true) sem_custo
      from sports.order_items oi join sports.variants v on v.id = oi.variant_id where oi.order_id = o.id) k on true),
  avulsos as (select i.valor, p.situacao, p.custo_cents from i left join sports.socios_pix p on p.pix_id = i.ref where i.tipo = 'venda' and i.origem = 'avulso')
  select
    (select coalesce(sum(i.valor), 0)::bigint from i where i.tipo = 'venda' and i.origem = 'pagamento') vendas_loja,
    (select count(*) from pedidos) pedidos,
    (select coalesce(sum(a.valor), 0)::bigint from avulsos a) vendas_avulsas,
    (select count(*) from avulsos) avulsas_qtd,
    (select coalesce(sum(i.valor), 0)::bigint from i where i.tipo = 'estorno') estornos,
    (select count(*) from i where i.tipo = 'estorno') estornos_qtd,
    (select coalesce(sum(p.produtos), 0)::bigint from pedidos p) custo_produtos,
    (select coalesce(sum(a.custo_cents), 0)::bigint from avulsos a) custo_avulsas,
    (select coalesce(sum(i.valor * (case i.metodo when 'cartao' then c.taxa_cartao_bp else c.taxa_pix_bp end) / 10000), 0)::bigint from i where i.tipo = 'venda' and i.origem = 'pagamento')
      + (select coalesce(sum(a.valor), 0)::bigint * c.taxa_pix_bp / 10000 from avulsos a) taxas_estimadas,
    (select coalesce(sum(i.valor * c.imposto_bp / 10000), 0)::bigint from i where i.tipo = 'venda') impostos,
    (select coalesce(sum(p.frete), 0)::bigint from pedidos p) frete_estimado,
    (select count(*) from pedidos p where p.sem_custo) sem_custo,
    (select count(*) from pedidos p where p.estimado) custo_estimado,
    (select count(*) from pedidos p where c.frete_custo_cents is null and p.shipping_cents = 0) sem_frete,
    (select count(*) from pedidos p where p.status in ('cancelled', 'refunded')
       and exists (select 1 from sports.payments y where y.order_id = p.id and y.status = 'paid')
       and not exists (select 1 from sports.socios_lancamentos l where l.order_id = p.id and l.tipo = 'estorno' and l.anulado_em is null)) cancelados_pagos,
    (select count(*) from avulsos a where a.situacao is null) pix_a_classificar,
    (select count(*) from avulsos a where a.situacao = 'venda' and a.custo_cents is null) pix_sem_custo,
    (select count(*) from i where i.tipo = 'venda' and i.provedor <> 'manual'
       and (case i.metodo when 'cartao' then c.taxa_cartao_bp else c.taxa_pix_bp end) = 0) sem_taxa,
    (select count(*) from i where i.sem_data) estorno_sem_data,
    (select count(*) from i where i.atrasado) atrasados,
    (select coalesce(sum(case i.tipo when 'venda' then i.valor else -i.valor end), 0)::bigint from i where i.atrasado) atrasados_valor
  into x;

  select coalesce(sum(l.valor_cents) filter (where l.tipo = 'despesa_empresa'), 0)::bigint empresa,
         coalesce(sum(l.valor_cents) filter (where l.tipo = 'despesa_socio'), 0)::bigint socios,
         coalesce(sum(l.valor_cents) filter (where l.tipo = 'estorno'), 0)::bigint estornos,
         count(*) filter (where l.tipo = 'estorno') estornos_qtd,
         coalesce(sum(case l.sentido when 'credito' then l.valor_cents else -l.valor_cents end) filter (where l.tipo = 'ajuste'), 0)::bigint ajustes
  into d from sports.socios_lancamentos l where l.anulado_em is null and l.entra_no_resultado and l.dia between mes and fim;

  taxas := coalesce(m.taxas_reais_cents, x.taxas_estimadas);
  envio := coalesce(m.frete_real_cents, x.frete_estimado);
  anuncios := sports.relatorio_gasto_anuncios(mes, fim);
  lucro := x.vendas_loja + x.vendas_avulsas - x.estornos - d.estornos - x.custo_produtos - x.custo_avulsas - taxas - x.impostos - envio
         - anuncios - c.custo_fixo_mes_cents - d.empresa - d.socios + d.ajustes;

  -- Pendências: com qualquer uma, o resultado é provisório.
  if hoje <= fim then pend := pend || jsonb_build_object('chave', 'em_andamento', 'texto', 'O mês ainda não terminou.'); end if;
  if x.sem_custo > 0 then pend := pend || jsonb_build_object('chave', 'sem_custo', 'texto', x.sem_custo || ' pedido(s) com produto sem custo cadastrado: contam como custo zero.', 'ir', 'trafego'); end if;
  if x.custo_estimado > 0 then pend := pend || jsonb_build_object('chave', 'custo_estimado', 'texto', x.custo_estimado || ' pedido(s) com custo estimado pelo percentual padrão, não pelo custo real.', 'ir', 'trafego'); end if;
  if x.pix_a_classificar > 0 then pend := pend || jsonb_build_object('chave', 'pix_a_classificar', 'texto', x.pix_a_classificar || ' Pix avulso(s) para conferir: podem ser de um pedido já contado. Até lá, contam como venda.'); end if;
  if x.pix_sem_custo > 0 then pend := pend || jsonb_build_object('chave', 'pix_sem_custo', 'texto', x.pix_sem_custo || ' Pix avulso(s) de venda sem custo informado.'); end if;
  if x.sem_taxa > 0 and m.taxas_reais_cents is null then pend := pend || jsonb_build_object('chave', 'sem_taxa', 'texto', x.sem_taxa || ' venda(s) sem taxa de pagamento configurada. Configure a taxa ou informe o total real do mês.', 'ir', 'trafego'); end if;
  if x.sem_frete > 0 and m.frete_real_cents is null then pend := pend || jsonb_build_object('chave', 'sem_frete', 'texto', x.sem_frete || ' pedido(s) com frete grátis e sem custo de envio. Informe o total real do mês.', 'ir', 'trafego'); end if;
  if x.estorno_sem_data > 0 then pend := pend || jsonb_build_object('chave', 'estorno_sem_data', 'texto', x.estorno_sem_data || ' estorno(s) sem a data em que aconteceram: usada a data do pagamento.'); end if;
  if x.cancelados_pagos > 0 then pend := pend || jsonb_build_object('chave', 'cancelados_pagos', 'texto', x.cancelados_pagos || ' pedido(s) cancelado(s) com pagamento ainda como pago. Se o dinheiro foi devolvido, lance o estorno.'); end if;
  select count(distinct p.order_id) into conferir from sports.payment_events e join sports.payments p on p.id = e.payment_id
    where e.event_type like 'review:refund%' and (e.received_at at time zone 'America/Sao_Paulo')::date between mes and fim and p.status <> 'refunded'
      and not exists (select 1 from sports.socios_lancamentos l where l.order_id = p.order_id and l.tipo = 'estorno' and l.anulado_em is null);
  if conferir > 0 then pend := pend || jsonb_build_object('chave', 'estorno_parcial', 'texto', conferir || ' aviso(s) de estorno no gateway que a loja não aplicou (ex.: parcial). Confira e lance o estorno com o valor devolvido.'); end if;
  select * into s from sports.ads_sincronizacao a where a.plataforma = 'tiktok';
  if found and (not s.ok or (s.sincronizado_em at time zone 'America/Sao_Paulo')::date <= least(fim, hoje - 1)) then
    pend := pend || jsonb_build_object('chave', 'anuncios', 'texto', 'O gasto do TikTok Ads pode estar incompleto: última atualização em ' || to_char(s.sincronizado_em at time zone 'America/Sao_Paulo', 'DD/MM/YYYY') || '.', 'ir', 'trafego');
  end if;
  if anuncios = 0 then avisos := avisos || to_jsonb('Nenhum gasto com anúncios registrado neste mês. Se houve, lance em Tráfego pago → Gastos.'::text); end if;
  if x.atrasados > 0 then avisos := avisos || to_jsonb(x.atrasados || ' venda(s) ou estorno(s) de meses já fechados entraram aqui, porque chegaram depois do fechamento.'); end if;

  return jsonb_build_object(
    'vendas_loja', x.vendas_loja, 'pedidos', x.pedidos, 'vendas_avulsas', x.vendas_avulsas, 'avulsas_qtd', x.avulsas_qtd,
    'estornos', x.estornos + d.estornos, 'estornos_qtd', x.estornos_qtd + d.estornos_qtd,
    'receita', x.vendas_loja + x.vendas_avulsas - x.estornos - d.estornos,
    'custo_produtos', x.custo_produtos + x.custo_avulsas, 'taxas', taxas, 'taxas_estimadas', x.taxas_estimadas, 'taxas_reais', m.taxas_reais_cents is not null,
    'impostos', x.impostos, 'frete', envio, 'frete_estimado', x.frete_estimado, 'frete_real', m.frete_real_cents is not null,
    'anuncios', anuncios, 'custo_fixo', c.custo_fixo_mes_cents, 'despesas_empresa', d.empresa, 'despesas_socios', d.socios, 'ajustes', d.ajustes,
    'lucro', lucro, 'provisorio', jsonb_array_length(pend) > 0, 'pendencias', pend, 'avisos', avisos,
    'atrasados', x.atrasados, 'atrasados_valor', x.atrasados_valor);
end $$;

/** Divide centavos pelos percentuais. A soma das partes é sempre igual ao total. */
create function sports.socios_dividir(total bigint, divisao bigint)
returns table (socio_id uuid, nome text, percentual_bp integer, valor_cents bigint)
language sql stable security definer set search_path = '' as $$
  with base as (
    select i.socio_id, s.nome, i.percentual_bp, s.criado_em, total * i.percentual_bp / 10000 piso, total * i.percentual_bp % 10000 resto
    from sports.socios_divisao_itens i join sports.socios s on s.id = i.socio_id where i.divisao_id = divisao),
  ordem as (
    select b.*, row_number() over (order by b.resto desc, b.percentual_bp desc, b.criado_em, b.socio_id) n, total - sum(b.piso) over () sobra from base b)
  select o.socio_id, o.nome, o.percentual_bp, (o.piso + case when o.n <= o.sobra then 1 else 0 end)::bigint from ordem o order by o.percentual_bp desc, o.criado_em, o.socio_id
$$;

/** Situação de cada sócio: só conta lucro de mês fechado e lançamento não anulado. */
create function sports.socios_acerto() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'nome', s.nome, 'ativo', s.ativo,
      'aportes', l.aportes, 'devolucoes', l.devolucoes, 'investido', l.aportes - l.devolucoes,
      'despesas', l.despesas, 'reembolsos', l.reembolsos, 'reembolso_pendente', l.despesas - l.reembolsos,
      'lucro', p.lucro, 'repassado', l.repasses, 'saldo_lucro', p.lucro - l.repasses,
      'a_pagar', greatest(p.lucro - l.repasses, 0) + l.despesas - l.reembolsos) order by s.criado_em, s.id), '[]')
  from sports.socios s
  cross join lateral (
    select coalesce(sum(valor_cents) filter (where tipo = 'aporte'), 0)::bigint aportes,
           coalesce(sum(valor_cents) filter (where tipo = 'devolucao_aporte'), 0)::bigint devolucoes,
           coalesce(sum(valor_cents) filter (where tipo = 'despesa_socio'), 0)::bigint despesas,
           coalesce(sum(valor_cents) filter (where tipo = 'reembolso'), 0)::bigint reembolsos,
           coalesce(sum(valor_cents) filter (where tipo = 'repasse'), 0)::bigint repasses
    from sports.socios_lancamentos where socio_id = s.id and anulado_em is null) l
  cross join lateral (
    select coalesce(sum(x.valor_cents), 0)::bigint lucro from sports.socios_fechamento_partes x
    join sports.socios_fechamentos f on f.id = x.fechamento_id and f.situacao = 'fechado' where x.socio_id = s.id) p
$$;

revoke all on function sports.socios_divisao_100(), sports.socios_imutavel(), sports.socios_reais(bigint), sports.socios_itens(date),
  sports.socios_apurar(date), sports.socios_dividir(bigint, bigint), sports.socios_acerto() from public, anon, authenticated;

-- ======================================================================= PAINEL: LEITURA
create function sports.socios_resumo(pedido_mes date, gestor boolean) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  hoje date := (now() at time zone 'America/Sao_Paulo')::date;
  mes_atual date := date_trunc('month', hoje)::date;
  primeiro date;
  ultimo date;
  mes date;
  f sports.socios_fechamentos;
  ap jsonb;
  v_divisao bigint;
  v_anterior bigint;
  v_disponivel bigint;
begin
  select min(competencia), max(competencia) into primeiro, ultimo from sports.socios_fechamentos where situacao = 'fechado';
  mes := coalesce(pedido_mes, least((ultimo + interval '1 month')::date, mes_atual), mes_atual);
  if mes > mes_atual then raise exception 'Este mês ainda não começou.'; end if;
  select * into f from sports.socios_fechamentos where competencia = mes and situacao = 'fechado';
  if f.id is null then
    ap := sports.socios_apurar(mes);
    select prejuizo_final_cents into v_anterior from sports.socios_fechamentos where competencia = ultimo and situacao = 'fechado' and ultimo < mes;
    v_anterior := coalesce(v_anterior, 0);
    v_disponivel := greatest((ap->>'lucro')::bigint - v_anterior, 0);
    select id into v_divisao from sports.socios_divisoes where vigencia <= mes order by vigencia desc limit 1;
  end if;
  return jsonb_build_object(
    'mes', to_char(mes, 'YYYY-MM'), 'mes_atual', to_char(mes_atual, 'YYYY-MM'), 'hoje', hoje, 'gestor', gestor,
    'ultimo_fechado', to_char(ultimo, 'YYYY-MM'),
    'situacao', case when f.id is not null then 'fechado' when mes >= mes_atual then 'em_andamento'
                     when ultimo is null or mes = ultimo + interval '1 month' then 'a_fechar'
                     when mes < primeiro then 'antes_do_inicio' else 'aguarda_anterior' end,
    'apuracao', coalesce(ap, f.numeros),
    'prejuizo_anterior', case when f.id is null then v_anterior else f.prejuizo_anterior_cents end,
    'disponivel', case when f.id is null then v_disponivel else f.reserva_cents + f.distribuido_cents end,
    'fechamento', case when f.id is not null then to_jsonb(f) - 'numeros' || jsonb_build_object('fechado_por', sports.email_admin(f.fechado_por)) end,
    'partes', case when f.id is not null then (select coalesce(jsonb_agg(jsonb_build_object('id', p.socio_id, 'nome', p.nome, 'percentual_bp', p.percentual_bp, 'valor', p.valor_cents) order by p.percentual_bp desc, p.nome), '[]') from sports.socios_fechamento_partes p where p.fechamento_id = f.id)
                   when v_divisao is null then '[]'::jsonb
                   else (select coalesce(jsonb_agg(jsonb_build_object('id', p.socio_id, 'nome', p.nome, 'percentual_bp', p.percentual_bp, 'valor', p.valor_cents)), '[]') from sports.socios_dividir(v_disponivel, v_divisao) p) end,
    'tem_divisao', f.id is not null or v_divisao is not null,
    -- Conferência com a tela Relatórios, que tira a venda estornada do mês dela e soma todo Pix avulso como venda.
    'relatorios', case when f.id is null then (select (g->>'pedidos_valor')::bigint + (g->>'pix_avulso')::bigint
                    from public.sc_relatorios('geral', jsonb_build_object('inicio', mes, 'fim', (mes + interval '1 month')::date - 1)) g) end,
    'versoes', (select coalesce(jsonb_agg(jsonb_build_object('fechado_em', v.fechado_em, 'reaberto_em', v.reaberto_em, 'motivo', v.reaberto_motivo, 'lucro', v.lucro_cents) order by v.id desc), '[]')
                from sports.socios_fechamentos v where v.competencia = mes and v.situacao = 'reaberto'),
    'meses', (select coalesce(jsonb_agg(jsonb_build_object('mes', to_char(v.competencia, 'YYYY-MM'), 'lucro', v.lucro_cents, 'reserva', v.reserva_cents,
                'distribuido', v.distribuido_cents, 'prejuizo_final', v.prejuizo_final_cents, 'provisorio', v.provisorio) order by v.competencia desc), '[]')
              from sports.socios_fechamentos v where v.situacao = 'fechado'),
    'reserva_total', (select coalesce(sum(v.reserva_cents), 0) from sports.socios_fechamentos v where v.situacao = 'fechado'),
    'acerto', sports.socios_acerto(),
    'divisoes', (select coalesce(jsonb_agg(jsonb_build_object('vigencia', to_char(v.vigencia, 'YYYY-MM'), 'editavel', ultimo is null or v.vigencia > ultimo,
                   'itens', (select jsonb_agg(jsonb_build_object('id', i.socio_id, 'nome', s.nome, 'percentual_bp', i.percentual_bp) order by i.percentual_bp desc, s.criado_em)
                             from sports.socios_divisao_itens i join sports.socios s on s.id = i.socio_id where i.divisao_id = v.id)) order by v.vigencia desc), '[]') from sports.socios_divisoes v),
    'valores_reais', (select jsonb_build_object('taxas', r.taxas_reais_cents, 'frete', r.frete_real_cents) from sports.socios_meses r where r.competencia = mes),
    'pix', (select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'valor', a.amount_cents, 'descricao', a.description, 'pago', a.paid_at, 'situacao', x.situacao,
              'custo', x.custo_cents, 'pedido', (select o.order_number::text from sports.orders o where o.id = x.order_id), 'estornado', a.status = 'refunded',
              'travado', exists (select 1 from sports.socios_fechamento_itens i where i.ativo and i.ref = a.id),
              -- Pedido manual de mesmo valor, pago até 7 dias antes ou depois: provável duplicidade.
              'sugestao', case when x.situacao is null then (select o.order_number::text from sports.payments p join sports.orders o on o.id = p.order_id
                where p.provider = 'manual' and p.status = 'paid' and p.amount_cents = a.amount_cents and p.paid_at between a.paid_at - interval '7 days' and a.paid_at + interval '7 days'
                  and not exists (select 1 from sports.socios_pix z where z.order_id = o.id)
                order by abs(extract(epoch from p.paid_at - a.paid_at)) limit 1) end) order by a.paid_at desc), '[]')
            from sports.pix_avulso a left join sports.socios_pix x on x.pix_id = a.id
            where a.status in ('paid', 'refunded') and a.paid_at >= (mes::timestamp at time zone 'America/Sao_Paulo')
              and a.paid_at < ((mes + interval '1 month')::timestamp at time zone 'America/Sao_Paulo')));
end $$;

/** Lançamentos e partes do lucro de mês fechado. Base da lista e do CSV. */
create function sports.socios_extrato(quem uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  with u as (select max(competencia) ultimo from sports.socios_fechamentos where situacao = 'fechado')
  select coalesce(jsonb_agg(to_jsonb(t) order by t.dia desc, t.criado_em desc), '[]') from (
    select x.id::text id, x.tipo, x.socio_id, s.nome socio, x.valor_cents valor, x.dia, x.observacao, x.categoria, x.entra_no_resultado, x.sentido,
           x.despesa_id, (select o.order_number::text from sports.orders o where o.id = x.order_id) pedido, x.criado_em, sports.email_admin(x.criado_por) por,
           x.anulado_em, x.anulado_motivo, coalesce(x.entra_no_resultado and x.dia < u.ultimo + interval '1 month', false) travado,
           case when x.tipo = 'despesa_socio' then x.valor_cents - coalesce((select sum(y.valor_cents) from sports.socios_lancamentos y where y.despesa_id = x.id and y.anulado_em is null), 0) end pendente,
           (select coalesce(jsonb_agg(jsonb_build_object('id', k.id, 'nome', k.nome, 'tipo', k.tipo) order by k.enviado_em), '[]') from sports.socios_comprovantes k where k.lancamento_id = x.id) comprovantes
    from sports.socios_lancamentos x cross join u left join sports.socios s on s.id = x.socio_id where quem is null or x.socio_id = quem
    union all
    select 'lucro-' || p.fechamento_id || '-' || p.socio_id, 'lucro', p.socio_id, p.nome, p.valor_cents, (g.competencia + interval '1 month')::date - 1,
           'Parte do lucro de ' || to_char(g.competencia, 'MM/YYYY') || ' (' || sports.socios_reais(p.percentual_bp) || '%)',
           null, false, null, null, null, g.fechado_em, sports.email_admin(g.fechado_por), null, null, true, null, '[]'::jsonb
    from sports.socios_fechamento_partes p join sports.socios_fechamentos g on g.id = p.fechamento_id and g.situacao = 'fechado'
    where quem is null or p.socio_id = quem) t
$$;
revoke all on function sports.socios_resumo(date, boolean), sports.socios_extrato(uuid) from public, anon, authenticated;

-- ======================================================================= PAINEL: AÇÕES
create function public.sc_socios(acao text, dados jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  perfil text;
  gestor boolean;
  hoje date := (now() at time zone 'America/Sao_Paulo')::date;
  mes_atual date := date_trunc('month', hoje)::date;
  ultimo date;
  mes date;
  f sports.socios_fechamentos;
  l sports.socios_lancamentos;
  alvo sports.socios_lancamentos;
  px sports.pix_avulso;
  ap jsonb;
  r jsonb;
  antes jsonb;
  v_id uuid;
  v_ordem uuid;
  v_divisao bigint;
  v_valor bigint;
  v_saldo bigint;
  v_anterior bigint;
  v_disponivel bigint;
  v_reserva bigint;
  v_texto text;
  v_bytes bytea;
  v_hex text;
begin
  -- Mesma permissão "financeiro" de sc_painel('acesso').
  select role::text into perfil from sports.admins where active and subject_id = auth.uid();
  if perfil is null or perfil not in ('superadmin', 'store_admin', 'financeiro') then raise insufficient_privilege; end if;
  gestor := perfil in ('superadmin', 'store_admin');
  if acao in ('salvar_socio', 'salvar_divisao', 'apagar_divisao', 'fechar', 'reabrir') and not gestor then raise insufficient_privilege; end if;
  -- Uma gravação por vez: saldo conferido e gravado sem outra pessoa no meio.
  if acao not in ('resumo', 'extrato', 'comprovante') then perform pg_advisory_xact_lock(60060060); end if;
  select max(competencia) into ultimo from sports.socios_fechamentos where situacao = 'fechado';
  if nullif(dados->>'mes', '') is not null then
    if dados->>'mes' !~ '^20[0-9]{2}-(0[1-9]|1[0-2])$' then raise exception 'Mês inválido.'; end if;
    mes := ((dados->>'mes') || '-01')::date;
  end if;

  if acao = 'resumo' then
    return sports.socios_resumo(mes, gestor);

  elsif acao = 'extrato' then
    return sports.socios_extrato(nullif(dados->>'socio', '')::uuid);

  elsif acao = 'salvar_socio' then
    v_texto := regexp_replace(btrim(coalesce(dados->>'nome', '')), '\s+', ' ', 'g');
    if length(v_texto) not between 2 and 120 then raise exception 'Informe o nome do sócio.'; end if;
    v_id := nullif(dados->>'id', '')::uuid;
    if exists (select 1 from sports.socios where lower(btrim(nome)) = lower(v_texto) and id is distinct from v_id) then raise exception 'Já existe um sócio com este nome.'; end if;
    if v_id is null then
      insert into sports.socios (nome) values (v_texto) returning id, to_jsonb(socios) into v_id, r;
    else
      select to_jsonb(s) into antes from sports.socios s where id = v_id;
      if antes is null then raise exception 'Sócio não encontrado.'; end if;
      if coalesce((dados->>'ativo')::boolean, true) = false and exists (
        select 1 from sports.socios_divisao_itens i join sports.socios_divisoes d on d.id = i.divisao_id where i.socio_id = v_id
          and d.vigencia >= coalesce((select max(vigencia) from sports.socios_divisoes where vigencia <= mes_atual), '2000-01-01'::date)) then
        raise exception 'Este sócio está na divisão do lucro atual. Crie uma nova divisão sem ele antes de desativar.';
      end if;
      update sports.socios set nome = v_texto, ativo = coalesce((dados->>'ativo')::boolean, true) where id = v_id returning to_jsonb(socios) into r;
    end if;
    insert into sports.admin_audit (actor_id, action, entity_id, antes, depois) values (auth.uid(), 'socios.socio', v_id::text, antes, r);
    return r;

  elsif acao = 'salvar_divisao' then
    if mes is null then raise exception 'Informe o mês em que a divisão começa a valer.'; end if;
    if mes <= ultimo then raise exception 'O mês % já foi fechado e guarda os percentuais dele. A nova divisão vale a partir de %.', to_char(mes, 'MM/YYYY'), to_char(ultimo + interval '1 month', 'MM/YYYY'); end if;
    if jsonb_typeof(dados->'itens') is distinct from 'array' then raise exception 'Informe o percentual de cada sócio.'; end if;
    if jsonb_array_length(dados->'itens') = 0 then raise exception 'Informe o percentual de cada sócio.'; end if;
    if exists (select 1 from jsonb_array_elements(dados->'itens') x where coalesce(x->>'percentual_bp', '') !~ '^[0-9]{1,5}$') then raise exception 'Percentual inválido (de 0,01%% a 100%%).'; end if;
    if exists (select 1 from jsonb_array_elements(dados->'itens') x where (x->>'percentual_bp')::integer not between 1 and 10000) then raise exception 'Percentual inválido (de 0,01%% a 100%%).'; end if;
    if (select count(distinct x->>'id') from jsonb_array_elements(dados->'itens') x) <> jsonb_array_length(dados->'itens') then raise exception 'O mesmo sócio aparece duas vezes na divisão.'; end if;
    if exists (select 1 from jsonb_array_elements(dados->'itens') x where not exists (select 1 from sports.socios s where s.id::text = x->>'id' and s.ativo)) then raise exception 'Sócio não encontrado ou inativo.'; end if;
    select sum((x->>'percentual_bp')::integer) into v_valor from jsonb_array_elements(dados->'itens') x;
    if v_valor <> 10000 then raise exception 'Os percentuais somam %. Precisam somar 100%%.', sports.socios_reais(v_valor) || '%'; end if;
    select d.id, (select jsonb_object_agg(i.socio_id, i.percentual_bp) from sports.socios_divisao_itens i where i.divisao_id = d.id) into v_divisao, antes from sports.socios_divisoes d where d.vigencia = mes;
    if v_divisao is null then insert into sports.socios_divisoes (vigencia, criado_por) values (mes, auth.uid()) returning id into v_divisao;
    else delete from sports.socios_divisao_itens where divisao_id = v_divisao; end if;
    insert into sports.socios_divisao_itens (divisao_id, socio_id, percentual_bp)
      select v_divisao, (x->>'id')::uuid, (x->>'percentual_bp')::integer from jsonb_array_elements(dados->'itens') x;
    insert into sports.admin_audit (actor_id, action, entity_id, antes, depois) values (auth.uid(), 'socios.divisao', to_char(mes, 'YYYY-MM'), antes,
      (select jsonb_object_agg(i.socio_id, i.percentual_bp) from sports.socios_divisao_itens i where i.divisao_id = v_divisao));
    return jsonb_build_object('ok', true);

  elsif acao = 'apagar_divisao' then
    if mes <= ultimo then raise exception 'Esta divisão já foi usada em um mês fechado.'; end if;
    select d.id, (select jsonb_object_agg(i.socio_id, i.percentual_bp) from sports.socios_divisao_itens i where i.divisao_id = d.id) into v_divisao, antes from sports.socios_divisoes d where d.vigencia = mes;
    if v_divisao is null then raise exception 'Divisão não encontrada.'; end if;
    delete from sports.socios_divisoes where id = v_divisao;
    insert into sports.admin_audit (actor_id, action, entity_id, antes) values (auth.uid(), 'socios.divisao_apagada', to_char(mes, 'YYYY-MM'), antes);
    return jsonb_build_object('ok', true);

  elsif acao = 'lancar' then
    l.id := nullif(dados->>'id', '')::uuid;
    if l.id is null then raise exception 'Lançamento sem identificação.'; end if;
    l.tipo := dados->>'tipo';
    l.socio_id := nullif(dados->>'socio', '')::uuid;
    if coalesce(dados->>'valor_cents', '') !~ '^[0-9]{1,12}$' then raise exception 'Informe um valor maior que zero.'; end if;
    l.valor_cents := (dados->>'valor_cents')::bigint;
    if l.valor_cents not between 1 and 100000000000 then raise exception 'Informe um valor maior que zero.'; end if;
    l.dia := nullif(dados->>'dia', '')::date;
    l.observacao := nullif(btrim(coalesce(dados->>'observacao', '')), '');
    -- Clique repetido: devolve o que já foi gravado, sem duplicar.
    select * into alvo from sports.socios_lancamentos where id = l.id;
    if found then
      if alvo.tipo is distinct from l.tipo or alvo.valor_cents <> l.valor_cents or alvo.dia is distinct from l.dia then raise exception 'Este lançamento já foi gravado com outros dados. Recarregue a tela.'; end if;
      return jsonb_build_object('id', l.id, 'repetido', true);
    end if;
    if l.tipo is null or l.tipo not in ('aporte', 'despesa_socio', 'reembolso', 'devolucao_aporte', 'repasse', 'despesa_empresa', 'estorno', 'ajuste') then raise exception 'Escolha o tipo do lançamento.'; end if;
    if l.dia is null or l.dia < '2020-01-01' then raise exception 'Informe a data.'; end if;
    if l.dia > hoje then raise exception 'A data não pode ser no futuro.'; end if;
    if length(l.observacao) > 500 then raise exception 'A observação vai até 500 caracteres.'; end if;
    if l.tipo in ('aporte', 'despesa_socio', 'devolucao_aporte', 'repasse') then
      if not exists (select 1 from sports.socios where id = l.socio_id) then raise exception 'Escolha o sócio.'; end if;
      if l.tipo in ('aporte', 'despesa_socio') and not exists (select 1 from sports.socios where id = l.socio_id and ativo) then raise exception 'Este sócio está inativo.'; end if;
    else l.socio_id := null; end if;

    if l.tipo in ('despesa_socio', 'despesa_empresa') then
      l.categoria := dados->>'categoria';
      if l.categoria is null or l.categoria not in ('estoque', 'frete', 'anuncios', 'taxas', 'impostos', 'ferramentas', 'equipe', 'embalagem', 'outras') then raise exception 'Escolha a categoria da despesa.'; end if;
      if l.observacao is null then raise exception 'Descreva a despesa na observação.'; end if;
      -- Estoque, envio, anúncios, taxas e impostos já entram no resultado pelo cálculo automático.
      l.entra_no_resultado := coalesce((dados->>'entra_no_resultado')::boolean, l.categoria not in ('estoque', 'frete', 'anuncios', 'taxas', 'impostos'));
      if l.tipo = 'despesa_empresa' and not l.entra_no_resultado then raise exception 'Este custo já entra no resultado pelo cálculo automático: não precisa lançar.'; end if;
    elsif l.tipo = 'reembolso' then
      l.despesa_id := nullif(dados->>'despesa', '')::uuid;
      select * into alvo from sports.socios_lancamentos where id = l.despesa_id and tipo = 'despesa_socio' and anulado_em is null;
      if not found then raise exception 'Escolha a despesa que está sendo reembolsada.'; end if;
      l.socio_id := alvo.socio_id;
      if l.dia < alvo.dia then raise exception 'O reembolso não pode ser antes da despesa.'; end if;
      select alvo.valor_cents - coalesce(sum(valor_cents), 0) into v_saldo from sports.socios_lancamentos where despesa_id = l.despesa_id and anulado_em is null;
      if l.valor_cents > v_saldo then raise exception 'O reembolso passa do que falta desta despesa (R$ %).', sports.socios_reais(v_saldo); end if;
    elsif l.tipo = 'devolucao_aporte' then
      select coalesce(sum(case tipo when 'aporte' then valor_cents else -valor_cents end), 0) into v_saldo from sports.socios_lancamentos
        where socio_id = l.socio_id and tipo in ('aporte', 'devolucao_aporte') and anulado_em is null;
      if l.valor_cents > v_saldo then raise exception 'A devolução passa do valor investido por este sócio (R$ %).', sports.socios_reais(v_saldo); end if;
    elsif l.tipo = 'repasse' then
      select (x->>'saldo_lucro')::bigint into v_saldo from jsonb_array_elements(sports.socios_acerto()) x where x->>'id' = l.socio_id::text;
      if l.valor_cents > v_saldo and not coalesce((dados->>'antecipacao')::boolean, false) then
        raise exception 'O repasse passa do lucro a receber (R$ %). Para registrar um adiantamento, marque "É adiantamento de lucro".', sports.socios_reais(greatest(v_saldo, 0));
      end if;
    elsif l.tipo = 'estorno' then
      l.entra_no_resultado := true;
      select o.id into l.order_id from sports.orders o where o.order_number::text = btrim(coalesce(dados->>'pedido', ''));
      if l.order_id is null then raise exception 'Informe o número do pedido estornado.'; end if;
      if exists (select 1 from sports.payments where order_id = l.order_id and status = 'refunded') then raise exception 'O estorno deste pedido já veio do gateway e entra sozinho no resultado.'; end if;
      select coalesce((select sum(amount_cents) from sports.payments where order_id = l.order_id and status = 'paid'), 0)
           - coalesce((select sum(valor_cents) from sports.socios_lancamentos where order_id = l.order_id and tipo = 'estorno' and anulado_em is null), 0) into v_saldo;
      if v_saldo <= 0 then raise exception 'Este pedido não tem valor pago para estornar.'; end if;
      if l.valor_cents > v_saldo then raise exception 'O estorno passa do valor pago neste pedido (R$ %).', sports.socios_reais(v_saldo); end if;
    elsif l.tipo = 'ajuste' then
      l.entra_no_resultado := true;
      l.sentido := dados->>'sentido';
      if l.sentido is null or l.sentido not in ('credito', 'debito') then raise exception 'Escolha se o ajuste aumenta ou diminui o resultado.'; end if;
      if l.observacao is null or length(l.observacao) < 5 then raise exception 'Explique o motivo do ajuste na observação.'; end if;
    end if;
    l.entra_no_resultado := coalesce(l.entra_no_resultado, false);
    if l.entra_no_resultado and l.dia < ultimo + interval '1 month' then
      raise exception 'O mês % já foi fechado. Lance com data do mês aberto e explique na observação, ou reabra o último mês.', to_char(l.dia, 'MM/YYYY');
    end if;
    insert into sports.socios_lancamentos (id, tipo, socio_id, valor_cents, dia, observacao, categoria, entra_no_resultado, sentido, despesa_id, order_id, criado_por)
      values (l.id, l.tipo, l.socio_id, l.valor_cents, l.dia, l.observacao, l.categoria, l.entra_no_resultado, l.sentido, l.despesa_id, l.order_id, auth.uid())
      returning jsonb_strip_nulls(to_jsonb(socios_lancamentos)) into r;
    insert into sports.admin_audit (actor_id, action, entity_id, depois) values (auth.uid(), 'socios.' || l.tipo, l.id::text, r);
    return jsonb_build_object('id', l.id);

  elsif acao = 'anular' then
    select * into l from sports.socios_lancamentos where id = (dados->>'id')::uuid for update;
    if not found or l.anulado_em is not null then raise exception 'Lançamento não encontrado ou já anulado.'; end if;
    v_texto := btrim(coalesce(dados->>'motivo', ''));
    if length(v_texto) not between 5 and 300 then raise exception 'Explique o motivo da anulação.'; end if;
    if l.entra_no_resultado and l.dia < ultimo + interval '1 month' then raise exception 'Este lançamento faz parte de um mês fechado. Corrija com um ajuste no mês aberto ou reabra o último mês.'; end if;
    if l.tipo = 'despesa_socio' and exists (select 1 from sports.socios_lancamentos where despesa_id = l.id and anulado_em is null) then raise exception 'Esta despesa já tem reembolso. Anule o reembolso primeiro.'; end if;
    if l.tipo = 'aporte' then
      select coalesce(sum(case tipo when 'aporte' then valor_cents else -valor_cents end), 0) - l.valor_cents into v_saldo from sports.socios_lancamentos
        where socio_id = l.socio_id and tipo in ('aporte', 'devolucao_aporte') and anulado_em is null;
      if v_saldo < 0 then raise exception 'Parte deste aporte já foi devolvida. Anule a devolução primeiro.'; end if;
    end if;
    update sports.socios_lancamentos set anulado_em = now(), anulado_por = auth.uid(), anulado_motivo = v_texto where id = l.id;
    insert into sports.admin_audit (actor_id, action, entity_id, antes, depois) values (auth.uid(), 'socios.anular', l.id::text,
      jsonb_build_object('tipo', l.tipo, 'valor_cents', l.valor_cents, 'dia', l.dia), jsonb_build_object('motivo', v_texto));
    return jsonb_build_object('ok', true);

  elsif acao = 'anexar' then
    select * into l from sports.socios_lancamentos where id = (dados->>'id')::uuid;
    if not found then raise exception 'Lançamento não encontrado.'; end if;
    if (select count(*) from sports.socios_comprovantes where lancamento_id = l.id) >= 5 then raise exception 'Este lançamento já tem 5 comprovantes.'; end if;
    if length(coalesce(dados->>'conteudo', '')) not between 16 and 4200000 then raise exception 'O comprovante precisa ter até 3 MB.'; end if;
    begin v_bytes := decode(dados->>'conteudo', 'base64'); exception when others then raise exception 'Arquivo inválido.'; end;
    if octet_length(v_bytes) not between 12 and 3145728 then raise exception 'O comprovante precisa ter até 3 MB.'; end if;
    -- O tipo vem do conteúdo do arquivo, não do nome.
    v_hex := encode(substring(v_bytes from 1 for 12), 'hex');
    v_texto := case when v_hex like '255044462d%' then 'application/pdf' when v_hex like 'ffd8ff%' then 'image/jpeg'
                    when v_hex like '89504e470d0a1a0a%' then 'image/png' when v_hex like '52494646________57454250' then 'image/webp' end;
    if v_texto is null then raise exception 'Envie o comprovante em PDF, JPG, PNG ou WebP.'; end if;
    insert into sports.socios_comprovantes (lancamento_id, nome, tipo, conteudo, enviado_por)
      values (l.id, coalesce(nullif(left(regexp_replace(btrim(coalesce(dados->>'nome', '')), '[^[:alnum:] ._-]', '_', 'g'), 120), ''), 'comprovante'), v_texto, v_bytes, auth.uid()) returning id into v_id;
    insert into sports.admin_audit (actor_id, action, entity_id, depois) values (auth.uid(), 'socios.comprovante', l.id::text, jsonb_build_object('comprovante', v_id, 'tipo', v_texto));
    return jsonb_build_object('id', v_id);

  elsif acao = 'comprovante' then
    select jsonb_build_object('nome', k.nome, 'tipo', k.tipo, 'conteudo', translate(encode(k.conteudo, 'base64'), E'\n', '')) into r
      from sports.socios_comprovantes k where k.id = (dados->>'id')::uuid;
    if r is null then raise exception 'Comprovante não encontrado.'; end if;
    insert into sports.admin_audit (actor_id, action, entity_id) values (auth.uid(), 'socios.comprovante_ver', dados->>'id');
    return r;

  elsif acao = 'classificar_pix' then
    select * into px from sports.pix_avulso where id = (dados->>'id')::uuid and status in ('paid', 'refunded') and paid_at is not null;
    if not found then raise exception 'Pix não encontrado ou não pago.'; end if;
    if exists (select 1 from sports.socios_fechamento_itens where ativo and ref = px.id) then raise exception 'Este Pix já entrou em um mês fechado. Corrija com um ajuste no mês aberto.'; end if;
    v_texto := dados->>'situacao';
    if v_texto is null or v_texto not in ('venda', 'pedido', 'nao_venda') then raise exception 'Escolha o que é este Pix.'; end if;
    if v_texto = 'pedido' then
      select o.id into v_ordem from sports.orders o where o.order_number::text = btrim(coalesce(dados->>'pedido', ''));
      if v_ordem is null then raise exception 'Pedido não encontrado.'; end if;
      select coalesce((select sum(amount_cents) from sports.payments where order_id = v_ordem and status in ('paid', 'refunded')), 0)
           - coalesce((select sum(a.amount_cents) from sports.socios_pix x join sports.pix_avulso a on a.id = x.pix_id where x.order_id = v_ordem and x.pix_id <> px.id), 0) into v_saldo;
      if px.amount_cents > v_saldo then raise exception 'O pedido não tem pagamento registrado que cubra este Pix: ligar os dois faria a venda sumir do resultado.'; end if;
    end if;
    if v_texto = 'venda' and nullif(dados->>'custo_cents', '') is not null then
      if dados->>'custo_cents' !~ '^[0-9]{1,11}$' then raise exception 'Custo inválido.'; end if;
      v_valor := (dados->>'custo_cents')::bigint;
    end if;
    select to_jsonb(x) into antes from sports.socios_pix x where pix_id = px.id;
    insert into sports.socios_pix (pix_id, situacao, order_id, custo_cents, atualizado_por) values (px.id, v_texto, v_ordem, v_valor, auth.uid())
      on conflict (pix_id) do update set situacao = excluded.situacao, order_id = excluded.order_id, custo_cents = excluded.custo_cents, atualizado_por = excluded.atualizado_por, atualizado_em = now()
      returning to_jsonb(socios_pix) into r;
    insert into sports.admin_audit (actor_id, action, entity_id, antes, depois) values (auth.uid(), 'socios.pix', px.id::text, antes, r);
    return jsonb_build_object('ok', true);

  elsif acao = 'salvar_mes' then
    if mes is null or mes > mes_atual then raise exception 'Mês inválido.'; end if;
    if exists (select 1 from sports.socios_fechamentos where competencia = mes and situacao = 'fechado') then raise exception 'Este mês já foi fechado.'; end if;
    if coalesce(dados->>'taxas_cents', '') !~ '^[0-9]{0,11}$' or coalesce(dados->>'frete_cents', '') !~ '^[0-9]{0,11}$' then raise exception 'Valor inválido.'; end if;
    select to_jsonb(x) into antes from sports.socios_meses x where competencia = mes;
    insert into sports.socios_meses (competencia, taxas_reais_cents, frete_real_cents, atualizado_por)
      values (mes, nullif(dados->>'taxas_cents', '')::bigint, nullif(dados->>'frete_cents', '')::bigint, auth.uid())
      on conflict (competencia) do update set taxas_reais_cents = excluded.taxas_reais_cents, frete_real_cents = excluded.frete_real_cents, atualizado_por = excluded.atualizado_por, atualizado_em = now()
      returning to_jsonb(socios_meses) into r;
    insert into sports.admin_audit (actor_id, action, entity_id, antes, depois) values (auth.uid(), 'socios.valores_reais', to_char(mes, 'YYYY-MM'), antes, r);
    return jsonb_build_object('ok', true);

  elsif acao = 'fechar' then
    if mes is null then raise exception 'Informe o mês.'; end if;
    if mes >= mes_atual then raise exception 'O mês só pode ser fechado depois que terminar.'; end if;
    if exists (select 1 from sports.socios_fechamentos where competencia = mes and situacao = 'fechado') then raise exception 'Este mês já foi fechado.'; end if;
    if ultimo is not null and mes <> ultimo + interval '1 month' then raise exception 'Feche os meses em ordem: o próximo é %.', to_char(ultimo + interval '1 month', 'MM/YYYY'); end if;
    ap := sports.socios_apurar(mes);
    if (dados->>'lucro_visto') is distinct from (ap->>'lucro') then raise exception 'Os números mudaram desde que a tela foi aberta. Confira de novo antes de fechar.'; end if;
    if (ap->>'provisorio')::boolean and not coalesce((dados->>'aceitar_provisorio')::boolean, false) then raise exception 'O resultado ainda é provisório. Resolva as pendências ou confirme que quer fechar assim.'; end if;
    select prejuizo_final_cents into v_anterior from sports.socios_fechamentos where competencia = ultimo and situacao = 'fechado';
    v_anterior := coalesce(v_anterior, 0);
    v_saldo := (ap->>'lucro')::bigint - v_anterior;
    v_disponivel := greatest(v_saldo, 0);
    if coalesce(dados->>'reserva_cents', '0') !~ '^[0-9]{1,12}$' then raise exception 'Reserva inválida.'; end if;
    v_reserva := coalesce((dados->>'reserva_cents')::bigint, 0);
    if v_reserva > v_disponivel then raise exception 'A reserva passa do lucro disponível (R$ %).', sports.socios_reais(v_disponivel); end if;
    select id into v_divisao from sports.socios_divisoes where vigencia <= mes order by vigencia desc limit 1;
    if v_divisao is null and v_disponivel > v_reserva then raise exception 'Cadastre a divisão do lucro deste mês antes de fechar.'; end if;
    -- A lista de vendas é lida antes de gravar: o próprio fechamento muda o que conta como "mês aberto".
    select coalesce(jsonb_agg(jsonb_build_object('tipo', i.tipo, 'ref', i.ref, 'valor', i.valor)), '[]') into r from sports.socios_itens(mes) i;
    insert into sports.socios_fechamentos (competencia, numeros, provisorio, lucro_cents, prejuizo_anterior_cents, reserva_cents, distribuido_cents, prejuizo_final_cents, fechado_por)
      values (mes, ap, (ap->>'provisorio')::boolean, (ap->>'lucro')::bigint, v_anterior, v_reserva, v_disponivel - v_reserva, greatest(-v_saldo, 0), auth.uid()) returning * into f;
    insert into sports.socios_fechamento_itens (fechamento_id, tipo, ref, valor_cents)
      select f.id, i->>'tipo', (i->>'ref')::uuid, (i->>'valor')::bigint from jsonb_array_elements(r) i;
    if v_divisao is not null then
      insert into sports.socios_fechamento_partes (fechamento_id, socio_id, nome, percentual_bp, valor_cents)
        select f.id, p.socio_id, p.nome, p.percentual_bp, p.valor_cents from sports.socios_dividir(f.distribuido_cents, v_divisao) p;
    end if;
    insert into sports.admin_audit (actor_id, action, entity_id, depois) values (auth.uid(), 'socios.fechar', to_char(mes, 'YYYY-MM'), to_jsonb(f) - 'numeros' || jsonb_build_object('pendencias', ap->'pendencias'));
    return jsonb_build_object('ok', true);

  elsif acao = 'reabrir' then
    if mes is null or ultimo is null or mes <> ultimo then raise exception 'Só o último mês fechado pode ser reaberto.'; end if;
    v_texto := btrim(coalesce(dados->>'motivo', ''));
    if length(v_texto) not between 5 and 300 then raise exception 'Explique o motivo da reabertura.'; end if;
    update sports.socios_fechamentos set situacao = 'reaberto', reaberto_por = auth.uid(), reaberto_em = now(), reaberto_motivo = v_texto
      where competencia = mes and situacao = 'fechado' returning * into f;
    update sports.socios_fechamento_itens set ativo = false where fechamento_id = f.id;
    insert into sports.admin_audit (actor_id, action, entity_id, antes, depois) values (auth.uid(), 'socios.reabrir', to_char(mes, 'YYYY-MM'),
      jsonb_build_object('lucro_cents', f.lucro_cents, 'distribuido_cents', f.distribuido_cents), jsonb_build_object('motivo', v_texto));
    return jsonb_build_object('ok', true);
  end if;
  raise exception 'Ação inválida.';
end $$;
revoke all on function public.sc_socios(text, jsonb) from public, anon;
grant execute on function public.sc_socios(text, jsonb) to authenticated;

notify pgrst, 'reload schema';
commit;
