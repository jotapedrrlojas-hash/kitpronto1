// Componentes visuais compartilhados do painel (sem dependências; compatível com a CSP: nada de estilo inline).
import { escalaY, rotulosX } from './graficos-calc.mjs';
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const brl = (c) => (Number(c || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
export const num = (n) => Number(n || 0).toLocaleString('pt-BR');
export const dataHora = (v) => (v ? new Date(v).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' }) : '—');
export const dataCurta = (v) => (v ? new Date(v).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '—');
export const relativo = (v) => {
  if (!v) return '';
  const s = Math.round((Date.now() - new Date(v)) / 1000);
  if (s < 60) return 'agora';
  if (s < 3600) return 'há ' + Math.floor(s / 60) + ' min';
  if (s < 86400) return 'há ' + Math.floor(s / 3600) + ' h';
  if (s < 86400 * 30) return 'há ' + Math.floor(s / 86400) + ' d';
  return dataCurta(v);
};

const P = {
  bell: '<path d="M6 16V11a6 6 0 1 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>',
  play: '<path d="M8 5.5v13l10.5-6.5z"/>',
  dashboard: '<path d="M4 13h6V4H4zM14 20h6v-9h-6zM4 20h6v-4H4zM14 4v4h6V4z"/>',
  chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  bag: '<path d="M6 8h12l-1 12H7L6 8Z"/><path d="M9 8V6a3 3 0 0 1 6 0v2"/>',
  history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5M12 7v5l3 2"/>',
  card: '<rect x="2.5" y="5" width="19" height="14" rx="2"/><path d="M2.5 10h19M6 15h4"/>',
  ticket: '<path d="M3 8a2 2 0 0 0 0 4v4h18v-4a2 2 0 0 1 0-4V4H3z" transform="translate(0 2)"/><path d="M14 6v12" stroke-dasharray="2 2"/>',
  box: '<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9z"/><path d="m4 7.5 8 4.5 8-4.5M12 12v9"/>',
  tag: '<path d="M3 12V4h8l10 10-8 8z"/><circle cx="7.5" cy="8.5" r="1.5"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5z"/><path d="m3 13 9 5 9-5"/>',
  swap: '<path d="M7 4 3 8l4 4M3 8h14M17 20l4-4-4-4M21 16H7"/>',
  upload: '<path d="M12 16V4M7 9l5-5 5 5M4 20h16"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-9 9"/>',
  banner: '<rect x="2.5" y="5" width="19" height="11" rx="2"/><path d="M7 20h10M9 9h6M9 12h3"/>',
  home: '<path d="m3 11 9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
  text: '<path d="M4 6V4h16v2M12 4v16M8 20h8"/>',
  percent: '<path d="M19 5 5 19"/><circle cx="7" cy="7" r="2.5"/><circle cx="17" cy="17" r="2.5"/>',
  megaphone: '<path d="M3 10v4l11 5V5zM14 8a4 4 0 0 1 0 8M6 14l1 6h3l-1-5"/>',
  tool: '<path d="M14.5 6.5a4 4 0 0 0 5 5L12 19a2.1 2.1 0 0 1-3-3z" /><path d="m4 4 5 5"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M18 14a5 5 0 0 1 3.5 6"/>',
  truck: '<path d="M2 6h12v10H2zM14 9h4l4 4v3h-8"/><circle cx="6" cy="18" r="2"/><circle cx="18" cy="18" r="2"/>',
  chat: '<path d="M4 5h16v11H9l-5 4z"/>',
  star: '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z"/>',
  shield: '<path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z"/><path d="m9 12 2 2 4-4"/>',
  plug: '<path d="M9 3v5M15 3v5M6 8h12v4a6 6 0 0 1-12 0zM12 18v3"/>',
  db: '<ellipse cx="12" cy="5.5" rx="8" ry="3"/><path d="M4 5.5v13c0 1.7 3.6 3 8 3s8-1.3 8-3v-13M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  collapse: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16M15 10l-2 2 2 2"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
  logout: '<path d="M15 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4M10 16l-4-4 4-4M6 12h11"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  whatsapp: '<path d="M20.5 11.6a8.5 8.5 0 0 1-12.6 7.4L3.5 20.5l1.5-4.3a8.5 8.5 0 1 1 15.5-4.6Z"/><path d="M9 8.2c.3-.6.8-.6 1-.2l.8 1.8c.1.3 0 .6-.2.8l-.5.6c.6 1.3 1.6 2.3 2.9 2.9l.6-.5c.2-.2.5-.3.8-.2l1.8.8c.4.2.4.7-.2 1-1 .8-2.3.8-3.6.2a8.6 8.6 0 0 1-4-4c-.6-1.3-.6-2.6.2-3.6Z"/>',
  copy: '<rect x="8.5" y="8.5" width="12" height="12" rx="2"/><path d="M15.5 8.5V5.5a2 2 0 0 0-2-2h-8a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h3"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  eyeoff: '<path d="M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3 3.9M6.6 6.6C3.8 8.4 2 12 2 12s3.5 7 10 7a9.7 9.7 0 0 0 5.4-1.6"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
  drag: '<circle cx="9" cy="6" r="1.2"/><circle cx="15" cy="6" r="1.2"/><circle cx="9" cy="12" r="1.2"/><circle cx="15" cy="12" r="1.2"/><circle cx="9" cy="18" r="1.2"/><circle cx="15" cy="18" r="1.2"/>',
  up: '<path d="m6 15 6-6 6 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  check: '<path d="m5 12 5 5 9-10"/>',
  alert: '<path d="M12 3 2 20h20z"/><path d="M12 10v4M12 17h.01"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14.6-4.5L4 8M4 4v4h4M4 13a8 8 0 0 0 14.6 4.5L20 16M20 20v-4h-4"/>',
  download: '<path d="M12 4v12M7 11l5 5 5-5M4 20h16"/>',
  sort: '<path d="m8 9 4-4 4 4M8 15l4 4 4-4"/>',
  filter: '<path d="M3 5h18l-7 8v6l-4 2v-8z"/>',
  money: '<rect x="2.5" y="6" width="19" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/><path d="M6 9v.01M18 15v.01"/>',
  cart: '<circle cx="9" cy="20" r="1.5"/><circle cx="18" cy="20" r="1.5"/><path d="M2 3h3l2.5 12h12L22 7H6"/>',
  sparkle: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/>',
  file: '<path d="M6 3h8l5 5v13H6z"/><path d="M14 3v5h5"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5Z"/>',
  monitor: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
};
export const icon = (name, size = 20) =>
  `<svg class="i" aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${P[name] || P.info}</svg>`;

/** Logotipo do painel (mesmo símbolo da loja). */
export const logo = '<svg class="logo-mark" aria-hidden="true" viewBox="0 0 40 40" width="34" height="34"><rect width="40" height="40" rx="10" fill="#086BFF"/><path d="M11 26 19.5 9h10L21 26z" fill="#fff"/><path d="M9 31h19" stroke="#fff" stroke-width="3.4" stroke-linecap="round"/></svg>';

export { gatewayForma } from './forma-pagamento.mjs';
export const badge = (texto, tom = 'neutral') => `<span class="badge badge--${tom}">${esc(texto)}</span>`;

export const situacoesPedido = {
  awaiting_payment: ['Aguardando pagamento', 'warning'], confirmed: ['Pago · a preparar', 'info'], preparing: ['Em preparação', 'info'],
  shipped: ['Enviado', 'blue'], in_transit: ['Em trânsito', 'blue'], delivered: ['Entregue', 'success'], cancelled: ['Cancelado', 'neutral'], refunded: ['Reembolsado', 'danger'],
};
/** Situação do pagamento derivada da situação do pedido (o pedido só passa de "aguardando" quando o pagamento é confirmado). */
export const pagamentoDoPedido = (status) =>
  status === 'awaiting_payment' ? ['Pendente', 'warning'] : status === 'cancelled' ? ['Não pago', 'neutral'] : status === 'refunded' ? ['Reembolsado', 'danger'] : ['Pago', 'success'];
export const badgePedido = (s) => { const [t, tom] = situacoesPedido[s] || [s, 'neutral']; return badge(t, tom); };

export function empty({ icone = 'info', titulo, texto = '', acao = '' }) {
  return `<div class="empty">${icon(icone, 28)}<h3>${esc(titulo)}</h3>${texto ? `<p>${texto}</p>` : ''}${acao}</div>`;
}
/**
 * Esqueleto de carregamento no formato do conteúdo que vai chegar.
 * tipo: 'dashboard' (cartões + gráfico), 'tabela' (busca + linhas), 'cartoes' (grade), 'formulario' (campos),
 * 'detalhe' (painel lateral) ou 'linhas' (só linhas de tabela, para um pedaço da tela). Número = formato antigo.
 */
export function skeleton(tipo = 'tabela', { linhas = 6, corpo = false } = {}) {
  const sk = (c) => `<i class="sk ${c}"></i>`;
  const caixa = (t, c) => `<div class="skeleton-page skeleton-page--${t}" aria-busy="true" aria-label="Carregando">${c}</div>`;
  const cabeca = sk('sk--head') + sk('sk--sub');
  const linha = (i) => `<div class="sk-row">${sk('sk--avatar')}${sk('sk--c' + (1 + (i % 3)))}${sk('sk--c4')}${sk('sk--pill')}</div>`;
  const tabelaSk = (n) => `<div class="sk-card">${sk('sk--toolbar')}${Array.from({ length: n }, (_, i) => linha(i)).join('')}</div>`;
  if (typeof tipo === 'number') return caixa('tabela', cabeca + tabelaSk(tipo));
  if (tipo === 'linhas') return caixa('linhas', Array.from({ length: linhas }, (_, i) => linha(i)).join(''));
  const kpi = `<div class="sk-card sk-kpi">${sk('sk--c2')}${sk('sk--big')}${sk('sk--spark')}</div>`;
  if (tipo === 'kpi') return kpi.replace('sk-card', 'skeleton-page sk-card');
  if (tipo === 'dashboard') {
    // Mesma ordem da tela pronta (período, cartões, lista, gráfico), para nada pular quando os dados chegam.
    return caixa('dashboard', (corpo ? '' : cabeca + sk('sk--chips')) + `<div class="sk-kpis">${kpi.repeat(4)}</div>` +
      `<div class="sk-card">${sk('sk--c1')}${[0, 1, 2].map(linha).join('')}</div><div class="sk-grid"><div class="sk-card">${sk('sk--c2')}${sk('sk--chart')}</div><div class="sk-card">${sk('sk--c3')}${[0, 1, 2, 3].map(linha).join('')}</div></div>`);
  }
  if (tipo === 'cartoes') return caixa('cartoes', cabeca + `<div class="sk-cards">${`<div class="sk-card">${sk('sk--thumb')}${sk('sk--c1')}${sk('sk--c3')}</div>`.repeat(6)}</div>`);
  if (tipo === 'formulario') return caixa('formulario', cabeca + `<div class="sk-card">${`<div class="sk-field">${sk('sk--label')}${sk('sk--input')}</div>`.repeat(4)}${sk('sk--btn')}</div>`);
  if (tipo === 'detalhe') return caixa('detalhe', `<div class="sk-field">${sk('sk--c1')}${sk('sk--c3')}</div>` + [0, 1, 2].map(linha).join('') + `<div class="sk-field">${sk('sk--label')}${sk('sk--input')}</div>`);
  return caixa('tabela', cabeca + tabelaSk(linhas));
}

/* ------------------------------------------------------------ Avisos (toasts) */
export function toast(texto, tipo = 'info') {
  if (!texto) return;
  const box = document.getElementById('toasts');
  const t = document.createElement('div');
  t.className = 'toast toast--' + tipo;
  t.setAttribute('role', tipo === 'error' ? 'alert' : 'status');
  t.innerHTML = icon(tipo === 'error' ? 'alert' : tipo === 'success' ? 'check' : 'info', 18) + '<span></span><button type="button" class="toast-x" aria-label="Fechar aviso">' + icon('close', 16) + '</button>';
  t.querySelector('span').textContent = texto;
  t.querySelector('button').onclick = () => t.remove();
  box.append(t);
  setTimeout(() => t.classList.add('is-out'), tipo === 'error' ? 7000 : 4200);
  setTimeout(() => t.remove(), tipo === 'error' ? 7400 : 4600);
}

/* ------------------------------------------------------------ Confirmação */
export function confirmar({ titulo, texto = '', ok = 'Confirmar', perigo = false }) {
  return new Promise((resolve) => {
    const d = document.createElement('dialog');
    d.className = 'modal modal--sm';
    d.innerHTML = `<form method="dialog" class="modal-body"><div class="confirm-icon${perigo ? ' is-danger' : ''}">${icon(perigo ? 'alert' : 'info', 22)}</div><h2>${esc(titulo)}</h2>${texto ? `<p>${esc(texto)}</p>` : ''}` +
      `<div class="modal-actions"><button value="cancel" class="btn btn--secondary">Cancelar</button><button value="ok" class="btn ${perigo ? 'btn--danger' : 'btn--primary'}">${esc(ok)}</button></div></form>`;
    document.body.append(d);
    // Não depende só do evento "close" (alguns navegadores embutidos não o disparam): encerra de forma explícita e idempotente.
    let feito = false;
    const fim = (ok) => { if (feito) return; feito = true; if (d.open) d.close(); d.remove(); resolve(ok); };
    d.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); fim(e.submitter?.value === 'ok'); });
    d.addEventListener('cancel', (e) => { e.preventDefault(); fim(false); });
    d.addEventListener('close', () => fim(d.returnValue === 'ok'));
    d.showModal();
    d.querySelector('button[value=ok]').focus();
  });
}

/* ------------------------------------------------------------ Painel lateral (drawer) e modal */
let fecharAtual = null;
export function painelLateral({ titulo, subtitulo = '', corpo = '', largura = 'md', modal = false, aoFechar = null }) {
  const d = document.createElement('dialog');
  d.className = modal ? 'modal modal--' + largura : 'drawer drawer--' + largura;
  d.innerHTML = `<div class="drawer-head"><div><h2>${esc(titulo)}</h2>${subtitulo ? `<p>${subtitulo}</p>` : ''}</div><button type="button" class="btn btn--icon btn--ghost" data-fechar aria-label="Fechar">${icon('close')}</button></div><div class="drawer-body">${corpo}</div>`;
  document.body.append(d);
  let protegido = null, encerrado = false;
  // Encerramento explícito e idempotente: não depende só do evento "close".
  const encerrar = () => { if (encerrado) return; encerrado = true; if (d.open) d.close(); d.remove(); if (fecharAtual === fechar) fecharAtual = null; aoFechar?.(); };
  const fechar = async () => {
    if (protegido && protegido() && !(await confirmar({ titulo: 'Descartar alterações?', texto: 'Há alterações não salvas neste formulário.', ok: 'Descartar', perigo: true }))) return;
    encerrar();
  };
  d.addEventListener('close', encerrar);
  d.addEventListener('cancel', (e) => { e.preventDefault(); fechar(); });
  d.addEventListener('click', (e) => { if (e.target === d || e.target.closest('[data-fechar]')) fechar(); });
  d.showModal();
  fecharAtual = fechar;
  return { el: d, corpo: d.querySelector('.drawer-body'), fechar: encerrar, proteger: (fn) => { protegido = fn; } };
}

/* ------------------------------------------------------------ Tabela com ordenação e busca local */
/**
 * colunas: [{ chave, titulo, html?: (row) => string, valor?: (row) => any (para ordenar), classe?, sort?: false }]
 * Retorna HTML; ligue a ordenação com ligarTabela(container, dados, colunas, aoClicarLinha).
 */
export function tabela(colunas, linhas, { vazio = 'Nenhum registro encontrado.', clicavel = false, ordem = null } = {}) {
  if (!linhas.length) return empty({ icone: 'list', titulo: vazio });
  const head = colunas.map((c) => {
    const ativo = ordem && ordem.chave === c.chave;
    return `<th scope="col" class="${c.classe || ''}"${ativo ? ` aria-sort="${ordem.dir > 0 ? 'ascending' : 'descending'}"` : ''}>` +
      (c.sort === false ? esc(c.titulo) : `<button type="button" class="th-sort${ativo ? ' is-on' : ''}" data-sort="${esc(c.chave)}">${esc(c.titulo)}${icon(ativo ? (ordem.dir > 0 ? 'up' : 'down') : 'sort', 14)}</button>`) + '</th>';
  }).join('');
  const body = linhas.map((r, i) => `<tr data-row="${i}"${clicavel ? ' class="is-clickable" tabindex="0"' : ''}>` +
    colunas.map((c) => `<td class="${c.classe || ''}" data-label="${esc(c.titulo)}">${c.html ? c.html(r) : esc(r[c.chave] ?? '—')}</td>`).join('') + '</tr>').join('');
  return `<div class="table-wrap"><table class="table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

/** Desenha uma tabela num container com ordenação por coluna, busca local e clique na linha. */
export function tabelaViva(container, colunas, dados, { vazio, aoClicar = null, busca = null } = {}) {
  let ordem = null, termo = '';
  const desenhar = () => {
    let linhas = dados;
    if (termo) linhas = linhas.filter((r) => colunas.some((c) => String(c.valor ? c.valor(r) : r[c.chave] ?? '').toLocaleLowerCase('pt-BR').includes(termo)));
    if (ordem) {
      const col = colunas.find((c) => c.chave === ordem.chave);
      const v = (r) => (col.valor ? col.valor(r) : r[col.chave]);
      linhas = [...linhas].sort((a, b) => {
        const x = v(a), y = v(b);
        if (x == null) return 1; if (y == null) return -1;
        return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'pt-BR', { numeric: true })) * ordem.dir;
      });
    }
    container.innerHTML = tabela(colunas, linhas, { vazio: termo ? 'Nada encontrado para "' + termo + '" nesta página.' : vazio, clicavel: Boolean(aoClicar), ordem });
    for (const b of container.querySelectorAll('[data-sort]')) b.onclick = () => {
      ordem = ordem?.chave === b.dataset.sort ? { chave: b.dataset.sort, dir: -ordem.dir } : { chave: b.dataset.sort, dir: 1 };
      desenhar();
    };
    if (aoClicar) for (const tr of container.querySelectorAll('tr[data-row]')) {
      const abrir = (e) => { if (e.target.closest('button,a,input,select,form,label')) return; aoClicar(linhas[Number(tr.dataset.row)]); };
      tr.onclick = abrir;
      tr.onkeydown = (e) => { if (e.key === 'Enter') abrir(e); };
    }
  };
  if (busca) busca.oninput = () => { termo = busca.value.trim().toLocaleLowerCase('pt-BR'); desenhar(); };
  desenhar();
  return { atualizar: (novos) => { dados = novos; desenhar(); } };
}

/** Paginação simples (as consultas do banco devolvem 25 por página). */
export function paginacao(pagina, quantidade, total = null, porPagina = 25) {
  const paginas = total != null ? Math.max(1, Math.ceil(total / porPagina)) : null;
  const temProxima = total != null ? pagina + 1 < paginas : quantidade === porPagina;
  if (pagina === 0 && !temProxima) return '';
  return `<nav class="pager" aria-label="Paginação"><span>${total != null ? `Página ${pagina + 1} de ${paginas} · ${num(total)} registro(s)` : `Página ${pagina + 1}`}</span>` +
    `<div><button type="button" class="btn btn--secondary btn--sm" data-page="-1"${pagina === 0 ? ' disabled' : ''}>Anterior</button>` +
    `<button type="button" class="btn btn--secondary btn--sm" data-page="1"${temProxima ? '' : ' disabled'}>Próxima</button></div></nav>`;
}

/** Botão em estado de carregamento enquanto a promessa roda. */
export async function carregando(botao, fn) {
  if (!botao) return fn();
  const antes = botao.disabled;
  botao.disabled = true; botao.classList.add('is-loading');
  try { return await fn(); } finally { botao.disabled = antes; botao.classList.remove('is-loading'); }
}

/** Cabeçalho de página: título, descrição e ações. */
export const cabecalho = (titulo, descricao = '', acoes = '') =>
  `<header class="page-head"><div><h1>${esc(titulo)}</h1>${descricao ? `<p>${descricao}</p>` : ''}</div>${acoes ? `<div class="page-actions">${acoes}</div>` : ''}</header>`;

/** Campo de formulário padrão. */
export const campo = (rotulo, controle, ajuda = '') => `<label class="field"><span class="field-label">${rotulo}</span>${controle}${ajuda ? `<small class="field-help">${ajuda}</small>` : ''}</label>`;

/** Gráfico de barras em SVG (sem bibliotecas). pontos: [{ rotulo, valor, dica }] */
export function graficoBarras(pontos, { formato = (v) => v } = {}) {
  if (!pontos.length || pontos.every((p) => !p.valor)) return empty({ icone: 'chart', titulo: 'Sem receita no período', texto: 'Quando houver pagamentos confirmados, o gráfico aparece aqui.' });
  const W = 720, H = 240, pad = { t: 16, r: 8, b: 30, l: 8 };
  const max = Math.max(...pontos.map((p) => p.valor), 1);
  const bw = (W - pad.l - pad.r) / pontos.length;
  const barras = pontos.map((p, i) => {
    const h = Math.max(p.valor > 0 ? 3 : 0, ((H - pad.t - pad.b) * p.valor) / max);
    const x = pad.l + i * bw + bw * 0.18, w = Math.max(bw * 0.64, 2), y = H - pad.b - h;
    const mostrarRotulo = pontos.length <= 14 || i % Math.ceil(pontos.length / 12) === 0;
    return `<g class="bar"><rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="4"><title>${esc(p.dica || p.rotulo + ': ' + formato(p.valor))}</title></rect>` +
      (mostrarRotulo ? `<text x="${(x + w / 2).toFixed(1)}" y="${H - 10}" text-anchor="middle">${esc(p.rotulo)}</text>` : '') + '</g>';
  }).join('');
  const linhas = [0.25, 0.5, 0.75, 1].map((f) => { const y = (H - pad.b - (H - pad.t - pad.b) * f).toFixed(1); return `<line x1="0" x2="${W}" y1="${y}" y2="${y}"/>`; }).join('');
  return `<figure class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Gráfico de barras: máximo ${esc(formato(max))}"><g class="grid">${linhas}</g>${barras}</svg><figcaption>Máximo do período: <b>${esc(formato(max))}</b></figcaption></figure>`;
}


/* ------------------------------------------------------------ Gráfico de linha (Dashboard)
   O HTML sai com um marcador; ligarGraficos(raiz) desenha o SVG na largura real (texto nítido no celular),
   redesenha ao mudar o tamanho e liga a dica (mouse, toque e setas do teclado). Posição da dica por CSSOM,
   permitido pela CSP (style-src 'self' só bloqueia atributos style no HTML). */
const graficosPendentes = new Map();
let seqGrafico = 0;
/**
 * pontos: [{ rotulo (eixo X), data (texto da dica), valor, anterior?, dataAnterior? }]
 * opções: formato (valor da dica), formatoEixo (rótulo do eixo Y), titulo (para leitores de tela).
 */
export function graficoLinha(pontos, { formato = (v) => v, formatoEixo = formato, titulo = 'Gráfico' } = {}) {
  if (!pontos.length || pontos.every((p) => !p.valor)) return empty({ icone: 'chart', titulo: 'Sem receita no período', texto: 'Quando houver pagamentos confirmados, o gráfico aparece aqui.' });
  const id = 'gl' + (++seqGrafico);
  const temAnterior = pontos.some((p) => p.anterior != null);
  graficosPendentes.set(id, { pontos, formato, formatoEixo, temAnterior });
  const total = pontos.reduce((s, p) => s + p.valor, 0), totalAnt = pontos.reduce((s, p) => s + (p.anterior || 0), 0);
  const resumo = `${titulo}: ${formato(total)} no período` + (temAnterior ? `, contra ${formato(totalAnt)} no período anterior` : '') + '. Use as setas para ver cada ponto.';
  return `<figure class="chart-linha" data-grafico="${id}" tabindex="0" aria-label="${esc(resumo)}">` +
    `<div class="chart-legenda" aria-hidden="true"><span class="leg leg--atual">Este período</span>${temAnterior ? '<span class="leg leg--anterior">Período anterior</span>' : ''}</div>` +
    `<div class="chart-area" data-area></div><div class="chart-dica" data-dica hidden></div></figure>`;
}

export function ligarGraficos(raiz) {
  for (const fig of raiz.querySelectorAll('[data-grafico]')) {
    const d = graficosPendentes.get(fig.dataset.grafico);
    if (!d) continue;
    graficosPendentes.delete(fig.dataset.grafico);
    montarGraficoLinha(fig, d);
  }
}

function montarGraficoLinha(fig, { pontos, formato, formatoEixo, temAnterior }) {
  const area = fig.querySelector('[data-area]'), dica = fig.querySelector('[data-dica]');
  const n = pontos.length, gid = fig.dataset.grafico + '-g';
  let geo = null, atual = null, largura = 0;
  const caminho = (pts) => pts.map(([x, y], i) => (i ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1)).join('');
  const desenhar = () => {
    const W = Math.max(Math.round(area.clientWidth), 240);
    if (W === largura) return;
    largura = W;
    const H = W < 520 ? 210 : 260;
    const maximo = Math.max(...pontos.map((p) => Math.max(p.valor, p.anterior || 0)));
    const { topo, marcas } = escalaY(maximo);
    const rotY = marcas.map((m) => formatoEixo(m));
    const pad = { t: 10, r: 14, b: 28, l: Math.ceil(Math.max(...rotY.map((r) => String(r).length)) * 6.4) + 12 };
    const pw = W - pad.l - pad.r, ph = H - pad.t - pad.b;
    const x = (i) => pad.l + (n === 1 ? pw / 2 : (i * pw) / (n - 1));
    const y = (v) => pad.t + ph * (1 - v / topo);
    geo = { x, y, W, H, pad };
    const grade = marcas.map((m, i) => `<line class="gl-grade" x1="${pad.l}" x2="${W - pad.r}" y1="${y(m).toFixed(1)}" y2="${y(m).toFixed(1)}"/>` +
      `<text class="gl-eixo" x="${pad.l - 8}" y="${(y(m) + 4).toFixed(1)}" text-anchor="end">${esc(rotY[i])}</text>`).join('');
    const ix = rotulosX(n, pw, Math.max(...pontos.map((p) => String(p.rotulo).length)) * 6.6 + 18);
    const eixoX = ix.map((i) => `<text class="gl-eixo" x="${x(i).toFixed(1)}" y="${H - 8}" text-anchor="${n > 1 && i === 0 ? 'start' : n > 1 && i === n - 1 ? 'end' : 'middle'}">${esc(pontos[i].rotulo)}</text>`).join('');
    const pts = pontos.map((p, i) => [x(i), y(p.valor)]);
    const ant = temAnterior ? pontos.map((p, i) => [x(i), y(p.anterior || 0)]) : [];
    const base = y(0).toFixed(1);
    const areaD = n > 1 ? caminho(pts) + `L${pts[n - 1][0].toFixed(1)} ${base}L${pts[0][0].toFixed(1)} ${base}Z` : '';
    const ultimo = pts[n - 1];
    area.innerHTML = `<svg class="gl" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" aria-hidden="true" focusable="false">` +
      `<defs><linearGradient id="${gid}" x1="0" x2="0" y1="0" y2="1"><stop class="gl-stop1" offset="0"/><stop class="gl-stop2" offset="1"/></linearGradient></defs>` +
      grade + eixoX +
      (ant.length > 1 ? `<path class="gl-anterior" d="${caminho(ant)}"/>` : '') +
      (areaD ? `<path class="gl-area" fill="url(#${gid})" d="${areaD}"/>` : '') +
      (n > 1 ? `<path class="gl-linha" d="${caminho(pts)}"/>` : '') +
      `<circle class="gl-fim" cx="${ultimo[0].toFixed(1)}" cy="${ultimo[1].toFixed(1)}" r="4"/>` +
      `<g class="gl-foco" data-foco hidden><line class="gl-guia" y1="${pad.t}" y2="${H - pad.b}"/>${temAnterior ? '<circle class="gl-ponto-ant" r="4"/>' : ''}<circle class="gl-ponto" r="5"/></g></svg>`;
    if (atual != null) mostrar(atual);
  };
  const pct = (a, b) => (b ? Math.round(((a - b) / Math.abs(b)) * 100) : null);
  const mostrar = (i) => {
    if (!geo) return;
    atual = Math.max(0, Math.min(n - 1, i));
    const p = pontos[atual], cx = geo.x(atual);
    const foco = area.querySelector('[data-foco]');
    foco.removeAttribute('hidden');
    const guia = foco.querySelector('.gl-guia'); guia.setAttribute('x1', cx); guia.setAttribute('x2', cx);
    const ponto = foco.querySelector('.gl-ponto'); ponto.setAttribute('cx', cx); ponto.setAttribute('cy', geo.y(p.valor));
    const pa = foco.querySelector('.gl-ponto-ant'); if (pa) { pa.setAttribute('cx', cx); pa.setAttribute('cy', geo.y(p.anterior || 0)); }
    const d = temAnterior ? pct(p.valor, p.anterior || 0) : null;
    dica.innerHTML = `<b>${esc(p.data || p.rotulo)}</b><span class="dica-linha"><i class="leg leg--atual"></i>${esc(formato(p.valor))}</span>` +
      (temAnterior ? `<span class="dica-linha dica-linha--ant"><i class="leg leg--anterior"></i>${esc(formato(p.anterior || 0))}${p.dataAnterior ? ` <small>(${esc(p.dataAnterior)})</small>` : ''}</span>` +
        (d == null ? '<small class="dica-sem">Sem venda no período anterior para comparar</small>' : `<span class="variacao variacao--${d >= 0 ? 'bom' : 'ruim'}">${d >= 0 ? '▲' : '▼'} ${Math.abs(d)}%</span>`) : '');
    dica.hidden = false;
    const larg = dica.offsetWidth, alt = dica.offsetHeight;
    let esq = cx + 14;
    if (esq + larg > geo.W - 4) esq = cx - larg - 14;
    dica.style.setProperty('left', Math.max(4, esq) + 'px');
    dica.style.setProperty('top', Math.max(0, Math.min(geo.H - alt, geo.y(p.valor) - alt / 2)) + 'px');
  };
  const esconder = () => { atual = null; dica.hidden = true; area.querySelector('[data-foco]')?.setAttribute('hidden', ''); };
  const indice = (e) => {
    const r = area.getBoundingClientRect(), px = e.clientX - r.left;
    const { pad, W } = geo;
    return n === 1 ? 0 : Math.round(((px - pad.l) / (W - pad.l - pad.r)) * (n - 1));
  };
  area.addEventListener('pointermove', (e) => { if (geo) mostrar(indice(e)); });
  area.addEventListener('pointerdown', (e) => { if (geo) mostrar(indice(e)); });
  area.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') esconder(); });
  fig.addEventListener('keydown', (e) => {
    const mapa = { ArrowLeft: -1, ArrowRight: 1 };
    if (e.key in mapa) { e.preventDefault(); mostrar((atual ?? n - 1) + (atual == null ? 0 : mapa[e.key])); }
    else if (e.key === 'Home') { e.preventDefault(); mostrar(0); }
    else if (e.key === 'End') { e.preventDefault(); mostrar(n - 1); }
    else if (e.key === 'Escape') esconder();
  });
  fig.addEventListener('focusout', (e) => { if (!fig.contains(e.relatedTarget)) esconder(); });
  // Toque fora do gráfico fecha a dica no celular.
  const fora = (e) => { if (!fig.isConnected) { document.removeEventListener('pointerdown', fora); return; } if (!fig.contains(e.target)) esconder(); };
  document.addEventListener('pointerdown', fora, { passive: true });
  desenhar();
  if ('ResizeObserver' in window) { const ro = new ResizeObserver(() => { if (!fig.isConnected) { ro.disconnect(); return; } desenhar(); }); ro.observe(area); }
}

/** Mini-gráfico de tendência (sem eixos). A cor vem do cartão (currentColor). */
export function sparkline(valores, { rotulo = '' } = {}) {
  const v = (valores ?? []).map(Number).filter(Number.isFinite);
  if (v.length < 2) return '';
  const W = 100, H = 30, min = Math.min(...v), max = Math.max(...v), faixa = max - min;
  // Sem variação: linha reta embaixo (zero) ou no meio (valor constante).
  const pts = v.map((y, i) => [(i * W) / (v.length - 1), faixa ? 3 + (H - 6) * (1 - (y - min) / faixa) : max === 0 ? H - 2 : H / 2]);
  const linha = pts.map(([x, y], i) => (i ? 'L' : 'M') + x.toFixed(2) + ' ' + y.toFixed(2)).join('');
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${esc(rotulo)}"><path class="spark-area" d="${linha}L${W} ${H}L0 ${H}Z"/><path class="spark-linha" d="${linha}" vector-effect="non-scaling-stroke"/></svg>`;
}

/** Barra de valor com a linha da meta (ex.: ROAS). */
export function medidorMeta(valor, meta) {
  const topo = Math.max(meta * 1.5, Number(valor) || 0, 0.01);
  const v = Math.min(100, ((Number(valor) || 0) / topo) * 100), m = (meta / topo) * 100;
  return `<svg class="meta-medidor" viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true"><rect class="meta-trilho" x="0" y="3" width="100" height="4"/>` +
    `<rect class="meta-valor" x="0" y="3" width="${v.toFixed(2)}" height="4"/><line class="meta-linha" x1="${m.toFixed(2)}" x2="${m.toFixed(2)}" y1="0" y2="10" vector-effect="non-scaling-stroke"/></svg>`;
}

/** Barra horizontal de proporção. itens: [{ fracao (0–1), tom: success|warning|danger|info|neutral }]. */
export function barraProporcao(itens) {
  let x = 0;
  const partes = itens.map((p) => { const w = p.fracao * 100, r = `<rect class="prop prop--${esc(p.tom || 'neutral')}" x="${x.toFixed(3)}" y="0" width="${w.toFixed(3)}" height="10"/>`; x += w; return r; }).join('');
  return `<svg class="prop-barra" viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true">${partes}</svg>`;
}

/** Selo de variação contra o período anterior. inverso: subir é ruim (custos). */
export function seloVariacao(pct, { inverso = false } = {}) {
  if (pct == null) return '';
  if (pct === 0) return '<span class="variacao variacao--neutra" title="Igual ao período anterior">= 0%</span>';
  const bom = inverso ? pct < 0 : pct > 0;
  return `<span class="variacao variacao--${bom ? 'bom' : 'ruim'}" title="Em relação ao período anterior">${pct > 0 ? '▲' : '▼'} ${Math.abs(pct)}%</span>`;
}
