// Dashboard e relatórios: somente números reais do banco. Sem dados, mostra zero ou estado vazio.
import { esc, icon, brl, num, badge, badgePedido, gatewayForma, empty, cabecalho, graficoBarras, dataHora, relativo, situacoesPedido, tabela } from './ui.js';
import { exportar } from './relatorios.js';
import { somarSerie, misturarPagos } from './pix-dashboard.mjs';
import { resultado } from './relatorios-calc.mjs';
import { abasRelatorio, renderAba, vendasExtras } from './relatorios-extra.js';

const hojeSP = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' }).format(new Date());
const somar = (iso, dias) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + dias); return d.toISOString().slice(0, 10); };
const PERIODOS = [
  ['hoje', 'Hoje', () => [hojeSP(), hojeSP(), 'day']],
  ['ontem', 'Ontem', () => [somar(hojeSP(), -1), somar(hojeSP(), -1), 'day']],
  ['7d', '7 dias', () => [somar(hojeSP(), -6), hojeSP(), 'day']],
  ['30d', '30 dias', () => [somar(hojeSP(), -29), hojeSP(), 'day']],
  ['mes', 'Este mês', () => [hojeSP().slice(0, 8) + '01', hojeSP(), 'day']],
  ['90d', '90 dias', () => [somar(hojeSP(), -89), hojeSP(), 'week']],
  ['12m', '12 meses', () => [somar(hojeSP(), -364), hojeSP(), 'month']],
];
let periodo = { chave: '30d' };
const intervalo = () => {
  if (periodo.chave === 'custom') return [periodo.inicio, periodo.fim, periodo.agrupamento || 'day'];
  return PERIODOS.find((p) => p[0] === periodo.chave)[2]();
};

function seletorPeriodo() {
  const [ini, fim, agr] = intervalo();
  return '<div class="row">' +
    `<div class="segmented" role="group" aria-label="Período">${PERIODOS.map(([k, t]) => `<button type="button" data-per="${k}" aria-pressed="${periodo.chave === k}">${t}</button>`).join('')}` +
    `<button type="button" data-per="custom" aria-label="Período personalizado" title="Período personalizado" aria-pressed="${periodo.chave === 'custom'}">${icon('calendar', 15)}</button></div></div>` +
    `<form class="period mt-1" data-custom${periodo.chave === 'custom' ? '' : ' hidden'}>` +
    `<label class="field"><span class="field-label">De</span><input type="date" name="inicio" required value="${esc(ini)}"></label>` +
    `<label class="field"><span class="field-label">Até</span><input type="date" name="fim" required value="${esc(fim)}"></label>` +
    `<label class="field"><span class="field-label">Agrupar por</span><select name="agrupamento">${[['day', 'Dia'], ['week', 'Semana'], ['month', 'Mês']].map(([v, t]) => `<option value="${v}"${agr === v ? ' selected' : ''}>${t}</option>`).join('')}</select></label>` +
    '<button class="btn btn--primary">Aplicar</button></form>';
}
function ligarPeriodo(box, ctx) {
  for (const b of box.querySelectorAll('[data-per]')) b.onclick = () => {
    if (b.dataset.per === 'custom') { box.querySelector('[data-custom]').hidden = false; for (const x of box.querySelectorAll('[data-per]')) x.setAttribute('aria-pressed', String(x === b)); return; }
    periodo = { chave: b.dataset.per }; ctx.recarregar();
  };
  const f = box.querySelector('[data-custom]');
  f.onsubmit = (e) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(f));
    if (d.fim < d.inicio) return ctx.falha(Error('A data final precisa ser depois da inicial.'));
    periodo = { chave: 'custom', ...d }; ctx.recarregar();
  };
}
const rotuloPeriodo = (iso, agr) => {
  const d = new Date(iso + 'T12:00:00Z');
  return agr === 'month' ? d.toLocaleDateString('pt-BR', { month: 'short', year: '2-digit', timeZone: 'UTC' }) : d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', timeZone: 'UTC' });
};
/** Série completa (dias sem venda aparecem com zero). */
function serieCompleta(serie, ini, fim, agr) {
  const mapa = new Map(serie.map((s) => [String(s.periodo).slice(0, 10), Number(s.recebido)]));
  if (agr !== 'day') return serie.map((s) => ({ rotulo: rotuloPeriodo(String(s.periodo).slice(0, 10), agr), valor: Number(s.recebido), dica: rotuloPeriodo(String(s.periodo).slice(0, 10), agr) + ': ' + brl(s.recebido) + ' · ' + s.pagamentos + ' pagamento(s)' }));
  const out = [];
  for (let d = ini; d <= fim && out.length < 400; d = somar(d, 1)) out.push({ rotulo: rotuloPeriodo(d, 'day'), valor: mapa.get(d) || 0, dica: rotuloPeriodo(d, 'day') + ': ' + brl(mapa.get(d) || 0) });
  return out;
}

const kpi = ({ titulo, valor, ico, tom = '', nota = '', ir = '', alerta = false }) =>
  `<${ir ? `button type="button" data-ir="${esc(ir)}"` : 'article'} class="kpi${tom ? ' kpi--' + tom : ''}${ir ? ' kpi--link' : ''}${alerta ? ' kpi--alert' : ''}">` +
  `<span class="kpi-top">${esc(titulo)}<span class="kpi-ico">${icon(ico, 18)}</span></span><strong>${valor}</strong>${nota ? `<small>${nota}</small>` : ''}</${ir ? 'button' : 'article'}>`;

export async function dashboard(box, ctx) {
  const [ini, fim, agr] = intervalo();
  const [resumo, rel, pend, cont, ativ, ger] = await Promise.all([
    ctx.rpc('resumo', { inicio: ini, fim }),
    ctx.request('/rest/v1/rpc/sc_relatorio', { inicio: ini, fim, agrupamento: agr }).catch(() => null),
    ctx.request('/rest/v1/rpc/sc_pendencias', {}).catch(() => null),
    ctx.v2('contagens').catch(() => null),
    ctx.pode('pedidos') ? ctx.v2('atividade').catch(() => null) : null,
    // Resultado (migração 051): lucro, anúncios e ROAS. Sem a migração ou sem perfil, a linha não aparece.
    ctx.request('/rest/v1/rpc/sc_relatorios', { acao: 'geral', dados: { inicio: ini, fim } }).catch(() => null),
  ]);
  // Leads do site no mesmo período (migração 031); perfis sem acesso ou banco sem a migração não mostram o card.
  const podeLeads = ['superadmin', 'store_admin', 'gerente', 'marketing', 'atendimento'].includes(ctx.role);
  const leads = podeLeads ? await ctx.request('/rest/v1/rpc/sc_leads', { acao: 'resumo', dados: { inicio: ini, fim } }).catch(() => null) : null;
  // Pix avulsos pagos (Vendas → Gerar Pix) entram na receita, no gráfico e nos últimos pagamentos. Sem acesso ou sem a migração 038, nada muda.
  const podePix = ['superadmin', 'store_admin', 'gerente', 'financeiro', 'atendimento'].includes(ctx.role);
  const pix = podePix ? await ctx.servidor('/api/painel/pix-avulso/resumo?' + new URLSearchParams({ inicio: ini, fim, agrupamento: agr })).catch(() => null) : null;
  const pixOk = Boolean(pix?.disponivel);
  if (pixOk) {
    resumo.recebido = Number(resumo.recebido) + pix.recebido;
    if (rel) { rel.anterior = Number(rel.anterior) + pix.anterior; rel.serie = somarSerie(rel.serie, pix.serie); }
    if (pend) pend.ultimos_pagos = misturarPagos(pend.ultimos_pagos, pix.ultimos, 8);
  }
  if (!ctx.ativo()) return;
  const variacao = rel && rel.anterior > 0 ? Math.round(((resumo.recebido - rel.anterior) / rel.anterior) * 100) : null;
  const delta = variacao == null ? (rel ? 'Período anterior: ' + brl(rel.anterior) : '') :
    `<span class="delta ${variacao >= 0 ? 'up' : 'down'}">${variacao >= 0 ? '▲' : '▼'} ${Math.abs(variacao)}%</span> vs. período anterior`;
  const conversao = resumo.pedidos ? Math.round((resumo.pagos / resumo.pedidos) * 100) : null;
  const vendas = [
    kpi({ titulo: 'Receita no período', valor: esc(brl(resumo.recebido)), ico: 'money', tom: 'green', nota: delta + (pixOk && pix.recebido ? `<br>Inclui ${esc(brl(pix.recebido))} de Pix avulso` : '') }),
    kpi({ titulo: 'Pedidos criados', valor: esc(num(resumo.pedidos)), ico: 'bag', nota: 'no período selecionado', ir: ctx.pode('pedidos') ? 'pedidos' : '' }),
    kpi({ titulo: 'Pedidos pagos', valor: esc(num(resumo.pagos)), ico: 'check', tom: 'green', nota: conversao == null ? 'sem pedidos no período' : conversao + '% dos pedidos criados' }),
    pixOk && kpi({ titulo: 'Pix avulsos pagos', valor: esc(brl(pix.recebido)), ico: 'money', tom: pix.quantidade ? 'green' : '', nota: num(pix.quantidade) + ' cobrança(s) paga(s) no período', ir: ['superadmin', 'store_admin', 'gerente', 'atendimento'].includes(ctx.role) ? 'gerar-pix' : '' }),
    kpi({ titulo: 'Ticket médio', valor: rel?.ticket == null ? '—' : esc(brl(rel.ticket)), ico: 'card', nota: rel ? num(rel.unidades) + ' unidade(s) vendida(s)' : '' }),
  ];
  const res = ger && resultado(ger);
  const pct = (v) => (v == null ? '—' : (v * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + '%');
  const resultadoKpis = res ? [
    kpi({ titulo: 'Lucro estimado', valor: esc(brl(res.lucro)), ico: 'sparkle', tom: res.lucro < 0 ? 'red' : 'green', nota: 'margem ' + pct(res.margem) + (ger.custo_incompleto ? ` · <span class="text-warning">${num(ger.custo_incompleto)} venda(s) sem custo cadastrado</span>` : ''), ir: 'relatorios' }),
    kpi({ titulo: 'Investimento em anúncios', valor: esc(brl(res.anuncios)), ico: 'megaphone', nota: 'TikTok sincronizado + gastos lançados', ir: ['superadmin', 'store_admin', 'gerente', 'marketing'].includes(ctx.role) ? 'trafego' : '' }),
    kpi({ titulo: 'ROAS geral', valor: res.roas == null ? '—' : esc(res.roas.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })), ico: 'chart', tom: res.roas == null ? '' : res.roas >= 2 ? 'green' : res.roas < 1 ? 'red' : 'amber', nota: 'faturamento ÷ anúncios' }),
    kpi({ titulo: 'Custos da venda', valor: esc(brl(res.custos)), ico: 'tag', nota: 'produtos, taxas, imposto e envio' + (res.fixo ? ' · fixos ' + esc(brl(res.fixo)) : '') }),
  ] : [];
  const operacao = [
    pend && kpi({ titulo: 'Aguardando processamento', valor: esc(num(pend.a_preparar)), ico: 'box', tom: pend.a_preparar ? 'amber' : '', alerta: pend.a_preparar > 0, nota: pend.em_preparacao + ' em preparação', ir: ctx.pode('pedidos') ? 'pedidos?estado=confirmed' : '' }),
    pend && kpi({ titulo: 'Pix aguardando pagamento', valor: esc(num(pend.aguardando_pix)), ico: 'clock', nota: 'cobranças ainda válidas', ir: ctx.pode('pedidos') ? 'pedidos?estado=awaiting_payment' : '' }),
    leads && kpi({ titulo: 'Leads do site', valor: esc(num(leads.periodo)), ico: 'users', tom: leads.periodo ? 'green' : '', nota: num(leads.hoje) + ' hoje · ' + num(leads.novos) + ' aguardando contato', ir: 'leads' }),
    cont && kpi({ titulo: 'Produtos publicados', valor: esc(num(cont.produtos_publicados)), ico: 'tag', nota: num(cont.produtos_rascunho) + ' em rascunho', ir: ctx.pode('catalogo') ? 'produtos' : '' }),
    cont && kpi({ titulo: 'Estoque baixo', valor: esc(num(cont.skus_estoque_baixo)), ico: 'layers', tom: cont.skus_estoque_baixo ? 'amber' : '', nota: (pend ? num(pend.skus_esgotados) + ' SKU(s) esgotado(s)' : 'SKUs com 2 ou menos'), ir: ctx.pode('catalogo') ? 'produtos?estoque=baixo' : '' }),
    cont?.avaliacoes_pendentes != null && kpi({ titulo: 'Avaliações pendentes', valor: esc(num(cont.avaliacoes_pendentes)), ico: 'star', tom: cont.avaliacoes_pendentes ? 'amber' : '', alerta: cont.avaliacoes_pendentes > 0, nota: 'aguardando moderação', ir: ['superadmin', 'store_admin', 'gerente', 'marketing', 'atendimento'].includes(ctx.role) ? 'avaliacoes?status=pending' : '' }),
    pend && pend.pagamentos_revisar > 0 && kpi({ titulo: 'Pagamentos para conferir', valor: esc(num(pend.pagamentos_revisar)), ico: 'alert', tom: 'red', alerta: true, nota: 'últimos 30 dias', ir: ctx.pode('financeiro') ? 'financeiro' : '' }),
    pend && pend.chamados_abertos > 0 && kpi({ titulo: 'Chamados em aberto', valor: esc(num(pend.chamados_abertos)), ico: 'chat', ir: ctx.pode('chamados') ? 'chamados' : '' }),
  ].filter(Boolean);

  const top = rel?.produtos?.slice(0, 5) || [];
  const maxTop = Math.max(...top.map((p) => Number(p.unidades)), 1);
  const situacoes = rel?.situacoes || [];
  const feed = (ativ || []).map((a) => a.tipo === 'pedido'
    ? `<li><span class="dot">${icon('bag', 16)}</span><div><b>Pedido #${esc(a.referencia)}</b> · ${esc((situacoesPedido[a.detalhe] || [a.detalhe])[0])}<small>${esc(dataHora(a.data))} · ${esc(relativo(a.data))}</small></div></li>`
    : `<li><span class="dot dot--star">${icon('star', 16)}</span><div><b>Nova avaliação (${esc(String(a.detalhe).split(':')[1])}★)</b> · ${esc(a.referencia)}<small>${esc(dataHora(a.data))} · ${esc(relativo(a.data))}</small></div></li>`).join('');

  box.innerHTML = cabecalho('Dashboard', 'Situação da loja com dados reais do banco. ' + esc(new Date(ini + 'T12:00:00Z').toLocaleDateString('pt-BR', { timeZone: 'UTC' })) + ' a ' + esc(new Date(fim + 'T12:00:00Z').toLocaleDateString('pt-BR', { timeZone: 'UTC' })) + '.',
    ctx.pode('pedidos') ? `<a class="btn btn--primary" href="#/pedidos">${icon('bag', 16)} Ver pedidos</a>` : '') +
    seletorPeriodo() +
    `<section class="kpis mt-2" aria-label="Vendas do período">${vendas.filter(Boolean).join('')}</section>` +
    (resultadoKpis.length ? `<section class="kpis mt-2" aria-label="Resultado do período">${resultadoKpis.join('')}</section>` : '') +
    (operacao.length ? `<h2 class="visually-hidden">Operação agora</h2><section class="kpis mt-2" aria-label="Operação agora">${operacao.join('')}</section>` : '') +
    '<div class="grid-3-1 mt-3">' +
    `<section class="card"><div class="card-head"><div><h2>Receita por ${agr === 'month' ? 'mês' : agr === 'week' ? 'semana' : 'dia'}</h2><p>Pagamentos confirmados (data do pagamento, horário de Brasília)</p></div>${ctx.pode('resumo') ? '<a class="btn btn--ghost btn--sm" href="#/relatorios">Relatórios ' + icon('chevron', 14) + '</a>' : ''}</div><div class="card-body">${rel ? graficoBarras(serieCompleta(rel.serie, ini, fim, agr), { formato: brl }) : empty({ icone: 'chart', titulo: 'Relatório indisponível para este perfil' })}</div></section>` +
    `<section class="card"><div class="card-head"><h2>Mais vendidos</h2></div><div class="card-body">${top.length ? '<ol class="rank">' + top.map((p) => `<li><b title="${esc(p.produto)}">${esc(p.produto)}</b><span class="muted">${num(p.unidades)} un.</span><span class="bar"><i class="w-${Math.max(5, Math.round((Number(p.unidades) / maxTop) * 20) * 5)}"></i></span></li>`).join('') + '</ol>' : empty({ icone: 'box', titulo: 'Nenhuma venda paga no período' })}</div></section>` +
    '</div><div class="grid-3-1 mt-3">' +
    `<section class="card"><div class="card-head"><h2>Últimos pagamentos confirmados</h2></div><div class="card-body card-body--flush">${pend ? tabela([
      { chave: 'numero', titulo: 'Pedido', html: (r) => r.avulso ? `<b>Pix avulso</b><small class="muted"> · ${esc(r.numero)}${r.nome ? ' · ' + esc(r.nome) : ''}</small>` : `<b>#${esc(r.numero)}</b>`, sort: false },
      { chave: 'pago', titulo: 'Pago em', html: (r) => esc(dataHora(r.pago)), sort: false },
      { chave: 'status', titulo: 'Situação', html: (r) => r.avulso ? badge('Pago', 'success') : badgePedido(r.status), sort: false },
      { chave: 'gateway', titulo: 'Gateway / forma', html: (r) => esc(gatewayForma(r.gateway, r.metodo)), sort: false },
      { chave: 'centavos', titulo: 'Valor', classe: 'num', html: (r) => `<b>${esc(brl(r.centavos))}</b>${r.desconto ? `<small class="muted"> (−${esc(brl(r.desconto))} cupom)</small>` : ''}`, sort: false },
    ], pend.ultimos_pagos, { vazio: 'Nenhum pagamento confirmado ainda.' }) : '<div class="card-body">' + empty({ icone: 'card', titulo: 'Sem acesso aos pagamentos' }) + '</div>'}</div></section>` +
    `<section class="card"><div class="card-head"><h2>Atividade recente</h2></div><div class="card-body">${ativ ? (feed ? `<ul class="feed">${feed}</ul>` : empty({ icone: 'clock', titulo: 'Nenhum evento ainda', texto: 'Mudanças de situação dos pedidos e avaliações enviadas pelo site aparecem aqui.' })) :
      situacoes.length ? '<ul class="feed">' + situacoes.map((s) => `<li><span class="dot">${icon('bag', 16)}</span><div><b>${num(s.quantidade)}</b> pedido(s) · ${esc((situacoesPedido[s.status] || [s.status])[0])}<small>criados no período</small></div></li>`).join('') + '</ul>' : empty({ icone: 'clock', titulo: 'Sem eventos para mostrar' })}</div></section></div>` +
    (pend ? `<p class="muted mt-2"><small>Pix nos últimos 7 dias: ${num(pend.pix_7d.gerados)} gerado(s), ${num(pend.pix_7d.pagos)} pago(s)${pend.pix_7d.gerados ? ' (' + Math.round((100 * pend.pix_7d.pagos) / pend.pix_7d.gerados) + '%)' : ''}. Conversão de visitas e abandono de carrinho exigem rastreamento de eventos, ainda não configurado.</small></p>` : '');
  ligarPeriodo(box, ctx);
  for (const b of box.querySelectorAll('[data-ir]')) b.onclick = () => ctx.ir(b.dataset.ir);
}

let abaRel = 'vendas';
export async function relatorios(box, ctx) {
  const [ini, fim, agr] = intervalo();
  const abas = abasRelatorio(ctx);
  if (!abas.some(([k]) => k === abaRel)) abaRel = 'vendas';
  const abasHtml = `<div class="tabs mt-1" role="tablist">${abas.map(([k, t]) => `<button type="button" role="tab" data-aba-rel="${k}" aria-selected="${abaRel === k}">${t}</button>`).join('')}</div>`;
  const ligarAbas = () => { for (const b of box.querySelectorAll('[data-aba-rel]')) b.onclick = () => { abaRel = b.dataset.abaRel; ctx.recarregar(); }; };
  if (abaRel !== 'vendas') {
    box.innerHTML = cabecalho('Relatórios', 'Somados no banco da loja. Exporte qualquer tabela em CSV (abre no Excel).') + abasHtml +
      (abaRel === 'estoque' ? '<p class="muted mt-1"><small>Estoque de agora, sem período.</small></p>' : seletorPeriodo()) + '<div data-aba-corpo><div class="sk mt-2"></div></div>';
    ligarAbas();
    if (abaRel !== 'estoque') ligarPeriodo(box, ctx);
    return renderAba(box.querySelector('[data-aba-corpo]'), ctx, abaRel, ini, fim);
  }
  const [resumo, r] = await Promise.all([ctx.rpc('resumo', { inicio: ini, fim }), ctx.request('/rest/v1/rpc/sc_relatorio', { inicio: ini, fim, agrupamento: agr })]);
  if (!ctx.ativo()) return;
  const estados = Object.fromEntries(Object.entries(situacoesPedido).map(([k, v]) => [k, v[0]]));
  const blocos = [
    ['Recebimentos', ['Período', 'Pagamentos', 'Valor recebido'], r.serie.map((x) => [rotuloPeriodo(String(x.periodo).slice(0, 10), agr), x.pagamentos, brl(x.recebido)])],
    ['Produtos mais vendidos', ['SKU', 'Produto', 'Unidades', 'Valor dos itens'], r.produtos.map((x) => [x.sku, x.produto, x.unidades, brl(x.valor_centavos)])],
    ['Vendas por categoria', ['Categoria', 'Unidades', 'Valor dos itens'], r.categorias.map((x) => [x.categoria, x.unidades, brl(x.valor_centavos)])],
    ['Pedidos criados por situação', ['Situação atual', 'Pedidos'], r.situacoes.map((x) => [estados[x.status] || x.status, x.quantidade])],
  ];
  box.innerHTML = cabecalho('Relatórios', 'Recebimentos consideram pagamentos com situação atual “pago” e data de pagamento no período (fuso de São Paulo). Exporte qualquer tabela em CSV.') +
    abasHtml + seletorPeriodo() +
    `<section class="kpis mt-2">${[
      kpi({ titulo: 'Recebido', valor: esc(brl(resumo.recebido)), ico: 'money', tom: 'green', nota: 'Período anterior: ' + brl(r.anterior) }),
      kpi({ titulo: 'Pedidos pagos', valor: esc(num(resumo.pagos)), ico: 'check', tom: 'green', nota: num(resumo.pedidos) + ' criado(s)' }),
      kpi({ titulo: 'Ticket médio pago', valor: r.ticket == null ? '—' : esc(brl(r.ticket)), ico: 'card' }),
      kpi({ titulo: 'Unidades vendidas', valor: esc(num(r.unidades)), ico: 'box' }),
      kpi({ titulo: 'Clientes novos', valor: esc(num(r.clientes)), ico: 'users' }),
      kpi({ titulo: 'SKUs com estoque baixo hoje', valor: esc(num(r.estoque_baixo)), ico: 'layers', tom: r.estoque_baixo ? 'amber' : '' }),
    ].join('')}</section>` +
    '<div class="grid-2 mt-3">' + blocos.map(([t, cols, linhas], i) =>
      `<section class="card"><div class="card-head"><h2>${esc(t)}</h2>${linhas.length ? `<button type="button" class="btn btn--secondary btn--sm" data-csv="${i}">${icon('download', 15)} CSV</button>` : ''}</div><div class="card-body card-body--flush">` +
      tabela(cols.map((c, j) => ({ chave: j, titulo: c, classe: j && /Valor|Unidades|Pagamentos|Pedidos/.test(c) ? 'num' : '', sort: false })), linhas.map((l) => ({ ...l })), { vazio: 'Nenhum registro no período.' }) + '</div></section>').join('') + '</div>' +
    '<div data-extras></div>';
  ligarPeriodo(box, ctx);
  ligarAbas();
  vendasExtras(box.querySelector('[data-extras]'), ctx, ini, fim);
  for (const b of box.querySelectorAll('[data-csv]')) b.onclick = () => { const [t, c, l] = blocos[Number(b.dataset.csv)]; exportar(t.toLowerCase().replaceAll(' ', '-') + '-' + ini + '-a-' + fim, c, l); };
}
