// Pedidos: lista com busca, filtro por situação e paginação; detalhes em painel lateral com itens, totais,
// preparação e envio (sc_envio grava o histórico que o cliente vê no rastreio). Nada é inventado.
import { esc, icon, brl, badge, badgePedido, pagamentoDoPedido, situacoesPedido, dataHora, cabecalho, tabelaViva, paginacao, painelLateral, carregando, confirmar, empty, skeleton } from './ui.js';
import { compradorDoPedido, contatoHtml } from './clientes.js';
import { novoPedidoManual } from './pedido-manual.js';
import { apagarPedidos, PERFIS_APAGAR } from './pedidos-apagar.js';
import { contagensFilas, chipsFilas, explicacaoFila, listarFila, ultimaConsultaHtml, detalheFila, cobrancasHtml, remessaHtml, ligarPostagem } from './pedidos-filas.js';

const PERFIS_MANUAL = ['superadmin', 'store_admin', 'gerente', 'atendimento'];
// Conferir pagamento no gateway; confirmar um pagamento em revisão só administrador ou gerente.
const PERFIS_CONFERIR = ['superadmin', 'store_admin', 'gerente', 'atendimento'];
const PERFIS_REVISAO = ['superadmin', 'store_admin', 'gerente'];
let ultimaVarredura = 0;

let filtro = { busca: '', estado: '', fila: '' }, pagina = 0;
const ESTADOS = [['', 'Todos'], ['awaiting_payment', 'Aguardando pagamento'], ['confirmed', 'A preparar'], ['preparing', 'Em preparação'], ['shipped', 'Enviados'], ['in_transit', 'Em trânsito'], ['delivered', 'Entregues'], ['cancelled', 'Cancelados'], ['refunded', 'Reembolsados']];
// Ação principal de cada situação (todas abrem o pedido, já na parte certa).
const ACAO_PRINCIPAL = { awaiting_payment: 'Ver pagamento', confirmed: 'Preparar', preparing: 'Enviar', shipped: 'Acompanhar', in_transit: 'Acompanhar' };
const TRANSPORTADORAS = ['Correios', 'Jadlog', 'Loggi', 'J&T Express', 'Total Express'];

export async function pedidos(box, ctx) {
  // Links de outras telas: #/pedidos?estado=…, ?fila=… ou ?busca=… (aplicados uma vez por link).
  const de = ['estado', 'fila', 'busca'].map((k) => ctx.params[k] ?? '').join('|');
  if (de !== '||' && de !== filtro._de) { filtro = { busca: ctx.params.busca ?? '', estado: ctx.params.estado ?? '', fila: ctx.params.fila ?? '', _de: de }; pagina = 0; }
  const [dados, contagens] = await Promise.all([
    filtro.fila ? listarFila(ctx, filtro.fila, pagina) : ctx.operacao('pedidos', { busca: filtro.busca, estado: filtro.estado, pagina }),
    contagensFilas(ctx)]);
  if (!ctx.ativo()) return;
  if (!contagens && filtro.fila) { filtro.fila = ''; return ctx.recarregar(); }
  const comConsulta = ['pix_aberto', 'pix_expirado', 'divergencia'].includes(filtro.fila);
  const podeManual = PERFIS_MANUAL.includes(ctx.role);
  box.innerHTML = cabecalho('Pedidos', 'Pedidos gravados no banco da loja. Clique em um pedido para ver itens, totais, preparação e envio.',
    (PERFIS_APAGAR.includes(ctx.role) ? `<button type="button" class="btn btn--secondary" data-apagar-pedidos>${icon('trash', 16)} Apagar pedidos</button>` : '') +
    (podeManual ? `<button type="button" class="btn btn--primary" data-manual>${icon('plus', 16)} Novo pedido manual</button>` : '')) +
    '<section class="card">' + chipsFilas(contagens, filtro.fila) +
    (filtro.fila ? `<p class="muted fila-explica"><small>${esc(explicacaoFila(filtro.fila))} Fila dos últimos 60 dias.</small></p>` : '') +
    `<form class="toolbar" data-filtro${filtro.fila ? ' hidden' : ''}><label class="search">${icon('search', 18)}<input name="busca" type="search" maxlength="100" placeholder="Buscar por número, cliente ou código de rastreio" value="${esc(filtro.busca)}" aria-label="Buscar pedidos"></label>` +
    `<select class="select" name="estado" aria-label="Situação">${ESTADOS.map(([v, t]) => `<option value="${v}"${filtro.estado === v ? ' selected' : ''}>${t}</option>`).join('')}</select>` +
    `<button class="btn btn--primary">${icon('filter', 16)} Filtrar</button>${filtro.busca || filtro.estado ? '<button type="button" class="btn btn--ghost" data-limpar>Limpar</button>' : ''}</form>` +
    '<div data-tabela></div>' + paginacao(pagina, dados.length) + '</section>' +
    '<p class="muted mt-2"><small>A coluna Pagamento é derivada da situação do pedido: ele só sai de “Aguardando pagamento” quando o gateway confirma o Pix. Os detalhes de cada cobrança estão em Pagamentos.</small></p>';
  tabelaViva(box.querySelector('[data-tabela]'), [
    { chave: 'numero', titulo: 'Pedido', classe: 'cell-first', valor: (r) => Number(r.numero), html: (r) => `<b>#${esc(r.numero)}</b>` },
    { chave: 'cliente', titulo: 'Cliente', classe: 'm-cliente', html: (r) => esc(r.cliente || 'Cliente sem cadastro') },
    { chave: 'criado', titulo: 'Data', classe: 'nowrap m-oculto', html: (r) => esc(dataHora(r.criado)) },
    { chave: 'centavos', titulo: 'Valor', classe: 'num m-valor', valor: (r) => Number(r.centavos), html: (r) => `<b>${esc(brl(r.centavos))}</b>` },
    { chave: 'pagamento', titulo: 'Pagamento', classe: 'm-oculto', valor: (r) => pagamentoDoPedido(r.status)[0], html: (r) => { const [t, tom] = pagamentoDoPedido(r.status); return badge(t, tom); } },
    { chave: 'status', titulo: 'Situação', classe: 'm-status', valor: (r) => (situacoesPedido[r.status] || [r.status])[0], html: (r) => badgePedido(r.status) },
    comConsulta ? { chave: 'consulta', titulo: 'Última consulta ao gateway', classe: 'm-oculto', sort: false, html: (r) => ultimaConsultaHtml(r.ultima_consulta) }
      : { chave: 'rastreio', titulo: 'Rastreio', classe: 'm-oculto', html: (r) => (r.rastreio ? `<span class="mono">${esc(r.rastreio)}</span>` : '<span class="muted">—</span>') },
    { chave: 'abrir', titulo: '', sort: false, classe: 'actions-col m-acao', html: (r) => `<span class="btn btn--ghost btn--sm">${esc(ACAO_PRINCIPAL[r.status] || 'Detalhes')} ${icon('chevron', 14)}</span>` },
  ], dados, { vazio: filtro.fila ? 'Nenhum pedido nesta fila. Tudo em dia.' : filtro.busca || filtro.estado ? 'Nenhum pedido com esses filtros.' : 'Nenhum pedido registrado ainda.', aoClicar: (p) => detalhe(p, ctx) });
  box.querySelector('[data-tabela] table')?.classList.add('table--cards', 'table--pedidos');
  const manual = box.querySelector('[data-manual]');
  if (manual) manual.onclick = () => novoPedidoManual(ctx, { aoCriar: () => ctx.recarregar() });
  const apagar = box.querySelector('[data-apagar-pedidos]');
  if (apagar) apagar.onclick = () => apagarPedidos(ctx, { aoApagar: () => ctx.recarregar() });
  const f = box.querySelector('[data-filtro]');
  f.onsubmit = (e) => { e.preventDefault(); const d = Object.fromEntries(new FormData(f)); filtro = { busca: d.busca.trim(), estado: d.estado, fila: '', _de: filtro._de }; pagina = 0; ctx.recarregar(); };
  for (const c of box.querySelectorAll('[data-fila]')) c.onclick = () => { filtro = { busca: '', estado: '', fila: filtro.fila === c.dataset.fila ? '' : c.dataset.fila, _de: filtro._de }; pagina = 0; ctx.recarregar(); };
  f.estado.onchange = () => f.requestSubmit();
  const limpar = box.querySelector('[data-limpar]');
  if (limpar) limpar.onclick = () => { filtro = { busca: '', estado: '', fila: '', _de: filtro._de }; pagina = 0; ctx.recarregar(); };
  for (const b of box.querySelectorAll('[data-page]')) b.onclick = () => { pagina = Math.max(0, pagina + Number(b.dataset.page)); ctx.recarregar(); };
  if (PERFIS_CONFERIR.includes(ctx.role) && dados.some((r) => r.status === 'awaiting_payment') && Date.now() - ultimaVarredura > 2 * 60_000) {
    ultimaVarredura = Date.now();
    ctx.chamarLoja('/api/painel/pagamento', { acao: 'pendentes' }).then((r) => {
      if (!r.confirmados?.length || !ctx.ativo()) return;
      ctx.aviso(r.confirmados.length === 1 ? 'Pagamento do pedido #' + r.confirmados[0] + ' confirmado pelo gateway.' : 'Pagamentos confirmados pelo gateway: #' + r.confirmados.join(', #') + '.');
      ctx.recarregar();
    }).catch(() => {});
  }
}

async function detalhe(p, ctx) {
  const d = painelLateral({ titulo: 'Pedido #' + p.numero, subtitulo: esc(dataHora(p.criado)) + ' · ' + badgePedido(p.status), largura: 'md' });
  d.corpo.innerHTML = skeleton('detalhe');
  let info;
  let comprador = null, fila = null;
  try { [info, comprador, fila] = await Promise.all([ctx.rpc('detalhe_pedido', { numero: p.numero }), compradorDoPedido(ctx, p.numero), detalheFila(ctx, p.numero)]); }
  catch (e) { d.corpo.innerHTML = empty({ icone: 'alert', titulo: 'Não foi possível carregar o pedido', texto: esc(e.message) }); return; }
  const [pagT, pagTom] = pagamentoDoPedido(p.status);
  const podeEnviar = ctx.pode('pedidos') && ['confirmed', 'preparing', 'shipped'].includes(p.status);
  d.corpo.innerHTML =
    `<section class="card"><div class="card-head"><h3>${icon('users', 18)} Cliente</h3></div><div class="card-body"><dl class="dl"><dt>Nome</dt><dd>${esc(p.cliente || 'Cliente sem cadastro')}</dd><dt>Pagamento</dt><dd>${badge(pagT, pagTom)}</dd><dt>Situação</dt><dd>${badgePedido(p.status)}</dd></dl>` +
    (comprador ? `<h4 class="mt-2">${icon('truck', 16)} Contato e endereço de entrega</h4>` + contatoHtml(comprador) +
      `<div class="row mt-1"><button type="button" class="btn btn--ghost btn--sm" data-cpf>${icon('eye', 15)} Mostrar CPF</button><span class="mono" data-cpf-valor></span></div>` +
      '<p class="muted mt-1"><small>Consulta registrada na Auditoria. O CPF fica criptografado e só aparece ao clicar.</small></p>'
      : '<p class="muted mt-1"><small>E-mail, telefone e endereço aparecem aqui depois da migração 035 (perfis: administrador, gerente e atendimento).</small></p>') + '</div></section>' +
    cobrancasHtml(fila) +
    (p.status === 'awaiting_payment' && PERFIS_CONFERIR.includes(ctx.role) ? `<section class="card"><div class="card-head"><h3>${icon('money', 18)} Consultar pagamento</h3></div><div class="card-body">` +
      '<p class="muted">Cliente pagou e o pedido não saiu de “Aguardando pagamento”? Consulte a cobrança direto no gateway (Mercado Pago, Stripe ou Pix). Só consulta: não gera cobrança nova. O pedido só é confirmado se o gateway disser que está pago, com o valor certo.</p>' +
      `<div class="row"><button type="button" class="btn btn--primary btn--sm" data-conferir>${icon('refresh', 15)} Consultar pagamento</button></div><div data-conferir-resultado></div></div></section>` : '') +
    `<section class="card"><div class="card-head"><h3>${icon('box', 18)} Produtos (${info.itens.length})</h3></div><div class="card-body"><div class="items">` +
    info.itens.map((v) => `<div class="item"><div><b>${esc(v.nome)}</b><small>BR ${esc(v.tamanho)} · ${esc(v.cor)} · <span class="mono">${esc(v.sku)}</span></small></div><div class="text-right"><b>${esc(brl(v.unitario * v.quantidade))}</b><small>${esc(v.quantidade)} × ${esc(brl(v.unitario))}</small></div></div>`).join('') +
    '</div></div></section>' +
    `<section class="card"><div class="card-head"><h3>${icon('money', 18)} Valores</h3></div><div class="card-body"><div class="totals"><div><span>Subtotal</span><span>${esc(brl(info.subtotal))}</span></div>` +
    (info.desconto ? `<div><span>Desconto</span><span class="text-success">− ${esc(brl(info.desconto))}</span></div>` : '') +
    `<div><span>Frete</span><span>${info.frete ? esc(brl(info.frete)) : 'Grátis'}</span></div><div class="total"><span>Total</span><span>${esc(brl(info.total))}</span></div></div></div></section>` +
    `<section class="card"><div class="card-head"><h3>${icon('truck', 18)} Entrega e rastreamento</h3></div><div class="card-body form">` +
    (p.rastreio ? `<dl class="dl"><dt>Código</dt><dd class="mono">${esc(p.rastreio)}</dd></dl>` : '<p class="muted">Nenhum envio registrado.</p>') +
    remessaHtml(fila, ctx.pode('pedidos') && ['confirmed', 'preparing'].includes(p.status)) +
    (p.status === 'confirmed' && ctx.pode('preparar') ? `<div class="notice">${icon('info', 18)}<div><b>Pagamento confirmado.</b> Inicie a preparação para separar os produtos.<div class="row"><button type="button" class="btn btn--primary btn--sm" data-preparar>${icon('box', 15)} Iniciar preparação</button></div></div></div>` : '') +
    (podeEnviar ? `<form class="form" data-envio="enviar"><div class="form-grid"><label class="field"><span class="field-label">Transportadora</span><input name="transportadora" list="sc-transp" maxlength="80" required></label>` +
      `<label class="field"><span class="field-label">Código de rastreio</span><input name="codigo" maxlength="64" required pattern="[A-Za-z0-9][A-Za-z0-9\\-]{2,63}" value="${esc(p.rastreio || '')}"></label></div>` +
      `<datalist id="sc-transp">${TRANSPORTADORAS.map((t) => `<option value="${esc(t)}">`).join('')}</datalist><div class="row"><button class="btn btn--primary">${icon('truck', 16)} ${p.status === 'shipped' ? 'Corrigir envio' : 'Registrar envio'}</button></div></form>` : '') +
    (ctx.pode('pedidos') && ['shipped', 'in_transit'].includes(p.status) ? `<div class="row">${p.status === 'shipped' ? '<button type="button" class="btn btn--secondary" data-envio-acao="em_transito">Marcar em trânsito</button>' : ''}<button type="button" class="btn btn--success" data-envio-acao="entregue">${icon('check', 16)} Marcar entregue</button></div>` : '') +
    '<p class="muted"><small>Cada etapa vira histórico do pedido e aparece para o cliente no rastreio da loja.</small></p></div></section>' +
    (PERFIS_APAGAR.includes(ctx.role) && ['awaiting_payment', 'cancelled', 'confirmed', 'preparing'].includes(p.status)
      ? `<div class="row"><span class="spacer"></span><button type="button" class="btn btn--ghost btn--sm" data-apagar-este>${icon('trash', 15)} Apagar este pedido (teste)</button></div>` : '');
  const pronto = (texto) => { d.fechar(); ctx.aviso(texto); ctx.recarregar(); };
  ligarPostagem(d.corpo, ctx, p.numero, pronto);
  const este = d.corpo.querySelector('[data-apagar-este]');
  if (este) este.onclick = () => { d.fechar(); apagarPedidos(ctx, { numero: p.numero, aoApagar: () => ctx.recarregar() }); };
  const verCpf = d.corpo.querySelector('[data-cpf]');
  if (verCpf) verCpf.onclick = () => carregando(verCpf, async () => {
    const alvo = d.corpo.querySelector('[data-cpf-valor]');
    try { const r = await ctx.chamarLoja('/api/painel/cpf', { acao: 'ver', numero: p.numero }); alvo.textContent = r.cpf ? 'CPF ' + r.cpf : r.mensagem; if (r.cpf) verCpf.hidden = true; }
    catch (e) { alvo.textContent = ''; ctx.falha(e); }
  });
  const conferir = d.corpo.querySelector('[data-conferir]');
  const conferirPagamento = (botao, aceitarRevisao = false) => carregando(botao, async () => {
    const alvo = d.corpo.querySelector('[data-conferir-resultado]');
    try {
      const r = await ctx.chamarLoja('/api/painel/pagamento', { acao: 'conferir', numero: p.numero, ...(aceitarRevisao ? { aceitarRevisao: true } : {}) });
      if (r.situacao === 'confirmado') return pronto('Pedido #' + p.numero + ': pagamento confirmado pelo gateway.');
      const tom = r.situacao === 'revisao' ? 'warning' : ['pendente', 'nao_encontrado'].includes(r.situacao) ? 'info' : 'danger';
      alvo.innerHTML = `<div class="notice${tom === 'info' ? '' : ' notice--' + tom} mt-1">${icon(tom === 'info' ? 'info' : 'alert', 18)}<div>${esc(r.mensagem)}` +
        (r.gateway ? `<br><small class="muted">Situação no gateway: <span class="mono">${esc(r.gateway)}</span></small>` : '') +
        (r.situacao === 'revisao' && PERFIS_REVISAO.includes(ctx.role) ? `<div class="row"><button type="button" class="btn btn--success btn--sm" data-aceitar>${icon('check', 15)} Confirmar pagamento</button></div>` : '') + '</div></div>';
      const aceitar = alvo.querySelector('[data-aceitar]');
      if (aceitar) aceitar.onclick = async () => {
        if (!(await confirmar({ titulo: 'Confirmar o pagamento do pedido #' + p.numero + '?', texto: 'O gateway informa que está pago. Confira no painel do gateway que o valor de ' + brl(p.centavos) + ' entrou na conta. A confirmação fica registrada na Auditoria.', ok: 'Confirmar pagamento' }))) return;
        conferirPagamento(aceitar, true);
      };
    } catch (e) { alvo.innerHTML = ''; ctx.falha(e); }
  });
  if (conferir) conferir.onclick = () => conferirPagamento(conferir);
  const prep = d.corpo.querySelector('[data-preparar]');
  if (prep) prep.onclick = () => carregando(prep, async () => {
    try { await ctx.rpc('preparar', { numero: p.numero }); pronto('Pedido #' + p.numero + ' em preparação.'); } catch (e) { ctx.falha(e); }
  });
  const form = d.corpo.querySelector('form[data-envio]');
  if (form) form.onsubmit = (e) => { e.preventDefault(); carregando(form.querySelector('button'), async () => {
    try { await ctx.request('/rest/v1/rpc/sc_envio', { acao: 'enviar', dados: { numero: p.numero, ...Object.fromEntries(new FormData(form)) } }); pronto('Envio do pedido #' + p.numero + ' registrado.'); } catch (err) { ctx.falha(err); }
  }); };
  for (const b of d.corpo.querySelectorAll('[data-envio-acao]')) b.onclick = async () => {
    if (b.dataset.envioAcao === 'entregue' && !(await confirmar({ titulo: 'Marcar como entregue?', texto: 'O cliente verá o pedido como entregue no rastreio.', ok: 'Marcar entregue' }))) return;
    carregando(b, async () => {
      try { await ctx.request('/rest/v1/rpc/sc_envio', { acao: b.dataset.envioAcao, dados: { numero: p.numero } }); pronto('Pedido #' + p.numero + ' atualizado.'); } catch (err) { ctx.falha(err); }
    });
  };
}
