// Clientes (migração 035, sc_dados_clientes): contato, endereço de entrega e histórico de pedidos de cada cliente.
// Os dados vêm dos pedidos feitos na loja (migração 034 liga cada pedido ao cliente pelo e-mail).
// Cada abertura de cliente fica registrada na auditoria. Sem a migração 035, cai na lista simples antiga.
import { esc, icon, brl, num, badgePedido, dataHora, relativo, cabecalho, tabelaViva, paginacao, painelLateral, empty, carregando, skeleton } from './ui.js';
import { listaGestao } from './gestao.js';

const call = (ctx, acao, dados = {}) => ctx.request('/rest/v1/rpc/sc_dados_clientes', { acao, dados });
let busca = '', pagina = 0;

const soDigitos = (t) => String(t || '').replace(/\D/g, '');
/** WhatsApp no formato internacional (55 + DDD + número), ou '' se o telefone não parece celular brasileiro. */
export const whatsappDe = (tel) => { const d = soDigitos(tel).replace(/^0+/, ''); const n = d.length === 13 && d.startsWith('55') ? d.slice(2) : d; return /^[1-9][0-9]9[0-9]{8}$/.test(n) ? '55' + n : ''; };
const fone = (tel) => { const d = soDigitos(tel); return d.length === 11 ? `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}` : d.length === 10 ? `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}` : tel || '—'; };
const cep = (c) => (/^\d{8}$/.test(c || '') ? c.slice(0, 5) + '-' + c.slice(5) : c || '');
/** Endereço em linhas (rua, número e complemento / bairro / cidade-UF e CEP). */
export const enderecoTexto = (e) => (e ? [`${e.rua}, ${e.numero}${e.complemento ? ' – ' + e.complemento : ''}`, e.bairro, `${e.cidade} / ${e.uf}`, 'CEP ' + cep(e.cep)] : []);
const enderecoHtml = (e) => (e ? `<address class="endereco">${enderecoTexto(e).map(esc).join('<br>')}</address>` : '<span class="muted">Sem endereço</span>');

/** Bloco de contato e entrega (usado também no detalhe do pedido). */
export function contatoHtml(c) {
  const w = whatsappDe(c.telefone);
  return `<dl class="dl"><dt>Nome</dt><dd>${esc(c.nome || '—')}</dd>` +
    `<dt>E-mail</dt><dd>${c.email ? `<a href="mailto:${esc(c.email)}">${esc(c.email)}</a>` : '—'}</dd>` +
    `<dt>Telefone</dt><dd>${esc(fone(c.telefone))}${w ? ` · <a href="https://wa.me/${w}" target="_blank" rel="noopener">WhatsApp</a>` : ''}</dd>` +
    (c.endereco !== undefined ? `<dt>Entrega</dt><dd>${enderecoHtml(c.endereco)}</dd>` : '') +
    // Nome da criança (migração 063): dado de menor, só para separar o pedido e imprimir as etiquetas.
    (c.crianca ? `<dt>Criança</dt><dd>${esc(c.crianca)} <small class="muted">(etiquetas)</small></dd>` : '') + '</dl>';
}

const copiar = async (texto, ctx) => { try { await navigator.clipboard.writeText(texto); ctx.aviso('Copiado.'); } catch { ctx.falha(Error('Não foi possível copiar. Selecione o texto e copie manualmente.')); } };

export async function clientes(box, ctx) {
  let dados;
  try { dados = await call(ctx, 'listar', { busca, pagina }); } catch (err) {
    if (!ctx.ativo()) return;
    // Migração 035 ainda não aplicada (ou perfil sem acesso aos dados pessoais): mostra a lista simples.
    await listaGestao('clientes')(box, ctx);
    if (ctx.ativo()) box.querySelector('.page-head, header')?.insertAdjacentHTML('afterend', `<div class="notice notice--warning">${icon('alert', 18)}<div>${/permission|privil|42501/i.test(err.message)
      ? 'Seu perfil não tem acesso a endereço e histórico dos clientes.' : 'Rode a migração <span class="mono">035_dados_clientes.sql</span> no SQL Editor do Supabase para ver endereço, total gasto e histórico de cada cliente.'}</div></div>`);
    return;
  }
  if (!ctx.ativo()) return;
  box.innerHTML = cabecalho('Clientes', 'Quem comprou na loja: contato, cidade, quanto já gastou e o último pedido. Clique para ver endereço e histórico.') +
    '<section class="card">' +
    `<form class="toolbar" data-filtro role="search"><label class="search">${icon('search', 18)}<input name="busca" type="search" maxlength="100" value="${esc(busca)}" placeholder="Buscar nome, e-mail, telefone, cidade, CEP ou nº do pedido" aria-label="Buscar clientes"></label>` +
    `<button class="btn btn--primary">${icon('search', 16)} Buscar</button>${busca ? '<button type="button" class="btn btn--ghost" data-limpar>Limpar</button>' : ''}</form>` +
    '<div data-tabela></div>' + paginacao(pagina, dados.length) + '</section>' +
    '<p class="muted mt-2"><small>Os clientes são criados a cada pedido feito na loja (um por e-mail). Abrir um cliente fica registrado na Auditoria.</small></p>';
  tabelaViva(box.querySelector('[data-tabela]'), [
    { chave: 'nome', titulo: 'Cliente', classe: 'cell-first', html: (r) => `<div class="cell-main"><span class="avatar">${esc((r.nome || '?').trim().split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase())}</span><span><b>${esc(r.nome || 'Sem nome')}</b><small>${esc(r.email)}</small></span></div>` },
    { chave: 'telefone', titulo: 'Telefone', html: (r) => esc(fone(r.telefone)) },
    { chave: 'cidade', titulo: 'Cidade', html: (r) => esc(r.cidade || '—') },
    { chave: 'pedidos', titulo: 'Pedidos', classe: 'num', valor: (r) => Number(r.pedidos), html: (r) => `${esc(num(r.pedidos))}${Number(r.pagos) !== Number(r.pedidos) ? ` <small class="muted">(${esc(num(r.pagos))} pago${Number(r.pagos) === 1 ? '' : 's'})</small>` : ''}` },
    { chave: 'total_pago', titulo: 'Total pago', classe: 'num', valor: (r) => Number(r.total_pago), html: (r) => `<b>${esc(brl(r.total_pago))}</b>` },
    { chave: 'ultimo_pedido', titulo: 'Último pedido', classe: 'nowrap', valor: (r) => (r.ultimo_pedido ? Date.parse(r.ultimo_pedido) : 0), html: (r) => (r.ultimo_pedido ? `<span title="${esc(dataHora(r.ultimo_pedido))}">${esc(relativo(r.ultimo_pedido))}</span>` : '—') },
    { chave: 'abrir', titulo: '', sort: false, classe: 'actions-col', html: () => `<span class="btn btn--ghost btn--sm">Detalhes ${icon('chevron', 14)}</span>` },
  ], dados, { vazio: busca ? 'Nenhum cliente com essa busca.' : 'Nenhum cliente ainda. Eles aparecem aqui a cada pedido feito na loja.', aoClicar: (c) => detalhe(c, ctx) });
  box.querySelector('[data-tabela] table')?.classList.add('table--cards');
  box.querySelector('[data-filtro]').onsubmit = (e) => { e.preventDefault(); busca = e.target.busca.value.trim(); pagina = 0; ctx.recarregar(); };
  box.querySelector('[data-limpar]')?.addEventListener('click', () => { busca = ''; pagina = 0; ctx.recarregar(); });
  for (const b of box.querySelectorAll('[data-page]')) b.onclick = () => { pagina = Math.max(0, pagina + Number(b.dataset.page)); ctx.recarregar(); };
}

async function detalhe(c, ctx) {
  const d = painelLateral({ titulo: c.nome || 'Cliente', subtitulo: esc(c.email), largura: 'md' });
  d.corpo.innerHTML = skeleton('detalhe');
  let info;
  try { info = await call(ctx, 'detalhe', { id: c.id }); }
  catch (e) { d.corpo.innerHTML = empty({ icone: 'alert', titulo: 'Não foi possível carregar o cliente', texto: esc(e.message) }); return; }
  const ultimo = info.pedidos.find((p) => p.endereco)?.endereco || null;
  const pagos = info.pedidos.filter((p) => ['confirmed', 'preparing', 'shipped', 'in_transit', 'delivered'].includes(p.status));
  d.corpo.innerHTML =
    `<section class="card"><div class="card-head"><h3>${icon('users', 18)} Contato e entrega</h3>${ultimo ? '<button type="button" class="btn btn--ghost btn--sm" data-copiar>Copiar endereço</button>' : ''}</div><div class="card-body">` +
      contatoHtml({ ...info, endereco: ultimo }) +
      `<p class="muted mt-1"><small>Endereço do pedido mais recente. Cliente desde ${esc(dataHora(info.cadastro))}.</small></p></div></section>` +
    `<section class="card"><div class="card-head"><h3>${icon('money', 18)} Resumo</h3></div><div class="card-body"><dl class="dl">` +
      `<dt>Pedidos</dt><dd>${esc(num(info.pedidos.length))} (${esc(num(pagos.length))} pago${pagos.length === 1 ? '' : 's'})</dd>` +
      `<dt>Total pago</dt><dd>${esc(brl(pagos.reduce((s, p) => s + Number(p.total), 0)))}</dd>` +
      (pagos.length ? `<dt>Ticket médio</dt><dd>${esc(brl(Math.round(pagos.reduce((s, p) => s + Number(p.total), 0) / pagos.length)))}</dd>` : '') + '</dl></div></section>' +
    `<section class="card"><div class="card-head"><h3>${icon('box', 18)} Pedidos (${info.pedidos.length})</h3></div><div class="card-body"><div class="items">` +
      (info.pedidos.length ? info.pedidos.map((p) => `<div class="item"><div><b>#${esc(p.numero)}</b> ${badgePedido(p.status)}<small>${esc(dataHora(p.criado))}${p.rastreio ? ' · <span class="mono">' + esc(p.rastreio) + '</span>' : ''}</small>` +
        (p.endereco ? `<small>${esc(enderecoTexto(p.endereco).join(' · '))}</small>` : '') + `</div><div class="text-right"><b>${esc(brl(p.total))}</b></div></div>`).join('')
        : '<p class="muted">Nenhum pedido.</p>') + '</div></div></section>' +
    lgpdHtml(ctx);
  d.corpo.querySelector('[data-copiar]')?.addEventListener('click', () => copiar([info.nome, ...enderecoTexto(ultimo), fone(info.telefone)].join('\n'), ctx));
  ligarLgpd(d, c, ctx);
}

/* ------------------------------------------------------------ LGPD (migração 048) */
const PODE_EXPORTAR = ['superadmin', 'store_admin', 'gerente'];

function lgpdHtml(ctx) {
  const exportar = PODE_EXPORTAR.includes(ctx.role), anonimizar = ctx.role === 'superadmin';
  if (!exportar && !anonimizar) return '';
  return `<section class="card"><div class="card-head"><h3>${icon('shield', 18)} Pedidos do titular (LGPD)</h3></div><div class="card-body">` +
    (exportar ? '<p class="muted small">Quando o cliente pedir uma cópia dos dados dele, baixe o arquivo e envie só para o e-mail cadastrado.</p>' +
      `<button type="button" class="btn btn--secondary btn--sm" data-exportar>${icon('download', 15)} Exportar dados do cliente</button>` : '') +
    (anonimizar ? '<p class="muted small mt-2"><b>Anonimizar</b> troca nome, contato e endereço por dados genéricos e apaga os cadastros de ofertas deste cliente. ' +
      'Pedidos e valores continuam para a contabilidade. <b>Não tem volta.</b> Use só quando o cliente pedir a exclusão.</p>' +
      '<div class="row"><input class="input" data-confirma maxlength="12" placeholder="Digite ANONIMIZAR" aria-label="Digite ANONIMIZAR para confirmar" autocomplete="off">' +
      `<button type="button" class="btn btn--danger btn--sm" data-anonimizar disabled>${icon('trash', 15)} Anonimizar</button></div>` : '') +
    '</div></section>';
}

function ligarLgpd(d, c, ctx) {
  d.corpo.querySelector('[data-exportar]')?.addEventListener('click', (e) => carregando(e.currentTarget, async () => {
    try {
      const arq = await call(ctx, 'exportar', { id: c.id });
      const url = URL.createObjectURL(new Blob([JSON.stringify(arq, null, 2)], { type: 'application/json' }));
      const a = Object.assign(document.createElement('a'), { href: url, download: `dados-cliente-${new Date().toISOString().slice(0, 10)}.json` });
      document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
      ctx.aviso('Arquivo gerado. A exportação ficou registrada na Auditoria.');
    } catch (err) { ctx.falha(err); }
  }));
  const conf = d.corpo.querySelector('[data-confirma]'), btn = d.corpo.querySelector('[data-anonimizar]');
  if (!conf) return;
  conf.oninput = () => { btn.disabled = conf.value.trim() !== 'ANONIMIZAR'; };
  btn.onclick = () => carregando(btn, async () => {
    try {
      const r = await call(ctx, 'anonimizar', { id: c.id, confirmacao: conf.value.trim() });
      ctx.aviso(`Cliente anonimizado (${r.pedidos} pedido(s), ${r.cadastros_removidos} cadastro(s) de ofertas removido(s)).`);
      d.fechar(); ctx.recarregar();
    } catch (err) { ctx.falha(err); }
  });
}

/** Contato e entrega do comprador de um pedido (tela Pedidos). Retorna null quando a migração 035 não foi aplicada ou o perfil não tem acesso. */
export const compradorDoPedido = (ctx, numero) => call(ctx, 'comprador', { numero: String(numero) }).catch(() => null);
