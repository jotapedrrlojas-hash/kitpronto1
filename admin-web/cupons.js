// Cupons: criar, ativar e desativar. A loja confere tudo no servidor ao criar o pedido (migração 015).
// Fase 12 (migração 056): limite de usos por cliente (e-mail, celular ou CPF) e "quem usou" com repetições.
import { esc, icon, brl, num, badge, situacoesPedido, cabecalho, tabelaViva, painelLateral, carregando, campo, dataHora } from './ui.js';

const centavos = (v) => (v === '' || v == null ? '' : String(Math.round(Number(String(v).replace(',', '.')) * 100)));
const iso = (v) => (v ? new Date(v).toISOString() : '');
const porCliente = (c) => (c.limite_cliente ? `${num(c.limite_cliente)} por cliente` : '');
const regra = (c) => (c.tipo === 'percent' ? c.valor + '% off' : brl(c.valor) + ' off') + (c.minimo ? ' · mínimo ' + brl(c.minimo) : '');
const situacao = (c) => {
  const agora = Date.now();
  if (!c.ativo) return ['Desativado', 'neutral'];
  if (c.inicio && Date.parse(c.inicio) > agora) return ['Agendado', 'info'];
  if (c.fim && Date.parse(c.fim) <= agora) return ['Expirado', 'danger'];
  if (c.limite && c.usos >= c.limite) return ['Esgotado', 'warning'];
  return ['Ativo', 'success'];
};

export async function cupons(box, ctx) {
  const call = (acao, dados = {}) => ctx.request('/rest/v1/rpc/sc_cupom', { acao, dados });
  const lista = await call('listar');
  if (!ctx.ativo()) return;
  // Sem a 056 o banco ignora o limite por cliente: o campo some para não prometer o que não vale.
  const com056 = !lista.length || 'limite_cliente' in lista[0];
  box.innerHTML = cabecalho('Cupons de desconto', 'O desconto vale só sobre os produtos (o frete não muda). Usos contam pedidos não cancelados; Pix expirado devolve o uso. Cupons não são apagados: desative quando não quiser mais.',
    `<button type="button" class="btn btn--primary" data-novo>${icon('plus', 16)} Criar cupom</button>`) +
    `<section class="kpis">${[['Cupons ativos', lista.filter((c) => situacao(c)[0] === 'Ativo').length, 'ticket'], ['Usos em pedidos', lista.reduce((s, c) => s + Number(c.usos || 0), 0), 'bag'], ['Pedidos pagos com cupom', lista.reduce((s, c) => s + Number(c.pagos || 0), 0), 'check']]
      .map(([t, v, ic]) => `<article class="kpi"><span class="kpi-top">${t}<span class="kpi-ico">${icon(ic, 18)}</span></span><strong>${num(v)}</strong></article>`).join('')}</section>` +
    (com056 ? '' : `<div class="notice notice--warning mt-2">${icon('alert', 18)}<div>Para limitar o uso por cliente e ver quem usou cada cupom, rode a migração <span class="mono">056_cupom_por_cliente.sql</span> (Configurações → Banco de dados).</div></div>`) +
    `<section class="card mt-3"><div class="toolbar"><label class="search">${icon('search', 18)}<input type="search" data-busca placeholder="Buscar código" aria-label="Buscar cupom"></label></div><div data-tabela></div></section>`;
  tabelaViva(box.querySelector('[data-tabela]'), [
    { chave: 'codigo', titulo: 'Código', classe: 'cell-first', html: (c) => `<b class="mono">${esc(c.codigo)}</b>` },
    { chave: 'regra', titulo: 'Desconto', valor: regra, html: (c) => esc(regra(c)) },
    { chave: 'periodo', titulo: 'Validade', sort: false, html: (c) => (c.inicio || c.fim ? esc((c.inicio ? dataHora(c.inicio) : 'já') + ' → ' + (c.fim ? dataHora(c.fim) : 'sem fim')) : '<span class="muted">Sem prazo</span>') },
    { chave: 'usos', titulo: 'Usos', classe: 'num', valor: (c) => Number(c.usos), html: (c) => esc(num(c.usos) + (c.limite ? ' / ' + num(c.limite) : '')) + `<small class="muted"> · ${esc(num(c.pagos))} pago(s)${c.limite_cliente ? ' · ' + esc(porCliente(c)) : ''}</small>` },
    { chave: 'sit', titulo: 'Situação', valor: (c) => situacao(c)[0], html: (c) => badge(...situacao(c)) },
    { chave: 'acao', titulo: '', sort: false, classe: 'actions-col', html: (c) => (com056 ? `<button type="button" class="btn btn--ghost btn--sm" data-usos="${esc(c.codigo)}">${icon('users', 14)} Quem usou</button> ` : '') + `<button type="button" class="btn ${c.ativo ? 'btn--secondary' : 'btn--success'} btn--sm" data-alternar="${esc(c.codigo)}">${c.ativo ? 'Desativar' : 'Ativar'}</button>` },
  ], lista, { vazio: 'Nenhum cupom criado ainda.', busca: box.querySelector('[data-busca]') });
  box.querySelector('[data-tabela] table')?.classList.add('table--cards');
  box.querySelector('[data-tabela]').addEventListener('click', (e) => {
    const u = e.target.closest('[data-usos]');
    if (u) return quemUsou(ctx, call, lista.find((x) => x.codigo === u.dataset.usos));
    const b = e.target.closest('[data-alternar]'); if (!b) return;
    const c = lista.find((x) => x.codigo === b.dataset.alternar);
    carregando(b, async () => { try { await call(c.ativo ? 'desativar' : 'ativar', { codigo: c.codigo }); ctx.aviso('Cupom ' + c.codigo + (c.ativo ? ' desativado.' : ' ativado.')); ctx.recarregar(); } catch (err) { ctx.falha(err); } });
  });
  box.querySelector('[data-novo]').onclick = () => {
    const d = painelLateral({ titulo: 'Criar cupom', subtitulo: 'O cliente digita o código na finalização da compra.' });
    d.corpo.innerHTML = '<form class="form">' + campo('Código', '<input name="codigo" required minlength="3" maxlength="30" pattern="[A-Za-z0-9]{3,30}" autocomplete="off" class="mono" placeholder="BEMVINDO10">', 'Letras e números, sem espaços.') +
      '<div class="form-grid">' + campo('Tipo', '<select name="tipo" required><option value="percent">Percentual (%)</option><option value="fixed">Valor fixo (R$)</option></select>') +
      campo('Desconto', '<input name="valor" required inputmode="decimal" placeholder="10">', '<span data-ajuda>% de 1 a 90.</span>') + '</div>' +
      campo('Pedido mínimo em produtos (R$)', '<input name="minimo" inputmode="decimal" placeholder="Opcional">', 'Obrigatório e maior que o desconto no valor fixo.') +
      '<div class="form-grid">' + campo('Limite total de usos', '<input name="limite" type="number" min="1" max="1000000" placeholder="Sem limite">') +
      (com056 ? campo('Usos por cliente', '<input name="limite_cliente" type="number" min="1" max="1000" placeholder="Sem limite">', 'Ex.: 1 para cupom de primeira compra. Reconhece o cliente pelo e-mail, celular ou CPF.') : '') + '</div>' +
      '<div class="form-grid">' + campo('Começa em', '<input name="inicio" type="datetime-local">') + campo('Termina em', '<input name="fim" type="datetime-local">') + '</div>' +
      `<div class="drawer-foot"><button type="button" class="btn btn--secondary" data-fechar>Cancelar</button><button class="btn btn--primary">${icon('check', 16)} Criar cupom</button></div></form>`;
    const f = d.corpo.querySelector('form');
    f.codigo.oninput = () => { f.codigo.value = f.codigo.value.toUpperCase(); };
    f.tipo.onchange = () => { f.querySelector('[data-ajuda]').textContent = f.tipo.value === 'percent' ? '% de 1 a 90.' : 'Valor em reais, ex.: 20,00.'; };
    d.proteger(() => Boolean(f.codigo.value || f.valor.value));
    f.onsubmit = (e) => { e.preventDefault(); carregando(f.querySelector('.btn--primary'), async () => {
      const v = Object.fromEntries(new FormData(f));
      if (v.inicio && v.fim && v.fim <= v.inicio) return ctx.falha(Error('O término precisa ser depois do início.'));
      if (v.limite && v.limite_cliente && Number(v.limite_cliente) > Number(v.limite)) return ctx.falha(Error('O limite por cliente não pode passar do limite total.'));
      try {
        await call('criar', { codigo: v.codigo, tipo: v.tipo, valor: v.tipo === 'fixed' ? centavos(v.valor) : String(Math.round(Number(String(v.valor).replace(',', '.')))), minimo: centavos(v.minimo), limite: v.limite, ...(com056 ? { limite_cliente: v.limite_cliente } : {}), inicio: iso(v.inicio), fim: iso(v.fim) });
        d.proteger(null); d.fechar(); ctx.aviso('Cupom ' + v.codigo.toUpperCase() + ' criado.'); ctx.recarregar();
      } catch (err) { ctx.falha(err); }
    }); };
  };
}

/** Pedidos que usaram o cupom, quem repetiu e o limite por cliente (editável). */
async function quemUsou(ctx, call, c) {
  const d = painelLateral({ titulo: 'Quem usou ' + c.codigo, subtitulo: esc(regra(c)), largura: 'lg' });
  d.corpo.innerHTML = '<p class="muted">Carregando…</p>';
  let usos;
  try { usos = await call('usos', { codigo: c.codigo }); } catch (err) { d.corpo.innerHTML = `<p class="muted">${esc(err.message)}</p>`; return; }
  const repetidos = new Set(usos.filter((u) => u.outros_usos > 0 && u.situacao !== 'cancelled').map((u) => u.email)).size;
  d.corpo.innerHTML = `<form class="form card-body cupom-limite" data-limite><div class="form-grid">` +
    campo('Usos por cliente', `<input name="limite_cliente" type="number" min="1" max="1000" value="${esc(c.limite_cliente ?? '')}" placeholder="Sem limite">`, 'Vale para os próximos pedidos. Pedido cancelado ou Pix expirado devolve o uso.') +
    `<div class="row"><button class="btn btn--primary">${icon('check', 16)} Salvar limite</button></div></div></form>` +
    `<div class="kpis mt-2"><article class="kpi"><span class="kpi-top">Pedidos com o cupom</span><strong>${num(usos.length)}</strong><small>Inclui cancelados (não contam no limite)</small></article>` +
    `<article class="kpi"><span class="kpi-top">Clientes que repetiram</span><strong>${num(repetidos)}</strong><small>Mesmo e-mail, celular ou CPF em outro pedido</small></article></div>` +
    '<div data-usos-tabela class="mt-2"></div>';
  tabelaViva(d.corpo.querySelector('[data-usos-tabela]'), [
    { chave: 'numero', titulo: 'Pedido', html: (u) => `<a class="mono" href="#/pedidos?busca=${encodeURIComponent(u.numero)}">#${esc(u.numero)}</a>` },
    { chave: 'criado', titulo: 'Data', classe: 'nowrap', valor: (u) => u.criado, html: (u) => esc(dataHora(u.criado)) },
    { chave: 'cliente', titulo: 'Cliente', html: (u) => `${esc(u.cliente || '—')}<br><small class="muted">${esc(u.email || '')}</small>` },
    { chave: 'desconto', titulo: 'Desconto', classe: 'num', valor: (u) => u.desconto, html: (u) => esc(brl(u.desconto)) },
    { chave: 'situacao', titulo: 'Situação', html: (u) => badge(...(u.situacao === 'cancelled' ? ['Cancelado (uso devolvido)', 'neutral'] : situacoesPedido[u.situacao] || [u.situacao, 'neutral'])) + (u.outros_usos > 0 ? ' ' + badge(`Repetiu (+${u.outros_usos})`, 'danger') : '') },
  ], usos, { vazio: 'Ninguém usou este cupom ainda.' });
  const f = d.corpo.querySelector('[data-limite]');
  f.onsubmit = (e) => { e.preventDefault(); carregando(f.querySelector('button'), async () => {
    try { await call('limite_cliente', { codigo: c.codigo, limite_cliente: f.limite_cliente.value }); ctx.aviso('Limite por cliente salvo.'); d.fechar(); ctx.recarregar(); } catch (err) { ctx.falha(err); }
  }); };
}
