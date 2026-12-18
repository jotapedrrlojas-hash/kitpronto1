// Dashboard e relatórios: somente números reais do banco. Sem dados, mostra zero ou estado vazio.
import { esc, icon, brl, num, badge, badgePedido, gatewayForma, empty, cabecalho, dataHora, relativo, situacoesPedido, tabela, graficoLinha, ligarGraficos, sparkline, medidorMeta, barraProporcao, seloVariacao, painelLateral, campo, skeleton } from './ui.js';
import { periodoAnterior, baldes, encaixar, variacao, proporcoes, metaRoas } from './graficos-calc.mjs';
import { exportar } from './relatorios.js';
import { somarSerie, misturarPagos } from './pix-dashboard.mjs';
import { resultado } from './relatorios-calc.mjs';
import { abasRelatorio, renderAba, vendasExtras } from './relatorios-extra.js';
import { itensAtencao, ESTADOS_ATENCAO } from './atencao.mjs';
import { carregarPeriodo, chavePeriodo, temChamadaUnica } from './dashboard-dados.mjs';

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

const diaBR = (iso) => new Date(iso + 'T12:00:00Z').toLocaleDateString('pt-BR', { timeZone: 'UTC' });
const datasBR = (ini, fim) => (ini === fim ? diaBR(ini) : diaBR(ini) + ' a ' + diaBR(fim));

/** Botões de período (Dashboard e Relatórios): faixa fixa no topo, que rola para o lado no celular. */
function seletorPeriodo() {
  const [ini, fim, agr] = intervalo();
  const botao = (k, t, extra = '') => `<button type="button" class="periodo-chip" data-per="${k}"${extra} aria-pressed="${periodo.chave === k}">${t}</button>`;
  return '<div class="periodo-barra" data-periodo-barra><div class="periodo-chips" role="group" aria-label="Período">' +
    PERIODOS.map(([k, t]) => botao(k, t)).join('') + botao('custom', icon('calendar', 16) + ' Datas', ' title="Período personalizado"') + '</div><i class="periodo-linha" aria-hidden="true"></i></div>' +
    `<form class="period" data-custom${periodo.chave === 'custom' ? '' : ' hidden'}>` +
    `<label class="field"><span class="field-label">De</span><input type="date" name="inicio" required value="${esc(ini)}"></label>` +
    `<label class="field"><span class="field-label">Até</span><input type="date" name="fim" required value="${esc(fim)}"></label>` +
    `<label class="field"><span class="field-label">Agrupar por</span><select name="agrupamento">${[['day', 'Dia'], ['week', 'Semana'], ['month', 'Mês']].map(([v, t]) => `<option value="${v}"${agr === v ? ' selected' : ''}>${t}</option>`).join('')}</select></label>` +
    '<button class="btn btn--primary">Aplicar</button></form>' +
    `<p class="periodo-info" data-periodo-info role="status">${datasBR(ini, fim)}</p>`;
}
/** Marca o botão do período escolhido e o traz para a parte visível da faixa. */
function marcarPeriodo(box, chave = periodo.chave) {
  for (const x of box.querySelectorAll('[data-per]')) x.setAttribute('aria-pressed', String(x.dataset.per === chave));
  box.querySelector('[data-custom]').hidden = chave !== 'custom';
  requestAnimationFrame(() => {
    const faixa = box.querySelector('.periodo-chips'), b = faixa?.querySelector('[aria-pressed=true]');
    if (!b) return;
    const f = faixa.getBoundingClientRect(), r = b.getBoundingClientRect(), folga = 44;  // deixa a ponta do vizinho à vista
    if (r.right > f.right) faixa.scrollLeft += r.right - f.right + folga;
    else if (r.left < f.left) faixa.scrollLeft -= f.left - r.left + folga;
  });
}
function ligarPeriodo(box, ctx, aoTrocar = () => ctx.recarregar()) {
  for (const b of box.querySelectorAll('[data-per]')) b.onclick = () => {
    const mesmo = b.dataset.per === periodo.chave;
    marcarPeriodo(box, b.dataset.per);
    if (b.dataset.per === 'custom') return;
    periodo = { chave: b.dataset.per }; aoTrocar(mesmo);
  };
  const f = box.querySelector('[data-custom]');
  f.onsubmit = (e) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(f));
    if (d.fim < d.inicio) return ctx.falha(Error('A data final precisa ser depois da inicial.'));
    periodo = { chave: 'custom', ...d }; aoTrocar(false);
  };
  marcarPeriodo(box);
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

/* ------------------------------------------------------------ Dashboard
   Trocar o período não refaz a tela: o botão marca na hora, os números do período viram "carregando" no lugar e
   só eles são trocados. Período já aberto aparece direto da memória e é conferido no banco em seguida. */
const FRESCO_MS = 60_000;      // período visto há menos que isso não busca de novo ao tocar
const AGORA_NOMES = ['pendencias', 'contagens', 'atividade', 'filas'];
const SECOES = ['vendas', 'atencao', 'resultado', 'operacao', 'graficos', 'rodape'];
const horaBR = (ms) => new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

/** Pedidos e Pix avulso somados, período anterior e séries por dia. Não altera os dados guardados na memória. */
function derivar({ atual, anterior }, ini, fim, agr) {
  const [pIni, pFim] = periodoAnterior(ini, fim);
  const { pix, leads, ger } = atual, pixOk = Boolean(pix?.disponivel), pixAntOk = Boolean(anterior.pix?.disponivel);
  const resumo = { ...atual.resumo, recebido: Number(atual.resumo.recebido) + (pixOk ? Number(pix.recebido) : 0) };
  const rel = atual.rel && { ...atual.rel, anterior: Number(atual.rel.anterior) + (pixOk ? Number(pix.anterior) : 0), serie: pixOk ? somarSerie(atual.rel.serie, pix.serie) : atual.rel.serie };
  const relAnt = anterior.rel, serieAnt = relAnt ? (pixAntOk ? somarSerie(relAnt.serie, anterior.pix.serie) : relAnt.serie) : null;
  const chaves = baldes(ini, fim, agr), chavesAnt = baldes(pIni, pFim, agr);
  // Só pedidos (sem Pix avulso): pagos e ticket médio por dia.
  const pagosDia = encaixar(atual.rel?.serie, chaves, 'pagamentos');
  return { agr, chaves, chavesAnt, resumo, rel, ger, leads, pix, pixOk, pixAntOk, relAnt,
    resumoAnt: anterior.resumo, gerAnt: anterior.ger, leadsAnt: anterior.leads, pixAnt: anterior.pix,
    receitaDia: encaixar(rel?.serie, chaves), receitaAntDia: serieAnt ? encaixar(serieAnt, chavesAnt) : null, pagosDia,
    ticketDia: encaixar(atual.rel?.serie, chaves).map((v, i) => (pagosDia[i] ? v / pagosDia[i] : 0)),
    recebidoAnt: anterior.resumo ? Number(anterior.resumo.recebido) + (pixAntOk ? Number(anterior.pix.recebido) : 0) : rel ? Number(rel.anterior) : null };
}

const secaoKpis = (rotulo, lista) => (lista.length ? `<section class="kpis" aria-label="${rotulo}">${lista.join('')}</section>` : '');

function vendasHtml(d, ctx) {
  const { resumo, resumoAnt, rel, relAnt, pix, pixAnt, pixOk, pixAntOk, agr, chaves, recebidoAnt } = d;
  const conversao = resumo.pedidos ? Math.round((resumo.pagos / resumo.pedidos) * 100) : null;
  return secaoKpis('Vendas do período', [
    kpi({ titulo: 'Receita no período', valor: esc(brl(resumo.recebido)), ico: 'money', delta: variacao(resumo.recebido, recebidoAnt), antes: recebidoAnt == null ? '' : brl(recebidoAnt),
      spark: sparkline(d.receitaDia, { rotulo: 'Receita por ' + (agr === 'month' ? 'mês' : agr === 'week' ? 'semana' : 'dia') }), nota: pixOk && Number(pix.recebido) ? `inclui ${esc(brl(pix.recebido))} de Pix avulso` : '' }),
    kpi({ titulo: 'Pedidos criados', valor: esc(num(resumo.pedidos)), ico: 'bag', delta: resumoAnt ? variacao(resumo.pedidos, resumoAnt.pedidos) : null, antes: resumoAnt ? num(resumoAnt.pedidos) : '',
      spark: resumoAnt ? sparkDois(resumoAnt.pedidos, resumo.pedidos, 'Pedidos criados') : '', ir: ctx.pode('pedidos') ? 'pedidos' : '' }),
    kpi({ titulo: 'Pedidos pagos', valor: esc(num(resumo.pagos)), ico: 'check', delta: resumoAnt ? variacao(resumo.pagos, resumoAnt.pagos) : null, antes: resumoAnt ? num(resumoAnt.pagos) : '',
      spark: sparkline(d.pagosDia, { rotulo: 'Pedidos pagos por período' }), nota: conversao == null ? 'sem pedidos no período' : conversao + '% dos criados' }),
    pixOk && kpi({ titulo: 'Pix avulsos pagos', valor: esc(brl(pix.recebido)), ico: 'money', delta: pixAntOk ? variacao(pix.recebido, pixAnt.recebido) : null, antes: pixAntOk ? brl(pixAnt.recebido) : '',
      spark: sparkline(encaixar(pix.serie, chaves), { rotulo: 'Pix avulsos por período' }), nota: num(pix.quantidade) + ' cobrança(s)', ir: ['superadmin', 'store_admin', 'gerente', 'atendimento'].includes(ctx.role) ? 'gerar-pix' : '' }),
    kpi({ titulo: 'Ticket médio', valor: rel?.ticket == null ? '—' : esc(brl(rel.ticket)), ico: 'card', delta: rel?.ticket != null && relAnt?.ticket != null ? variacao(rel.ticket, relAnt.ticket) : null,
      antes: relAnt?.ticket != null ? brl(relAnt.ticket) : '', spark: sparkline(d.ticketDia, { rotulo: 'Ticket médio por período' }), nota: rel ? num(rel.unidades) + ' unidade(s)' : '' }),
  ].filter(Boolean));
}

function resultadoHtml({ ger, gerAnt }, meta, ctx) {
  if (!ger) return '';
  const res = resultado(ger), resAnt = gerAnt && resultado(gerAnt);
  const pct = (v) => (v == null ? '—' : (v * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + '%');
  const comp = (campo, rotulo) => ({ delta: resAnt ? variacao(res[campo], resAnt[campo]) : null, antes: resAnt ? brl(resAnt[campo]) : '', spark: resAnt ? sparkDois(resAnt[campo], res[campo], rotulo) : '' });
  return secaoKpis('Resultado do período', [
    kpi({ titulo: 'Lucro estimado', valor: esc(brl(res.lucro)), ico: 'sparkle', tom: res.lucro < 0 ? 'red' : 'green', ...comp('lucro', 'Lucro estimado'), nota: 'margem ' + pct(res.margem) + (ger.custo_incompleto ? ` · <span class="text-warning">${num(ger.custo_incompleto)} venda(s) sem custo</span>` : ''), ir: 'relatorios' }),
    kpi({ titulo: 'Investimento em anúncios', valor: esc(brl(res.anuncios)), ico: 'megaphone', inverso: true, ...comp('anuncios', 'Investimento em anúncios'), nota: 'TikTok + gastos lançados', ir: ['superadmin', 'store_admin', 'gerente', 'marketing'].includes(ctx.role) ? 'trafego' : '' }),
    kpi({ titulo: 'ROAS geral', valor: res.roas == null ? '—' : esc(res.roas.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })), ico: 'chart',
      // Abaixo da meta: âmbar; abaixo de 1 (anúncio custou mais do que vendeu): vermelho.
      tom: res.roas == null ? '' : res.roas >= meta ? 'green' : res.roas < 1 ? 'red' : 'amber',
      delta: resAnt?.roas != null && res.roas != null ? variacao(res.roas, resAnt.roas) : null, antes: resAnt?.roas != null ? dec2(resAnt.roas) : '',
      extra: `<span class="kpi-meta">${res.roas == null ? '' : medidorMeta(res.roas, meta)}<button type="button" class="kpi-meta-btn" data-meta-roas aria-label="Meta de ROAS: ${esc(dec2(meta))}. Alterar">Meta ${esc(dec2(meta))}</button></span>`,
      nota: 'faturamento ÷ anúncios' }),
    kpi({ titulo: 'Custos da venda', valor: esc(brl(res.custos)), ico: 'tag', inverso: true, ...comp('custos', 'Custos da venda'), nota: 'produtos, taxas, imposto e envio' + (res.fixo ? ' · fixos ' + esc(brl(res.fixo)) : '') }),
  ]);
}

// agora: undefined enquanto carrega (mostra o esqueleto da seção); depois { pendencias, contagens, atividade, filas }, cada um ou null.
function operacaoHtml({ leads, leadsAnt }, agora, ctx) {
  const cont = agora?.contagens, pend = agora?.pendencias;
  return secaoKpis('Operação agora', [
    leads && kpi({ titulo: 'Leads do site', valor: esc(num(leads.periodo)), ico: 'users', delta: leadsAnt ? variacao(leads.periodo, leadsAnt.periodo) : null, antes: leadsAnt ? num(leadsAnt.periodo) : '',
      spark: leadsAnt ? sparkDois(leadsAnt.periodo, leads.periodo, 'Leads do site') : '', nota: num(leads.hoje) + ' hoje · ' + num(leads.novos) + ' aguardando', ir: 'leads' }),
    !agora && skeleton('kpi').repeat(2),
    cont && kpi({ titulo: 'Produtos publicados', valor: esc(num(cont.produtos_publicados)), ico: 'tag', nota: num(cont.produtos_rascunho) + ' em rascunho', ir: ctx.pode('catalogo') ? 'produtos' : '' }),
    cont && kpi({ titulo: 'Estoque baixo', valor: esc(num(cont.skus_estoque_baixo)), ico: 'layers', tom: cont.skus_estoque_baixo ? 'amber' : '', nota: (pend ? num(pend.skus_esgotados) + ' SKU(s) esgotado(s)' : 'SKUs com 2 ou menos'), ir: ctx.pode('catalogo') ? 'produtos?estoque=baixo' : '' }),
  ].filter(Boolean));
}

function atencaoHtml(agora, leads, ctx) {
  const itens = agora && itensAtencao({ filas: agora.filas, pend: agora.pendencias, cont: agora.contagens, leads, pode: (id) => (ctx.abre ? ctx.abre(id) : true) });
  return '<section class="card atencao" aria-labelledby="atencao-titulo"><div class="card-head"><div><h2 id="atencao-titulo">O que precisa de atenção hoje</h2>' +
    '<p>Agora, independente do período escolhido. Clique para abrir a lista.</p></div></div>' +
    (!itens ? '<div class="card-body">' + skeleton('linhas', { linhas: 4 }) + '</div>'
      : itens.length ? '<ul class="atencao-lista">' + itens.map((x) => { const [t, tom] = ESTADOS_ATENCAO[x.estado];
        return `<li><button type="button" data-ir="${esc(x.ir)}" class="atencao-item"><span class="atencao-n">${esc(num(x.n))}</span>` +
          `<span class="atencao-texto"><b>${esc(x.texto.replace(/^\d+ /, ''))}</b><small>${esc(x.ajuda)}</small></span>${badge(t, tom)}${icon('chevron', 16)}</button></li>`; }).join('') + '</ul>'
      : `<div class="card-body"><p class="atencao-ok">${icon('check', 18)} Tudo em dia: nenhum pedido, pagamento ou envio esperando por você.</p></div>`) + '</section>';
}

function graficosHtml(d, ctx) {
  const { rel, agr, chaves, chavesAnt, receitaDia, receitaAntDia } = d;
  const top = rel?.produtos?.slice(0, 5) || [];
  const maxTop = Math.max(...top.map((p) => Number(p.unidades)), 1);
  const prop = proporcoes(rel?.situacoes || []);
  const tomDe = (s) => TOM_SITUACAO[(situacoesPedido[s] || [])[1]] || 'neutral';
  const situacoesHtml = `<section class="card"><div class="card-head"><div><h2>Pedidos por situação</h2><p>Criados no período, pela situação de agora</p></div></div><div class="card-body">` +
    (prop.total ? barraProporcao(prop.itens.map((x) => ({ fracao: x.fracao, tom: tomDe(x.status) }))) +
      '<ul class="situacoes">' + prop.itens.map((x) => `<li><i class="sit-cor prop--${tomDe(x.status)}" aria-hidden="true"></i><span class="sit-nome">${esc((situacoesPedido[x.status] || [x.status])[0])}</span><b>${num(x.quantidade)}</b><span class="sit-pct">${x.pct}%</span></li>`).join('') +
      `</ul><p class="muted sit-total"><small>${num(prop.total)} pedido(s) no total</small></p>` : empty({ icone: 'bag', titulo: rel ? 'Nenhum pedido criado no período' : 'Relatório indisponível para este perfil' })) + '</div></section>';
  const pontos = chaves.map((k, i) => ({ rotulo: rotuloPeriodo(k, agr), data: dataLonga(k, agr), valor: receitaDia[i],
    ...(receitaAntDia ? { anterior: receitaAntDia[i] ?? 0, dataAnterior: chavesAnt[i] ? dataLonga(chavesAnt[i], agr) : '' } : {}) }));
  return '<div class="grid-3-1">' +
    `<section class="card"><div class="card-head"><div><h2>Receita por ${agr === 'month' ? 'mês' : agr === 'week' ? 'semana' : 'dia'}</h2><p>Pagamentos confirmados (data do pagamento, horário de Brasília)</p></div>${ctx.pode('resumo') ? '<a class="btn btn--ghost btn--sm" href="#/relatorios">Relatórios ' + icon('chevron', 14) + '</a>' : ''}</div><div class="card-body">${rel ? graficoLinha(pontos, { formato: brl, formatoEixo: eixoBrl, titulo: 'Receita' }) : empty({ icone: 'chart', titulo: 'Relatório indisponível para este perfil' })}</div></section>` +
    `<div class="stack"><section class="card"><div class="card-head"><h2>Mais vendidos</h2></div><div class="card-body">${top.length ? '<ol class="rank">' + top.map((p) => `<li><b title="${esc(p.produto)}">${esc(p.produto)}</b><span class="muted">${num(p.unidades)} un.</span><span class="bar"><i class="w-${Math.max(5, Math.round((Number(p.unidades) / maxTop) * 20) * 5)}"></i></span></li>`).join('') + '</ol>' : empty({ icone: 'box', titulo: 'Nenhuma venda paga no período' })}</div></section>` +
    situacoesHtml + '</div></div>';
}

function rodapeHtml(d, agora) {
  const pend = agora?.pendencias, ativ = agora?.atividade, situacoes = d.rel?.situacoes || [];
  const esperando = '<div class="card-body">' + skeleton('linhas', { linhas: 4 }) + '</div>';
  const pagos = pend && (d.pixOk ? misturarPagos(pend.ultimos_pagos, d.pix.ultimos, 8) : pend.ultimos_pagos);
  const feed = (ativ || []).map((a) => a.tipo === 'pedido'
    ? `<li><span class="dot">${icon('bag', 16)}</span><div><b>Pedido #${esc(a.referencia)}</b> · ${esc((situacoesPedido[a.detalhe] || [a.detalhe])[0])}<small>${esc(dataHora(a.data))} · ${esc(relativo(a.data))}</small></div></li>`
    : `<li><span class="dot dot--star">${icon('star', 16)}</span><div><b>Nova avaliação (${esc(String(a.detalhe).split(':')[1])}★)</b> · ${esc(a.referencia)}<small>${esc(dataHora(a.data))} · ${esc(relativo(a.data))}</small></div></li>`).join('');
  return '<div class="grid-3-1">' +
    `<section class="card"><div class="card-head"><h2>Últimos pagamentos confirmados</h2></div>${!agora ? esperando : '<div class="card-body card-body--flush">' + (pend ? tabela([
      { chave: 'numero', titulo: 'Pedido', html: (r) => r.avulso ? `<b>Pix avulso</b><small class="muted"> · ${esc(r.numero)}${r.nome ? ' · ' + esc(r.nome) : ''}</small>` : `<b>#${esc(r.numero)}</b>`, sort: false },
      { chave: 'pago', titulo: 'Pago em', html: (r) => esc(dataHora(r.pago)), sort: false },
      { chave: 'status', titulo: 'Situação', html: (r) => r.avulso ? badge('Pago', 'success') : badgePedido(r.status), sort: false },
      { chave: 'gateway', titulo: 'Gateway / forma', html: (r) => esc(gatewayForma(r.gateway, r.metodo)), sort: false },
      { chave: 'centavos', titulo: 'Valor', classe: 'num', html: (r) => `<b>${esc(brl(r.centavos))}</b>${r.desconto ? `<small class="muted"> (−${esc(brl(r.desconto))} cupom)</small>` : ''}`, sort: false },
    ], pagos, { vazio: 'Nenhum pagamento confirmado ainda.' }) : '<div class="card-body">' + empty({ icone: 'card', titulo: 'Sem acesso aos pagamentos' }) + '</div>') + '</div>'}</section>` +
    `<section class="card"><div class="card-head"><h2>Atividade recente</h2></div>${!agora ? esperando : '<div class="card-body">' + (ativ ? (feed ? `<ul class="feed">${feed}</ul>` : empty({ icone: 'clock', titulo: 'Nenhum evento ainda', texto: 'Mudanças de situação dos pedidos e avaliações enviadas pelo site aparecem aqui.' })) :
      situacoes.length ? '<ul class="feed">' + situacoes.map((s) => `<li><span class="dot">${icon('bag', 16)}</span><div><b>${num(s.quantidade)}</b> pedido(s) · ${esc((situacoesPedido[s.status] || [s.status])[0])}<small>criados no período</small></div></li>`).join('') + '</ul>' : empty({ icone: 'clock', titulo: 'Sem eventos para mostrar' })) + '</div>'}</section></div>` +
    (pend ? `<p class="muted mt-2"><small>Pix nos últimos 7 dias: ${num(pend.pix_7d.gerados)} gerado(s), ${num(pend.pix_7d.pagos)} pago(s)${pend.pix_7d.gerados ? ' (' + Math.round((100 * pend.pix_7d.pagos) / pend.pix_7d.gerados) + '%)' : ''}. Conversão de visitas e abandono de carrinho exigem rastreamento de eventos, ainda não configurado.</small></p>` : '');
}

export async function dashboard(box, ctx) {
  const cache = ctx.cachePeriodos;
  box.innerHTML = cabecalho('Dashboard', 'Situação da loja com dados reais do banco.', ctx.pode('pedidos') ? `<a class="btn btn--primary" href="#/pedidos">${icon('bag', 16)} Ver pedidos</a>` : '') +
    seletorPeriodo() + `<div class="dash-corpo" data-corpo aria-live="off">${skeleton('dashboard', { corpo: true })}</div>`;
  const corpo = box.querySelector('[data-corpo]'), barra = box.querySelector('[data-periodo-barra]'), info = box.querySelector('[data-periodo-info]');
  let vez = 0, dados = null, derivado = null, pintado = null;
  const guardados = AGORA_NOMES.map((n) => ctx.agoraGuardado(n));
  let agora = guardados.every((x) => x !== undefined) ? Object.fromEntries(AGORA_NOMES.map((n, i) => [n, guardados[i]])) : undefined;

  const ultimo = {};
  const trocar = (secao, html) => {
    const parecido = html.replace(/gl\d+/g, '');  // o número do gráfico muda a cada desenho
    if (ultimo[secao] === parecido) return;
    ultimo[secao] = parecido;
    const alvo = corpo.querySelector(`[data-secao="${secao}"]`);
    alvo.innerHTML = html;
    if (secao === 'graficos') ligarGraficos(alvo);
  };
  const pintar = () => {
    if (!derivado) return;
    if (!corpo.querySelector('[data-secao]')) corpo.innerHTML = SECOES.map((s) => `<div data-secao="${s}"></div>`).join('');
    else corpo.classList.add('sem-entrada');  // a entrada animada é só na primeira vez
    trocar('vendas', vendasHtml(derivado, ctx));
    trocar('atencao', atencaoHtml(agora, derivado.leads, ctx));
    trocar('resultado', resultadoHtml(derivado, lerMetaRoas(), ctx));
    trocar('operacao', operacaoHtml(derivado, agora, ctx));
    trocar('graficos', graficosHtml(derivado, ctx));
    trocar('rodape', rodapeHtml(derivado, agora));
  };
  const mostrar = (d, ini, fim, agr) => {
    const chave = chavePeriodo(ini, fim, agr);
    if (d !== dados || pintado?.chave !== chave) { dados = d; derivado = derivar(d, ini, fim, agr); pintar(); }
    pintado = { chave, periodo };
  };
  const situacao = (texto) => { const [ini, fim] = intervalo(); info.textContent = datasBR(ini, fim) + ' · ' + texto; };
  const ocupado = (sim, semNumeros = false) => {
    barra.classList.toggle('is-carregando', sim);
    corpo.classList.toggle('is-carregando', sim && semNumeros);
    corpo.setAttribute('aria-busy', String(sim));
  };

  const abrirPeriodo = async (maxIdade = FRESCO_MS) => {
    const [ini, fim, agr] = intervalo(), chave = chavePeriodo(ini, fim, agr), n = ++vez;
    cache.cancelar(chave);
    const guardado = cache.ler(chave);
    if (guardado) mostrar(guardado.dado, ini, fim, agr);
    if (guardado && cache.idade(chave) <= maxIdade) { ocupado(false); return situacao('atualizado às ' + horaBR(guardado.em)); }
    ocupado(true, !guardado && Boolean(dados));
    situacao(guardado ? 'conferindo…' : 'carregando…');
    try {
      const d = await cache.buscar(chave, (signal) => carregarPeriodo(ctx, ini, fim, agr, signal), { maxIdade });
      if (n !== vez || !ctx.ativo()) return;
      mostrar(d, ini, fim, agr);
      ocupado(false);
      situacao('atualizado às ' + horaBR(cache.ler(chave)?.em ?? Date.now()));
    } catch (e) {
      if (n !== vez || !ctx.ativo()) return;
      ocupado(false);
      if (!dados) throw e;
      // Os números na tela são do último período que carregou: o botão volta para ele.
      periodo = pintado.periodo; marcarPeriodo(box);
      situacao('não foi possível atualizar');
      ctx.falha(e);
    }
  };
  const abrirAgora = async () => {
    const lista = await Promise.all(AGORA_NOMES.map((n) => (['atividade', 'filas'].includes(n) && !ctx.pode('pedidos') ? null : ctx.agora(n, 5000).catch(() => null))));
    if (!ctx.ativo()) return;
    agora = Object.fromEntries(AGORA_NOMES.map((n, i) => [n, lista[i]]));
    pintar();
  };

  // Tocar no período já marcado confere de novo no banco. Erro sem nada na tela: aviso com "Tentar novamente".
  ligarPeriodo(box, ctx, (mesmo) => abrirPeriodo(mesmo ? 0 : FRESCO_MS).catch(() => ctx.recarregar()));
  corpo.onclick = (e) => {
    if (e.target.closest('[data-meta-roas]')) return editarMetaRoas(pintar);
    const b = e.target.closest('[data-ir]');
    if (b) ctx.ir(b.dataset.ir);
  };
  abrirAgora();
  await abrirPeriodo(10_000);
  adiantarPeriodos(ctx);
}

/** Com a tela parada, deixa prontos os períodos mais usados (só com a chamada única do banco, que é leve). */
async function adiantarPeriodos(ctx) {
  if (navigator.connection?.saveData) return;
  for (const p of ['hoje', 'ontem', '7d', '30d']) {
    await new Promise((ok) => setTimeout(ok, 150));
    if (!ctx.ativo() || !temChamadaUnica()) return;
    const [ini, fim, agr] = PERIODOS.find((x) => x[0] === p)[2]();
    await ctx.cachePeriodos.buscar(chavePeriodo(ini, fim, agr), (signal) => carregarPeriodo(ctx, ini, fim, agr, signal), { maxIdade: FRESCO_MS }).catch(() => {});
  }
}

/** Meta de ROAS: fica salva neste aparelho (não é dado da loja); padrão 2,0. */
function editarMetaRoas(aoSalvar) {
  const d = painelLateral({ titulo: 'Meta de ROAS', subtitulo: 'Quanto cada R$ 1 em anúncio precisa trazer de faturamento. Abaixo da meta, o cartão fica âmbar.', modal: true, largura: 'sm',
    corpo: `<form class="form" data-form-meta>${campo('Meta', `<input class="input" name="meta" inputmode="decimal" required value="${esc(dec2(lerMetaRoas()))}" aria-describedby="metaAjuda">`, '<span id="metaAjuda">Ex.: 2 = R$ 2 de faturamento para cada R$ 1 investido. Vale só neste aparelho.</span>')}` +
      '<div class="modal-actions"><button type="button" class="btn btn--ghost" data-padrao>Voltar ao padrão (2,0)</button><button class="btn btn--primary">Salvar meta</button></div></form>' });
  const f = d.corpo.querySelector('[data-form-meta]');
  const salvar = (v) => { try { localStorage.setItem(CHAVE_META_ROAS, String(metaRoas(v))); } catch { /* modo privado */ } d.fechar(); aoSalvar(); };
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
