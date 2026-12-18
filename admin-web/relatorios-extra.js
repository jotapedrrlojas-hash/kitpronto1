// Relatórios da Fase 4 (migração 051, sc_relatorios): resultado, vendas por hora, tamanhos, origem, formas de pagamento,
// funil, ruptura de estoque por numeração, clientes, cupons e pedidos não pagos. Tudo somado no banco; cada tabela exporta CSV.
import { esc, icon, brl, num, badge, dataHora, relativo, empty, tabela, cabecalho, confirmar, skeleton } from './ui.js';
import { loja } from './conexao.js';
import { exportar } from './relatorios.js';
import { resultado, etapasFunil, origemReceita } from './relatorios-calc.mjs';
import { whatsappDe } from './clientes.js';

const PESSOAIS = ['superadmin', 'store_admin', 'gerente', 'atendimento'];
const pct = (v) => (v == null || !Number.isFinite(v) ? '—' : (v * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + '%');
const FORMAS = { pix: 'Pix', cartao: 'Cartão', dinheiro: 'Dinheiro', transferencia: 'Transferência', link: 'Link de pagamento' };
const rel = (ctx, acao, dados = {}) => ctx.request('/rest/v1/rpc/sc_relatorios', { acao, dados });
const falta = (e) => e?.status === 404 || /sc_relatorios|schema cache/i.test(e?.message || '');
const semMigracao = () => empty({ icone: 'db', titulo: 'Falta rodar a migração 051', texto: 'Rode <span class="mono">db/migrations/051_relatorios_gerenciais.sql</span> no SQL Editor do Supabase (depois da 050).' });

export function abasRelatorio(ctx) {
  return [['vendas', 'Vendas'], ['estoque', 'Estoque'], PESSOAIS.includes(ctx.role) && ['clientes', 'Clientes'], ['cupons', 'Cupons'],
    PESSOAIS.includes(ctx.role) && ['abandonados', 'Não pagos']].filter(Boolean);
}

/** Cartão com tabela e botão CSV; `blocos` acumula [título, colunas, linhas] para a exportação. */
function cartao(blocos, titulo, colunas, linhas, { html = null, nota = '', vazio = 'Nenhum registro no período.' } = {}) {
  const i = blocos.push([titulo, colunas, linhas]) - 1;
  return `<section class="card"><div class="card-head"><div><h2>${esc(titulo)}</h2>${nota ? `<p>${nota}</p>` : ''}</div>` +
    (linhas.length ? `<button type="button" class="btn btn--secondary btn--sm" data-csv-extra="${i}">${icon('download', 15)} CSV</button>` : '') + '</div>' +
    `<div class="card-body card-body--flush">${html ?? tabela(colunas.map((c, j) => ({ chave: j, titulo: c, classe: j && /Valor|Unidades|Pedidos|Quant|Taxa|Usos|Pagos|Desconto|Receita|Disp|Vend/.test(c) ? 'num' : '', sort: false })),
      linhas.map((l) => ({ ...l })), { vazio })}</div></section>`;
}
function ligarCsv(alvo, blocos, ini, fim) {
  for (const b of alvo.querySelectorAll('[data-csv-extra]')) b.onclick = () => {
    const [t, c, l] = blocos[Number(b.dataset.csvExtra)];
    exportar(t.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-') + (ini ? '-' + ini + '-a-' + fim : ''), c, l);
  };
}

/** Parte nova da aba Vendas: resultado, hora, tamanhos, origens, formas e funil. */
export async function vendasExtras(alvo, ctx, ini, fim) {
  let g;
  try { g = await rel(ctx, 'geral', { inicio: ini, fim }); }
  catch (e) { alvo.innerHTML = falta(e) ? semMigracao() : ''; return; }
  if (!ctx.ativo()) return;
  const r = resultado(g), blocos = [];
  const linhasResultado = [
    ['Pedidos pagos', brl(g.pedidos_valor)], ['Pix avulso', brl(g.pix_avulso)], ['Faturamento', brl(r.faturamento)],
    ['Custo dos produtos', '− ' + brl(g.custo_produtos)], ['Taxas do gateway', '− ' + brl(g.taxas)], ['Imposto', '− ' + brl(g.impostos)],
    ['Envio', '− ' + brl(g.frete)], ['Anúncios', '− ' + brl(r.anuncios)], ['Custos fixos (rateados)', '− ' + brl(r.fixo)],
    ['Lucro estimado', brl(r.lucro)], ['Margem', pct(r.margem)], ['ROAS geral', r.roas == null ? '—' : r.roas.toFixed(2).replace('.', ',')],
  ];
  const maxHora = Math.max(...g.por_hora.map((h) => h.pedidos), 1);
  const funil = etapasFunil(g.funil, g.pedidos_pagos);
  const totalT = g.tamanhos.reduce((s, t) => s + Number(t.unidades), 0) || 1;
  // Loja, Pix avulso e total lado a lado, cada número com a explicação do que entra nele.
  const origem = origemReceita(g);
  alvo.innerHTML = `<section class="card mt-3"><div class="card-head"><div><h2>De onde veio o dinheiro</h2><p>Valores pagos no período, pela data do pagamento (horário de Brasília).</p></div></div>` +
    `<div class="card-body"><div class="origem-receita">${origem.map((o) => `<article${o.total ? ' class="total"' : ''}><span class="kpi-top">${esc(o.titulo)}</span><strong>${esc(brl(o.valor))}</strong>` +
      `<small class="muted">${esc(o.qtd)}${o.parte != null ? ' · ' + esc(pct(o.parte)) + ' do total' : ''}</small><p>${esc(o.explica)}</p></article>`).join('')}</div></div></section>` +
    '<div class="grid-2 mt-3">' +
    cartao(blocos, 'Resultado do período', ['Linha', 'Valor'], linhasResultado, {
      nota: g.custo_incompleto ? `<span class="text-warning">${num(g.custo_incompleto)} venda(s) sem custo de produto: o lucro aparece maior. Cadastre em Tráfego pago → Custos e alertas.</span>` : 'Custos e taxas configurados em Tráfego pago → Custos e alertas.',
      html: `<div class="card-body"><div class="totals">${linhasResultado.map(([t, v], i) => `<div${i === 9 ? ' class="total"' : ''}><span>${esc(t)}</span><span>${esc(v)}</span></div>`).join('')}</div></div>` }) +
    cartao(blocos, 'Vendas por hora', ['Hora', 'Pedidos pagos', 'Valor'], g.por_hora.filter((h) => h.pedidos).map((h) => [String(h.hora).padStart(2, '0') + 'h', h.pedidos, brl(h.valor)]), {
      nota: 'Hora do pagamento (Brasília). Bom para escolher horário de anúncio e de atendimento.',
      html: g.por_hora.some((h) => h.pedidos) ? `<div class="card-body"><div class="horas" role="img" aria-label="Pedidos pagos por hora do dia">${g.por_hora.map((h) =>
        `<span class="hora" title="${esc(String(h.hora).padStart(2, '0'))}h: ${num(h.pedidos)} pedido(s), ${esc(brl(h.valor))}"><i class="h-${Math.round((h.pedidos / maxHora) * 10)}"></i><small>${h.hora % 3 ? '' : h.hora}</small></span>`).join('')}</div></div>` : null }) +
    cartao(blocos, 'Tamanhos mais vendidos', ['Numeração', 'Unidades', '% das unidades', 'Valor'], g.tamanhos.map((t) => [t.tamanho, t.unidades, pct(t.unidades / totalT), brl(t.valor)]),
      { nota: 'Use para comprar a grade certa na reposição.' }) +
    cartao(blocos, 'Origem do tráfego', ['Origem', 'Pedidos pagos', 'Valor'], g.origens.map((o) => [o.origem, o.pedidos, brl(o.valor)]),
      { nota: 'Pela UTM do link (último clique). Sem UTM = direto ou orgânico.' }) +
    cartao(blocos, 'Formas de pagamento', ['Forma', 'Pedidos pagos', 'Valor'], g.formas.map((f) => [FORMAS[f.forma] || f.forma, f.pedidos, brl(f.valor)])) +
    cartao(blocos, 'Funil de conversão', ['Etapa', 'Quantidade', 'Taxa sobre a etapa anterior'], funil.map((e) => [e.etapa, e.quantidade, pct(e.taxa)]),
      { nota: 'Visitantes únicos por dia, somados no período (funil anônimo da loja). Pedidos pagos vêm do banco.' }) +
    '</div>';
  ligarCsv(alvo, blocos, ini, fim);
}

export async function renderAba(alvo, ctx, aba, ini, fim) {
  let d;
  try { d = await rel(ctx, aba, { inicio: ini, fim }); }
  catch (e) { if (ctx.ativo()) alvo.innerHTML = falta(e) ? semMigracao() : empty({ icone: 'alert', titulo: 'Não foi possível carregar', texto: esc(e.message) }); return; }
  if (!ctx.ativo()) return;
  const blocos = [];
  const kpi = (t, v, nota = '', tom = '') => `<article class="kpi${tom ? ' kpi--' + tom : ''}"><span class="kpi-top">${esc(t)}</span><strong>${v}</strong>${nota ? `<small>${nota}</small>` : ''}</article>`;
  if (aba === 'estoque') {
    alvo.innerHTML = `<section class="kpis kpis--compacto mt-2">${kpi('Produtos com numeração esgotada', num(d.com_ruptura), 'de ' + num(d.total_produtos) + ' publicados', d.com_ruptura ? 'red' : '')}` +
      kpi('Numerações esgotadas', num(d.numeracoes_esgotadas), 'o cliente não consegue comprar', d.numeracoes_esgotadas ? 'amber' : '') +
      kpi('Numerações acabando', num(d.numeracoes_baixas), 'até 2 pares ou abaixo do mínimo') + '</section><div class="grid-2 mt-3">' +
      cartao(blocos, 'Ruptura por produto', ['Produto', 'Numerações em alerta', 'Vendidos em 30 dias'],
        d.produtos.map((p) => [p.nome, p.alerta.map((a) => `${a.tamanho}: ${a.disponivel}`).join(' · '), p.vendidos_30d]), {
          nota: 'Ordenado pelo que tem mais numerações esgotadas e mais vendeu. Produtos sob encomenda (estoque ilimitado) não entram.', vazio: 'Nenhuma numeração esgotada ou acabando.',
          html: d.produtos.length ? '<ul class="list-plain ruptura">' + d.produtos.map((p) => `<li><div class="row"><b>${esc(p.nome)}</b>${p.esgotadas ? badge(p.esgotadas + ' esgotada(s)', 'danger') : badge('acabando', 'warning')}<small class="muted">${num(p.vendidos_30d)} vendido(s) em 30 dias</small></div>` +
            `<div class="chips-tam">${p.alerta.map((a) => `<span class="tam${a.disponivel <= 0 ? ' is-zero' : ''}" title="${a.disponivel <= 0 ? 'Esgotada' : a.disponivel + ' disponível(is)'}${a.vendidos_30d ? ' · ' + a.vendidos_30d + ' vendido(s) em 30 dias' : ''}">${esc(a.tamanho)}<small>${a.disponivel <= 0 ? '0' : a.disponivel}</small></span>`).join('')}</div></li>`).join('') + '</ul>' : null }) +
      cartao(blocos, 'Numerações esgotadas por tamanho', ['Numeração', 'Produtos esgotados'], d.esgotadas_por_tamanho.map((t) => [t.tamanho, t.esgotadas]), { vazio: 'Nenhuma numeração esgotada.' }) + '</div>';
  } else if (aba === 'clientes') {
    alvo.innerHTML = `<section class="kpis kpis--compacto mt-2">${kpi('Compradores no período', num(d.compradores), num(d.cadastros) + ' cadastro(s) novo(s)')}` +
      kpi('Clientes novos', num(d.novos), esc(brl(d.valor_novos)) + ' em compras', 'green') +
      kpi('Recorrentes', num(d.recorrentes), esc(brl(d.valor_recorrentes)) + ' · ' + pct(d.compradores ? d.recorrentes / d.compradores : null) + ' dos compradores') + '</section><div class="mt-3">' +
      cartao(blocos, 'Quem mais comprou', ['Cliente', 'E-mail', 'Telefone', 'Pedidos no período', 'Valor', 'Pedidos no total', 'Último pedido', 'Tipo'],
        d.lista.map((c) => [c.nome, c.email, c.telefone, c.pedidos, brl(c.valor), c.pedidos_total, dataHora(c.ultimo), c.novo ? 'Novo' : 'Recorrente']),
        { nota: 'Pedidos pagos. Os 100 maiores do período. O CSV traz contatos: guarde com cuidado (LGPD).',
          html: d.lista.length ? tabela([
            { chave: 'nome', titulo: 'Cliente', html: (c) => `<b>${esc(c.nome)}</b><br><small class="muted">${esc(c.email)}</small>`, sort: false },
            { chave: 'pedidos', titulo: 'Pedidos', classe: 'num', html: (c) => `${num(c.pedidos)}<small class="muted"> de ${num(c.pedidos_total)}</small>`, sort: false },
            { chave: 'valor', titulo: 'Valor', classe: 'num', html: (c) => `<b>${esc(brl(c.valor))}</b>`, sort: false },
            { chave: 'ultimo', titulo: 'Último pedido', html: (c) => esc(relativo(c.ultimo)), sort: false },
            { chave: 'novo', titulo: 'Tipo', html: (c) => badge(c.novo ? 'novo' : 'recorrente', c.novo ? 'success' : 'neutral'), sort: false },
          ], d.lista) : null }) + '</div>';
  } else if (aba === 'cupons') {
    const total = d.lista.reduce((s, c) => s + Number(c.receita), 0), desc = d.lista.reduce((s, c) => s + Number(c.desconto), 0);
    alvo.innerHTML = `<section class="kpis kpis--compacto mt-2">${kpi('Receita com cupom', esc(brl(total)), 'pedidos pagos', 'green')}${kpi('Desconto concedido', esc(brl(desc)), total ? pct(desc / (total + desc)) + ' do valor dos produtos' : '')}` +
      kpi('Cupons usados', num(d.lista.length)) + '</section><div class="mt-3">' +
      cartao(blocos, 'Desempenho por cupom', ['Cupom', 'Usos', 'Pagos', 'Desconto', 'Receita', 'Situação'],
        d.lista.map((c) => [c.codigo, c.usos, c.pagos, brl(c.desconto), brl(c.receita), c.ativo ? 'Ativo' : 'Inativo']),
        { nota: 'Pedidos criados no período. Dê um cupom por influenciador ou criativo para medir quem vende.', vazio: 'Nenhum cupom usado no período.' }) + '</div>';
  } else if (aba === 'abandonados') {
    alvo.innerHTML = abandonadosHtml(d, blocos, kpi);
  }
  ligarCsv(alvo, blocos, ini, fim);
}

function abandonadosHtml(d, blocos, kpi) {
  const msg = (a) => `Olá${a.nome ? ', ' + a.nome.split(' ')[0] : ''}! Aqui é da SportsChuteiras. Vi que o seu pedido #${a.numero} ficou sem pagamento. Posso te ajudar a finalizar?`;
  return `<section class="kpis kpis--compacto mt-2">${kpi('Pedidos não pagos', num(d.quantidade), esc(brl(d.valor)) + ' que poderiam ter entrado', d.quantidade ? 'amber' : '')}` +
    kpi('Recuperados', num(d.recuperados), esc(brl(d.valor_recuperado)) + ' · ' + pct(d.quantidade ? d.recuperados / d.quantidade : null), 'green') + '</section>' +
    `<div class="notice notice--info mt-2">${icon('info', 18)}<div>Pedido criado e não pago (Pix vencido, cancelado ou aberto há mais de 30 minutos). O cliente informou o contato para esta compra: chame com uma mensagem curta e sem insistência. ` +
    'Quem saiu antes de criar o pedido aparece em <b>Saíram antes do pedido</b> (só quem marcou "pode me lembrar" na finalização).</div></div><div class="mt-2">' +
    cartao(blocos, 'Pedidos não pagos', ['Pedido', 'Criado em', 'Cliente', 'Telefone', 'E-mail', 'Itens', 'Valor', 'Situação', 'Recuperado'],
      d.lista.map((a) => ['#' + a.numero, dataHora(a.criado), a.nome, a.telefone, a.email, a.itens, brl(a.total), a.status === 'cancelled' ? 'Cancelado' : 'Aguardando', a.recuperado ? 'Sim' : 'Não']),
      { vazio: 'Nenhum pedido sem pagamento no período.', nota: 'Os 300 mais recentes. Recuperado = o cliente pagou outro pedido em até 7 dias.',
        html: d.lista.length ? tabela([
          { chave: 'numero', titulo: 'Pedido', html: (a) => `<b>#${esc(a.numero)}</b><br><small class="muted">${esc(relativo(a.criado))}</small>`, sort: false },
          { chave: 'nome', titulo: 'Cliente', html: (a) => `${esc(a.nome || '—')}<br><small class="muted">${esc(a.itens || '')}</small>`, sort: false },
          { chave: 'total', titulo: 'Valor', classe: 'num', html: (a) => `<b>${esc(brl(a.total))}</b>`, sort: false },
          { chave: 'status', titulo: 'Situação', html: (a) => a.recuperado ? badge('recuperado', 'success') : badge(a.status === 'cancelled' ? 'cancelado' : 'aguardando', a.status === 'cancelled' ? 'neutral' : 'warning'), sort: false },
          { chave: 'acao', titulo: '', classe: 'actions-col', sort: false, html: (a) => { const w = whatsappDe(a.telefone); return w && !a.recuperado ? `<a class="btn btn--secondary btn--sm" href="https://wa.me/${w}?text=${encodeURIComponent(msg(a))}" target="_blank" rel="noopener">${icon('whatsapp', 15)} Chamar</a>` : ''; } },
        ], d.lista) : null }) + '</div>';
}

/** Tela própria (Vendas → Pedidos não pagos), para o atendimento que não vê os relatórios financeiros. */
let diasAbandono = 7;
let vistaAbandono = 'pedidos';
export async function pedidosNaoPagos(box, ctx) {
  const hoje = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' }).format(new Date());
  const ini = (() => { const x = new Date(hoje + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() - (diasAbandono - 1)); return x.toISOString().slice(0, 10); })();
  box.innerHTML = cabecalho('Pedidos não pagos', 'Clientes que criaram o pedido e não pagaram, e quem saiu da finalização antes do pedido. Chame no WhatsApp para recuperar a venda.') +
    `<div class="filtros-linha"><div class="segmented" role="group" aria-label="Lista">${[['pedidos', 'Pedidos não pagos'], ['carrinhos', 'Saíram antes do pedido']].map(([v, t]) => `<button type="button" data-vista="${v}" aria-pressed="${vistaAbandono === v}">${t}</button>`).join('')}</div>` +
    `<div class="segmented" role="group" aria-label="Período">${[[1, 'Hoje'], [7, '7 dias'], [30, '30 dias']].map(([v, t]) => `<button type="button" data-dias="${v}" aria-pressed="${diasAbandono === v}">${t}</button>`).join('')}</div></div><div data-corpo class="mt-2">${skeleton('linhas', { linhas: 5 })}</div>`;
  for (const b of box.querySelectorAll('[data-dias]')) b.onclick = () => { diasAbandono = Number(b.dataset.dias); ctx.recarregar(); };
  for (const b of box.querySelectorAll('[data-vista]')) b.onclick = () => { vistaAbandono = b.dataset.vista; ctx.recarregar(); };
  if (vistaAbandono === 'carrinhos') return carrinhosAbandonados(box.querySelector('[data-corpo]'), ctx, diasAbandono);
  await renderAba(box.querySelector('[data-corpo]'), ctx, 'abandonados', ini, hoje);
}

// Fase 13 (migração 057): quem marcou "pode me lembrar deste carrinho" na finalização e não criou pedido.
const SITUACAO_CARRINHO = { aberto: ['em aberto', 'warning'], pedido: ['criou pedido', 'info'], pago: ['comprou', 'success'] };
let cupomRecuperacao = '';
async function carrinhosAbandonados(alvo, ctx, dias) {
  const rec = (acao, dados = {}) => ctx.request('/rest/v1/rpc/sc_recuperacao', { acao, dados });
  let d;
  try { d = await rec('listar', { dias }); } catch (e) {
    if (e?.status === 404 || /sc_recuperacao|schema cache/i.test(e?.message || '')) {
      alvo.innerHTML = empty({ icone: 'db', titulo: 'Falta rodar a migração 057', texto: 'Rode <span class="mono">db/migrations/057_carrinho_abandonado.sql</span> no SQL Editor do Supabase (depois da 056). A opção "pode me lembrar" aparece na finalização logo depois.' });
      return;
    }
    throw e;
  }
  if (!ctx.ativo()) return;
  const link = (c) => `${loja}/carrinho/recuperar/${c.id}${cupomRecuperacao ? '?cupom=' + encodeURIComponent(cupomRecuperacao) : ''}`;
  const itens = (c) => (c.itens || []).map((i) => `${i.produto} nº ${i.tamanho}${i.quantidade > 1 ? ' ×' + i.quantidade : ''}`).join(', ');
  const msg = (c) => `Olá${c.nome ? ', ' + c.nome.split(' ')[0] : ''}! Aqui é da SportsChuteiras. Vi que você separou ${(c.itens || [])[0]?.produto || 'uma chuteira'} e não terminou a compra. ` +
    (cupomRecuperacao ? `Use o cupom ${cupomRecuperacao} para fechar com desconto. ` : '') + `Seu carrinho está aqui: ${link(c)}`;
  const kpi = (t, v, s = '', cor = '') => `<article class="kpi${cor ? ' kpi--' + cor : ''}"><span class="kpi-top">${esc(t)}</span><strong>${v}</strong>${s ? `<small>${s}</small>` : ''}</article>`;
  alvo.innerHTML = `<section class="kpis kpis--compacto mt-2">${kpi('Contatos guardados', num(d.quantidade), 'aceitaram receber lembrete')}` +
    kpi('Ainda em aberto', esc(brl(d.valor)), 'em produtos', d.quantidade - d.recuperados ? 'amber' : '') +
    kpi('Compraram depois', num(d.recuperados), esc(brl(d.valor_recuperado)) + ' · ' + pct(d.quantidade ? d.recuperados / d.quantidade : null), 'green') +
    kpi('Já chamados', num(d.contatados)) + '</section>' +
    `<div class="notice notice--info mt-2">${icon('info', 18)}<div>Só aparece quem marcou "pode me lembrar deste carrinho" na finalização e ficou 20 minutos sem concluir. O link refaz o carrinho no celular do cliente. Os contatos são apagados sozinhos depois de 30 dias; quem pedir para não ser chamado, apague na hora.</div></div>` +
    `<form class="form card-body cupom-recuperacao mt-2" data-cupom-rec><label class="field">Cupom no link (opcional)<input name="cupom" maxlength="30" autocomplete="off" value="${esc(cupomRecuperacao)}" placeholder="Ex.: VOLTA10"></label><button class="btn btn--secondary btn--sm">${icon('check', 15)} Usar na mensagem</button><small class="muted">O cupom precisa existir e estar ativo em Cupons; a loja confere ao finalizar.</small></form>` +
    '<section class="card mt-2"><div class="card-body card-body--flush" data-lista-carrinhos></div></section>';
  const lista = alvo.querySelector('[data-lista-carrinhos]');
  lista.innerHTML = d.lista.length ? tabela([
    { chave: 'nome', titulo: 'Cliente', html: (c) => `<b>${esc(c.nome || '—')}</b><br><small class="muted">${esc(c.email || '')}${c.email ? ' · ' : ''}${esc(c.telefone)}</small>`, sort: false },
    { chave: 'itens', titulo: 'Carrinho', html: (c) => `${esc(itens(c))}<br><small class="muted">${esc(relativo(c.atualizado))}</small>`, sort: false },
    { chave: 'subtotal', titulo: 'Valor', classe: 'num', html: (c) => `<b>${esc(brl(c.subtotal))}</b>`, sort: false },
    { chave: 'situacao', titulo: 'Situação', sort: false, html: (c) => badge(...SITUACAO_CARRINHO[c.situacao]) + (c.pedido ? ` <small class="muted">#${esc(c.pedido)}</small>` : '') +
      (c.contatado_em ? `<br><small class="muted">chamado ${esc(relativo(c.contatado_em))}${c.contatado_por ? ' por ' + esc(c.contatado_por) : ''}</small>` : '') },
    { chave: 'acao', titulo: '', classe: 'actions-col', sort: false, html: (c) => {
      const w = whatsappDe(c.telefone);
      return (w && c.situacao !== 'pago' ? `<a class="btn btn--secondary btn--sm" data-chamar="${esc(c.id)}" href="https://wa.me/${w}?text=${encodeURIComponent(msg(c))}" target="_blank" rel="noopener">${icon('whatsapp', 15)} Chamar</a> ` : '') +
        (!c.contatado_em && c.situacao !== 'pago' ? `<button type="button" class="btn btn--ghost btn--sm" data-marcar="${esc(c.id)}">${icon('check', 14)} Já chamei</button> ` : '') +
        `<button type="button" class="btn btn--ghost btn--sm" data-apagar="${esc(c.id)}" aria-label="Apagar contato de ${esc(c.nome || c.telefone)}">Apagar</button>`; } },
  ], d.lista) : empty({ icone: 'cart', titulo: 'Ninguém por aqui', texto: 'Quando um cliente marcar "pode me lembrar" e sair da finalização sem comprar, ele aparece aqui depois de 20 minutos.' });
  alvo.querySelector('[data-cupom-rec]').onsubmit = (e) => {
    e.preventDefault();
    cupomRecuperacao = String(e.target.cupom.value || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 30);
    carrinhosAbandonados(alvo, ctx, dias);
  };
  lista.onclick = async (e) => {
    const chamar = e.target.closest('[data-chamar]'), marcar = e.target.closest('[data-marcar]'), apagar = e.target.closest('[data-apagar]');
    try {
      // Abrir o WhatsApp já registra que o cliente foi chamado (evita duas pessoas chamarem o mesmo cliente).
      if (chamar) { rec('contatado', { id: chamar.dataset.chamar }).catch(() => {}); return; }
      if (marcar) { await rec('contatado', { id: marcar.dataset.marcar }); ctx.aviso('Marcado como chamado.'); return carrinhosAbandonados(alvo, ctx, dias); }
      if (apagar && await confirmar({ titulo: 'Apagar este contato?', texto: 'Nome, contato e itens deste carrinho saem do banco. Use quando o cliente pedir para não ser chamado.', ok: 'Apagar', perigo: true })) {
        await rec('descartar', { id: apagar.dataset.apagar }); ctx.aviso('Contato apagado.'); return carrinhosAbandonados(alvo, ctx, dias);
      }
    } catch (err) { ctx.falha(err); }
  };
}
