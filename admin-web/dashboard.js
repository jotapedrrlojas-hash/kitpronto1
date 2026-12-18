// Dashboard e relatórios: somente números reais do banco. Sem dados, mostra zero ou estado vazio.
import { esc, icon, brl, num, badge, badgePedido, gatewayForma, empty, cabecalho, dataHora, relativo, situacoesPedido, tabela, graficoLinha, ligarGraficos, sparkline, medidorMeta, barraProporcao, seloVariacao, painelLateral, campo, skeleton } from './ui.js';
import { periodoAnterior, baldes, encaixar, variacao, proporcoes, metaRoas } from './graficos-calc.mjs';
import { exportar } from './relatorios.js';
import { somarSerie, misturarPagos } from './pix-dashboard.mjs';
import { resultado } from './relatorios-calc.mjs';
import { abasRelatorio, renderAba, vendasExtras } from './relatorios-extra.js';
import { itensAtencao, ESTADOS_ATENCAO } from './atencao.mjs';
import { contagensFilas } from './pedidos-filas.js';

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
/** Texto da dica do gráfico: dia da semana e data, semana ou mês por extenso. */
const dataLonga = (iso, agr) => {
  const d = new Date(iso + 'T12:00:00Z');
  if (agr === 'month') return d.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  if (agr === 'week') return 'Semana de ' + d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', timeZone: 'UTC' });
  return d.toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' });
};
const eixoBrl = (c) => 'R$ ' + (c / 100).toLocaleString('pt-BR', { maximumFractionDigits: c > 0 && c < 400 ? 2 : 0 });
const CHAVE_META_ROAS = 'sc.admin.metaRoas';
const lerMetaRoas = () => { try { return metaRoas(localStorage.getItem(CHAVE_META_ROAS)); } catch { return metaRoas(null); } };
const dec2 = (v) => v.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 2 });
const TOM_SITUACAO = { info: 'info', blue: 'blue', success: 'success', warning: 'warning', danger: 'danger', neutral: 'neutral' };

/**
 * Cartão de métrica. delta: variação % contra o período anterior (selo verde/vermelho; inverso para custos).
 * antes: valor do período anterior já formatado. spark: mini-gráfico (sparkline). extra: HTML depois do número.
 */
const kpi = ({ titulo, valor, ico, tom = '', nota = '', ir = '', alerta = false, delta = null, inverso = false, antes = '', spark = '', extra = '' }) => {
  const apoio = [antes && 'antes: ' + esc(antes), nota].filter(Boolean).join(' · ');
  return `<${ir ? `button type="button" data-ir="${esc(ir)}"` : 'article'} class="kpi${tom ? ' kpi--' + tom : ''}${ir ? ' kpi--link' : ''}${alerta ? ' kpi--alert' : ''}${spark ? ' kpi--spark' : ''}">` +
    `<span class="kpi-top">${esc(titulo)}<span class="kpi-ico">${icon(ico, 18)}</span></span>` +
    `<span class="kpi-valor"><strong>${valor}</strong>${seloVariacao(delta, { inverso })}</span>` +
    (spark ? `<span class="kpi-spark">${spark}</span>` : '') + extra +
    (apoio ? `<small>${apoio}</small>` : '') + `</${ir ? 'button' : 'article'}>`;
};
/** Mini-gráfico de "antes → agora" para métricas sem série por dia (só os dois números reais). */
const sparkDois = (antes, agora, rotulo) => (antes == null || agora == null ? '' : sparkline([Number(antes), Number(agora)], { rotulo: rotulo + ': período anterior e atual' }));

export async function dashboard(box, ctx) {
  const [ini, fim, agr] = intervalo();
  // Período anterior do mesmo tamanho: as mesmas RPCs com o intervalo anterior (sem migração).
  const [pIni, pFim] = periodoAnterior(ini, fim);
  const [resumo, rel, pend, cont, ativ, ger, filas, resumoAnt, relAnt, gerAnt] = await Promise.all([
    ctx.rpc('resumo', { inicio: ini, fim }),
    ctx.request('/rest/v1/rpc/sc_relatorio', { inicio: ini, fim, agrupamento: agr }).catch(() => null),
    ctx.request('/rest/v1/rpc/sc_pendencias', {}).catch(() => null),
    ctx.v2('contagens').catch(() => null),
    ctx.pode('pedidos') ? ctx.v2('atividade').catch(() => null) : null,
    // Resultado (migração 051): lucro, anúncios e ROAS. Sem a migração ou sem perfil, a linha não aparece.
    ctx.request('/rest/v1/rpc/sc_relatorios', { acao: 'geral', dados: { inicio: ini, fim } }).catch(() => null),
    // Filas de pedidos (migração 053) para a lista de atenção; sem ela, usa as pendências antigas.
    ctx.pode('pedidos') ? contagensFilas(ctx) : null,
    ctx.rpc('resumo', { inicio: pIni, fim: pFim }).catch(() => null),
    ctx.request('/rest/v1/rpc/sc_relatorio', { inicio: pIni, fim: pFim, agrupamento: agr }).catch(() => null),
    ctx.request('/rest/v1/rpc/sc_relatorios', { acao: 'geral', dados: { inicio: pIni, fim: pFim } }).catch(() => null),
  ]);
  // Leads do site no mesmo período (migração 031); perfis sem acesso ou banco sem a migração não mostram o card.
  const podeLeads = ['superadmin', 'store_admin', 'gerente', 'marketing', 'atendimento'].includes(ctx.role);
  const [leads, leadsAnt] = podeLeads ? await Promise.all([
    ctx.request('/rest/v1/rpc/sc_leads', { acao: 'resumo', dados: { inicio: ini, fim } }).catch(() => null),
    ctx.request('/rest/v1/rpc/sc_leads', { acao: 'resumo', dados: { inicio: pIni, fim: pFim } }).catch(() => null),
  ]) : [null, null];
  // Pix avulsos pagos (Vendas → Gerar Pix) entram na receita, no gráfico e nos últimos pagamentos. Sem acesso ou sem a migração 038, nada muda.
  const podePix = ['superadmin', 'store_admin', 'gerente', 'financeiro', 'atendimento'].includes(ctx.role);
  const [pix, pixAnt] = podePix ? await Promise.all([
    ctx.servidor('/api/painel/pix-avulso/resumo?' + new URLSearchParams({ inicio: ini, fim, agrupamento: agr })).catch(() => null),
    ctx.servidor('/api/painel/pix-avulso/resumo?' + new URLSearchParams({ inicio: pIni, fim: pFim, agrupamento: agr })).catch(() => null),
  ]) : [null, null];
  const pixOk = Boolean(pix?.disponivel), pixAntOk = Boolean(pixAnt?.disponivel);
  // Série só dos pedidos (antes de somar os Pix avulsos): pagos e ticket médio por dia.
  const seriePedidos = rel?.serie || [];
  if (pixOk) {
    resumo.recebido = Number(resumo.recebido) + pix.recebido;
    if (rel) { rel.anterior = Number(rel.anterior) + pix.anterior; rel.serie = somarSerie(rel.serie, pix.serie); }
    if (pend) pend.ultimos_pagos = misturarPagos(pend.ultimos_pagos, pix.ultimos, 8);
  }
  // Período anterior: Pix avulsos somados como no atual.
  const serieAnt = relAnt ? (pixAntOk ? somarSerie(relAnt.serie, pixAnt.serie) : relAnt.serie) : null;
  if (!ctx.ativo()) return;
  const chaves = baldes(ini, fim, agr), chavesAnt = baldes(pIni, pFim, agr);
  const receitaDia = encaixar(rel?.serie, chaves);
  const receitaAntDia = serieAnt ? encaixar(serieAnt, chavesAnt) : null;
  const pagosDia = encaixar(seriePedidos, chaves, 'pagamentos');
  const ticketDia = encaixar(seriePedidos, chaves).map((v, i) => (pagosDia[i] ? v / pagosDia[i] : 0));
  const recebidoAnt = resumoAnt ? Number(resumoAnt.recebido) + (pixAntOk ? Number(pixAnt.recebido) : 0) : rel ? Number(rel.anterior) : null;
  const conversao = resumo.pedidos ? Math.round((resumo.pagos / resumo.pedidos) * 100) : null;
  const vendas = [
    kpi({ titulo: 'Receita no período', valor: esc(brl(resumo.recebido)), ico: 'money', delta: variacao(resumo.recebido, recebidoAnt), antes: recebidoAnt == null ? '' : brl(recebidoAnt),
      spark: sparkline(receitaDia, { rotulo: 'Receita por ' + (agr === 'month' ? 'mês' : agr === 'week' ? 'semana' : 'dia') }), nota: pixOk && pix.recebido ? `inclui ${esc(brl(pix.recebido))} de Pix avulso` : '' }),
    kpi({ titulo: 'Pedidos criados', valor: esc(num(resumo.pedidos)), ico: 'bag', delta: resumoAnt ? variacao(resumo.pedidos, resumoAnt.pedidos) : null, antes: resumoAnt ? num(resumoAnt.pedidos) : '',
      spark: resumoAnt ? sparkDois(resumoAnt.pedidos, resumo.pedidos, 'Pedidos criados') : '', ir: ctx.pode('pedidos') ? 'pedidos' : '' }),
    kpi({ titulo: 'Pedidos pagos', valor: esc(num(resumo.pagos)), ico: 'check', delta: resumoAnt ? variacao(resumo.pagos, resumoAnt.pagos) : null, antes: resumoAnt ? num(resumoAnt.pagos) : '',
      spark: sparkline(pagosDia, { rotulo: 'Pedidos pagos por período' }), nota: conversao == null ? 'sem pedidos no período' : conversao + '% dos criados' }),
    pixOk && kpi({ titulo: 'Pix avulsos pagos', valor: esc(brl(pix.recebido)), ico: 'money', delta: pixAntOk ? variacao(pix.recebido, pixAnt.recebido) : null, antes: pixAntOk ? brl(pixAnt.recebido) : '',
      spark: sparkline(encaixar(pix.serie, chaves), { rotulo: 'Pix avulsos por período' }), nota: num(pix.quantidade) + ' cobrança(s)', ir: ['superadmin', 'store_admin', 'gerente', 'atendimento'].includes(ctx.role) ? 'gerar-pix' : '' }),
    kpi({ titulo: 'Ticket médio', valor: rel?.ticket == null ? '—' : esc(brl(rel.ticket)), ico: 'card', delta: rel?.ticket != null && relAnt?.ticket != null ? variacao(rel.ticket, relAnt.ticket) : null,
      antes: relAnt?.ticket != null ? brl(relAnt.ticket) : '', spark: sparkline(ticketDia, { rotulo: 'Ticket médio por período' }), nota: rel ? num(rel.unidades) + ' unidade(s)' : '' }),
  ];
  const res = ger && resultado(ger), resAnt = gerAnt && resultado(gerAnt);
  const pct = (v) => (v == null ? '—' : (v * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + '%');
  const meta = lerMetaRoas();
  const comp = (campo, opts = {}) => ({ delta: resAnt ? variacao(res[campo], resAnt[campo]) : null, antes: resAnt ? brl(resAnt[campo]) : '', spark: resAnt ? sparkDois(resAnt[campo], res[campo], opts.rotulo || campo) : '' });
  const resultadoKpis = res ? [
    kpi({ titulo: 'Lucro estimado', valor: esc(brl(res.lucro)), ico: 'sparkle', tom: res.lucro < 0 ? 'red' : 'green', ...comp('lucro', { rotulo: 'Lucro estimado' }), nota: 'margem ' + pct(res.margem) + (ger.custo_incompleto ? ` · <span class="text-warning">${num(ger.custo_incompleto)} venda(s) sem custo</span>` : ''), ir: 'relatorios' }),
    kpi({ titulo: 'Investimento em anúncios', valor: esc(brl(res.anuncios)), ico: 'megaphone', inverso: true, ...comp('anuncios', { rotulo: 'Investimento em anúncios' }), nota: 'TikTok + gastos lançados', ir: ['superadmin', 'store_admin', 'gerente', 'marketing'].includes(ctx.role) ? 'trafego' : '' }),
    kpi({ titulo: 'ROAS geral', valor: res.roas == null ? '—' : esc(res.roas.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })), ico: 'chart',
      // Abaixo da meta: âmbar; abaixo de 1 (anúncio custou mais do que vendeu): vermelho.
      tom: res.roas == null ? '' : res.roas >= meta ? 'green' : res.roas < 1 ? 'red' : 'amber',
      delta: resAnt?.roas != null && res.roas != null ? variacao(res.roas, resAnt.roas) : null, antes: resAnt?.roas != null ? dec2(resAnt.roas) : '',
      extra: `<span class="kpi-meta">${res.roas == null ? '' : medidorMeta(res.roas, meta)}<button type="button" class="kpi-meta-btn" data-meta-roas aria-label="Meta de ROAS: ${esc(dec2(meta))}. Alterar">Meta ${esc(dec2(meta))}</button></span>`,
      nota: 'faturamento ÷ anúncios' }),
    kpi({ titulo: 'Custos da venda', valor: esc(brl(res.custos)), ico: 'tag', inverso: true, ...comp('custos', { rotulo: 'Custos da venda' }), nota: 'produtos, taxas, imposto e envio' + (res.fixo ? ' · fixos ' + esc(brl(res.fixo)) : '') }),
  ] : [];
  const operacao = [
    leads && kpi({ titulo: 'Leads do site', valor: esc(num(leads.periodo)), ico: 'users', delta: leadsAnt ? variacao(leads.periodo, leadsAnt.periodo) : null, antes: leadsAnt ? num(leadsAnt.periodo) : '',
      spark: leadsAnt ? sparkDois(leadsAnt.periodo, leads.periodo, 'Leads do site') : '', nota: num(leads.hoje) + ' hoje · ' + num(leads.novos) + ' aguardando', ir: 'leads' }),
    cont && kpi({ titulo: 'Produtos publicados', valor: esc(num(cont.produtos_publicados)), ico: 'tag', nota: num(cont.produtos_rascunho) + ' em rascunho', ir: ctx.pode('catalogo') ? 'produtos' : '' }),
    cont && kpi({ titulo: 'Estoque baixo', valor: esc(num(cont.skus_estoque_baixo)), ico: 'layers', tom: cont.skus_estoque_baixo ? 'amber' : '', nota: (pend ? num(pend.skus_esgotados) + ' SKU(s) esgotado(s)' : 'SKUs com 2 ou menos'), ir: ctx.pode('catalogo') ? 'produtos?estoque=baixo' : '' }),
  ].filter(Boolean);

  const atencao = itensAtencao({ filas, pend, cont, leads, pode: (id) => (ctx.abre ? ctx.abre(id) : true) });
  const atencaoHtml = `<section class="card atencao" aria-labelledby="atencao-titulo"><div class="card-head"><div><h2 id="atencao-titulo">O que precisa de atenção hoje</h2>` +
    `<p>Agora, independente do período escolhido abaixo. Clique para abrir a lista.</p></div></div>` +
    (atencao.length ? '<ul class="atencao-lista">' + atencao.map((x) => { const [t, tom] = ESTADOS_ATENCAO[x.estado];
      return `<li><button type="button" data-ir="${esc(x.ir)}" class="atencao-item"><span class="atencao-n">${esc(num(x.n))}</span>` +
        `<span class="atencao-texto"><b>${esc(x.texto.replace(/^\d+ /, ''))}</b><small>${esc(x.ajuda)}</small></span>${badge(t, tom)}${icon('chevron', 16)}</button></li>`; }).join('') + '</ul>'
      : `<div class="card-body"><p class="atencao-ok">${icon('check', 18)} Tudo em dia: nenhum pedido, pagamento ou envio esperando por você.</p></div>`) + '</section>';
  const top = rel?.produtos?.slice(0, 5) || [];
  const maxTop = Math.max(...top.map((p) => Number(p.unidades)), 1);
  const situacoes = rel?.situacoes || [];
  const prop = proporcoes(situacoes);
  const tomDe = (s) => TOM_SITUACAO[(situacoesPedido[s] || [])[1]] || 'neutral';
  const situacoesHtml = `<section class="card"><div class="card-head"><div><h2>Pedidos por situação</h2><p>Criados no período, pela situação de agora</p></div></div><div class="card-body">` +
    (prop.total ? barraProporcao(prop.itens.map((x) => ({ fracao: x.fracao, tom: tomDe(x.status) }))) +
      '<ul class="situacoes">' + prop.itens.map((x) => `<li><i class="sit-cor prop--${tomDe(x.status)}" aria-hidden="true"></i><span class="sit-nome">${esc((situacoesPedido[x.status] || [x.status])[0])}</span><b>${num(x.quantidade)}</b><span class="sit-pct">${x.pct}%</span></li>`).join('') +
      `</ul><p class="muted sit-total"><small>${num(prop.total)} pedido(s) no total</small></p>` : empty({ icone: 'bag', titulo: rel ? 'Nenhum pedido criado no período' : 'Relatório indisponível para este perfil' })) + '</div></section>';
  const pontos = chaves.map((k, i) => ({ rotulo: rotuloPeriodo(k, agr), data: dataLonga(k, agr), valor: receitaDia[i],
    ...(receitaAntDia ? { anterior: receitaAntDia[i] ?? 0, dataAnterior: chavesAnt[i] ? dataLonga(chavesAnt[i], agr) : '' } : {}) }));
  const feed = (ativ || []).map((a) => a.tipo === 'pedido'
    ? `<li><span class="dot">${icon('bag', 16)}</span><div><b>Pedido #${esc(a.referencia)}</b> · ${esc((situacoesPedido[a.detalhe] || [a.detalhe])[0])}<small>${esc(dataHora(a.data))} · ${esc(relativo(a.data))}</small></div></li>`
    : `<li><span class="dot dot--star">${icon('star', 16)}</span><div><b>Nova avaliação (${esc(String(a.detalhe).split(':')[1])}★)</b> · ${esc(a.referencia)}<small>${esc(dataHora(a.data))} · ${esc(relativo(a.data))}</small></div></li>`).join('');

  box.innerHTML = cabecalho('Dashboard', 'Situação da loja com dados reais do banco. ' + esc(new Date(ini + 'T12:00:00Z').toLocaleDateString('pt-BR', { timeZone: 'UTC' })) + ' a ' + esc(new Date(fim + 'T12:00:00Z').toLocaleDateString('pt-BR', { timeZone: 'UTC' })) + '.',
    ctx.pode('pedidos') ? `<a class="btn btn--primary" href="#/pedidos">${icon('bag', 16)} Ver pedidos</a>` : '') +
    atencaoHtml +
    `<div class="mt-3">${seletorPeriodo()}</div>` +
    `<section class="kpis mt-2" aria-label="Vendas do período">${vendas.filter(Boolean).join('')}</section>` +
    (resultadoKpis.length ? `<section class="kpis mt-2" aria-label="Resultado do período">${resultadoKpis.join('')}</section>` : '') +
    (operacao.length ? `<h2 class="visually-hidden">Operação agora</h2><section class="kpis mt-2" aria-label="Operação agora">${operacao.join('')}</section>` : '') +
    '<div class="grid-3-1 mt-3">' +
    `<section class="card"><div class="card-head"><div><h2>Receita por ${agr === 'month' ? 'mês' : agr === 'week' ? 'semana' : 'dia'}</h2><p>Pagamentos confirmados (data do pagamento, horário de Brasília)</p></div>${ctx.pode('resumo') ? '<a class="btn btn--ghost btn--sm" href="#/relatorios">Relatórios ' + icon('chevron', 14) + '</a>' : ''}</div><div class="card-body">${rel ? graficoLinha(pontos, { formato: brl, formatoEixo: eixoBrl, titulo: 'Receita' }) : empty({ icone: 'chart', titulo: 'Relatório indisponível para este perfil' })}</div></section>` +
    `<div class="stack"><section class="card"><div class="card-head"><h2>Mais vendidos</h2></div><div class="card-body">${top.length ? '<ol class="rank">' + top.map((p) => `<li><b title="${esc(p.produto)}">${esc(p.produto)}</b><span class="muted">${num(p.unidades)} un.</span><span class="bar"><i class="w-${Math.max(5, Math.round((Number(p.unidades) / maxTop) * 20) * 5)}"></i></span></li>`).join('') + '</ol>' : empty({ icone: 'box', titulo: 'Nenhuma venda paga no período' })}</div></section>` +
    situacoesHtml + '</div>' +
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
  ligarGraficos(box);
  for (const b of box.querySelectorAll('[data-ir]')) b.onclick = () => ctx.ir(b.dataset.ir);
  const botaoMeta = box.querySelector('[data-meta-roas]');
  if (botaoMeta) botaoMeta.onclick = () => editarMetaRoas(ctx);
}

/** Meta de ROAS: fica salva neste aparelho (não é dado da loja); padrão 2,0. */
function editarMetaRoas(ctx) {
  const d = painelLateral({ titulo: 'Meta de ROAS', subtitulo: 'Quanto cada R$ 1 em anúncio precisa trazer de faturamento. Abaixo da meta, o cartão fica âmbar.', modal: true, largura: 'sm',
    corpo: `<form class="form" data-form-meta>${campo('Meta', `<input class="input" name="meta" inputmode="decimal" required value="${esc(dec2(lerMetaRoas()))}" aria-describedby="metaAjuda">`, '<span id="metaAjuda">Ex.: 2 = R$ 2 de faturamento para cada R$ 1 investido. Vale só neste aparelho.</span>')}` +
      '<div class="modal-actions"><button type="button" class="btn btn--ghost" data-padrao>Voltar ao padrão (2,0)</button><button class="btn btn--primary">Salvar meta</button></div></form>' });
  const f = d.corpo.querySelector('[data-form-meta]');
  const salvar = (v) => { try { localStorage.setItem(CHAVE_META_ROAS, String(metaRoas(v))); } catch { /* modo privado */ } d.fechar(); ctx.recarregar(); };
  f.onsubmit = (e) => { e.preventDefault(); salvar(f.meta.value); };
  f.querySelector('[data-padrao]').onclick = () => salvar(2);
  f.meta.focus(); f.meta.select();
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
      (abaRel === 'estoque' ? '<p class="muted mt-1"><small>Estoque de agora, sem período.</small></p>' : seletorPeriodo()) + '<div data-aba-corpo class="mt-2">' + skeleton('linhas', { linhas: 5 }) + '</div>';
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
      kpi({ titulo: 'Recebido', valor: esc(brl(resumo.recebido)), ico: 'money', tom: 'green', delta: variacao(resumo.recebido, r.anterior), antes: brl(r.anterior) }),
      kpi({ titulo: 'Pedidos pagos', valor: esc(num(resumo.pagos)), ico: 'check', nota: num(resumo.pedidos) + ' criado(s)' }),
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
