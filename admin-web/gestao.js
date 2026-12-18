// Telas de consulta e gestão (migrações 008–011): estoque, movimentações, clientes, entregas, histórico,
// pagamentos, imagens, usuários, auditoria, atendimento e campanhas. Tabelas com busca e ordenação locais.
import { migracoesBanco } from './migracoes.js';
import { esc, icon, brl, num, badge, badgePedido, gatewayForma, situacoesPedido, cabecalho, tabelaViva, paginacao, painelLateral, carregando, campo, dataHora } from './ui.js';

export const perfis = { superadmin: 'Superadministrador', store_admin: 'Administrador da loja', gerente: 'Gerente', estoque: 'Estoque', atendimento: 'Atendimento', marketing: 'Marketing', financeiro: 'Financeiro' };
const MOTIVOS = { receipt: ['Entrada', 'success'], adjustment: ['Ajuste', 'info'], sale: ['Venda', 'blue'], reservation: ['Reserva', 'warning'], release: ['Liberação', 'neutral'], return: ['Devolução', 'warning'] };
const PAGTO = { paid: ['Pago', 'success'], pending: ['Pendente', 'warning'], expired: ['Expirado', 'neutral'], failed: ['Falhou', 'danger'], refunded: ['Reembolsado', 'danger'], cancelled: ['Cancelado', 'neutral'] };
const CHAMADO = { Aberto: 'warning', 'Em atendimento': 'info', 'Concluído': 'success' };
const data = (k) => ({ chave: k, titulo: { data: 'Data', criado: 'Criado em', cadastro: 'Cadastro', pago: 'Pago em', envio: 'Enviado em' }[k], classe: 'nowrap', valor: (r) => (r[k] ? Date.parse(r[k]) : 0), html: (r) => esc(dataHora(r[k])) });
const numero = (k, t) => ({ chave: k, titulo: t, classe: 'num', valor: (r) => Number(r[k] ?? 0), html: (r) => esc(num(r[k])) });

const CONFIG = {
  estoque: { titulo: 'Saldos de estoque', desc: 'Saldo físico, reservado (pedidos aguardando pagamento) e disponível por SKU, do menor disponível para o maior.', cols: [
    { chave: 'sku', titulo: 'SKU', classe: 'cell-first', html: (r) => `<span class="mono">${esc(r.sku)}</span>` }, { chave: 'produto', titulo: 'Produto', html: (r) => `<b>${esc(r.produto)}</b>` },
    { chave: 'tamanho', titulo: 'Num.', valor: (r) => Number(r.tamanho) || 0, html: (r) => 'BR ' + esc(r.tamanho) }, numero('saldo', 'Saldo'), numero('reservado', 'Reservado'),
    { chave: 'disponivel', titulo: 'Disponível', classe: 'num', valor: (r) => Number(r.disponivel), html: (r) => (Number(r.disponivel) <= 0 ? badge('Esgotado', 'danger') : Number(r.disponivel) <= Math.max(Number(r.alerta), 2) ? badge(num(r.disponivel) + ' · baixo', 'warning') : `<b>${esc(num(r.disponivel))}</b>`) }] },
  movimentos: { titulo: 'Movimentações de estoque', desc: 'Entradas, ajustes e vendas registradas, das mais recentes para as mais antigas.', cols: [
    { chave: 'sku', titulo: 'SKU', classe: 'cell-first', html: (r) => `<span class="mono">${esc(r.sku)}</span>` },
    { chave: 'motivo', titulo: 'Motivo', html: (r) => badge(...(MOTIVOS[r.motivo] || [r.motivo, 'neutral'])) },
    { chave: 'quantidade', titulo: 'Quantidade', classe: 'num', valor: (r) => Number(r.quantidade), html: (r) => `<b class="${r.quantidade > 0 ? 'text-success' : 'text-danger'}">${r.quantidade > 0 ? '+' : ''}${esc(num(r.quantidade))}</b>` }, data('data')] },
  clientes: { titulo: 'Clientes', desc: 'Clientes cadastrados no checkout, com número de pedidos.', cols: [
    { chave: 'nome', titulo: 'Cliente', classe: 'cell-first', html: (r) => `<div class="cell-main"><span class="avatar">${esc((r.nome || '?').trim().split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase())}</span><span><b>${esc(r.nome || 'Sem nome')}</b><small>${esc(r.email || '')}</small></span></div>` },
    { chave: 'telefone', titulo: 'Telefone', html: (r) => esc(r.telefone || '—') }, numero('pedidos', 'Pedidos'), data('cadastro')] },
  entregas: { titulo: 'Entregas', desc: 'Envios registrados nos pedidos (transportadora e código de rastreio).', cols: [
    { chave: 'pedido', titulo: 'Pedido', classe: 'cell-first', valor: (r) => Number(r.pedido), html: (r) => `<b>#${esc(r.pedido)}</b>` }, { chave: 'transportadora', titulo: 'Transportadora' },
    { chave: 'servico', titulo: 'Serviço', html: (r) => esc(r.servico || '—') }, { chave: 'rastreio', titulo: 'Rastreio', html: (r) => (r.rastreio ? `<span class="mono">${esc(r.rastreio)}</span>` : '—') }, data('envio'), { chave: 'status', titulo: 'Situação', html: (r) => badgePedido(r.status) }] },
  historico: { titulo: 'Histórico dos pedidos', desc: 'Cada mudança de situação dos pedidos, da mais recente para a mais antiga.', cols: [
    { chave: 'pedido', titulo: 'Pedido', classe: 'cell-first', valor: (r) => Number(r.pedido), html: (r) => `<b>#${esc(r.pedido)}</b>` }, { chave: 'status', titulo: 'Nova situação', valor: (r) => (situacoesPedido[r.status] || [r.status])[0], html: (r) => badgePedido(r.status) }, data('data')] },
  financeiro: { titulo: 'Pagamentos', desc: 'Cobranças registradas pelos gateways, com a forma de pagamento (Pix ou cartão).', cols: [
    { chave: 'pedido', titulo: 'Pedido', classe: 'cell-first', valor: (r) => Number(r.pedido), html: (r) => `<b>#${esc(r.pedido)}</b>` },
    { chave: 'provedor', titulo: 'Gateway / forma', valor: (r) => gatewayForma(r.provedor, r.metodo), html: (r) => esc(gatewayForma(r.provedor, r.metodo)) },
    { chave: 'status', titulo: 'Situação', html: (r) => badge(...(PAGTO[r.status] || [r.status, 'neutral'])) },
    { chave: 'valor_centavos', titulo: 'Valor', classe: 'num', valor: (r) => Number(r.valor_centavos), html: (r) => `<b>${esc(brl(r.valor_centavos))}</b>` }, data('criado'), data('pago')] },
  arquivos: { titulo: 'Imagens do catálogo', desc: 'Fotos dos produtos no armazenamento da loja (importadas do catálogo).', cols: [
    { chave: 'produto', titulo: 'Produto', classe: 'cell-first', html: (r, ctx) => `<div class="cell-main"><span class="thumb"><img src="${esc(ctx.imagem(r.arquivo, 240))}" alt="" loading="lazy"></span><span><b>${esc(r.produto)}</b><small class="mono">${esc(r.arquivo)}</small></span></div>` },
    { chave: 'descricao', titulo: 'Texto alternativo', html: (r) => esc(r.descricao || '—') }, { chave: 'posicao', titulo: 'Posição', classe: 'num', html: (r) => (Number(r.posicao) === 0 ? badge('Capa', 'navy') : esc(Number(r.posicao) + 1)) }] },
  usuarios: { titulo: 'Usuários e acessos', desc: 'Contas com acesso ao painel e seus perfis.', cols: [
    { chave: 'usuario', titulo: 'Conta (ID)', classe: 'cell-first', html: (r) => `<span class="mono">${esc(r.usuario)}</span>` }, { chave: 'perfil', titulo: 'Perfil', html: (r) => badge(perfis[r.perfil] || r.perfil, r.perfil === 'superadmin' ? 'navy' : 'blue') },
    { chave: 'ativo', titulo: 'Situação', html: (r) => badge(r.ativo ? 'Ativo' : 'Desativado', r.ativo ? 'success' : 'neutral') }, data('cadastro')] },
  auditoria: { titulo: 'Auditoria', desc: 'Registro de todas as ações feitas no painel (quem, o quê e quando).', cols: [
    { chave: 'acao', titulo: 'Ação', classe: 'cell-first', html: (r) => `<span class="mono">${esc(r.acao)}</span>` }, { chave: 'registro', titulo: 'Registro', html: (r) => `<span class="mono">${esc(r.registro || '—')}</span>` },
    { chave: 'responsavel', titulo: 'Responsável', html: (r) => `<small class="mono">${esc(String(r.responsavel || '—').slice(0, 8))}…</small>` }, data('data')] },
  chamados: { titulo: 'Atendimento', desc: 'Chamados de pós-venda, com pedido vinculado quando houver.', cols: [
    { chave: 'id', titulo: '#', classe: 'cell-first', valor: (r) => Number(r.id), html: (r) => `<b>#${esc(r.id)}</b>` }, { chave: 'assunto', titulo: 'Assunto', html: (r) => `<b>${esc(r.assunto)}</b>` },
    { chave: 'pedido', titulo: 'Pedido', html: (r) => (r.pedido ? '#' + esc(r.pedido) : '—') }, data('criado'),
    { chave: 'estado', titulo: 'Situação', html: (r, ctx) => (ctx.pode('alterar_chamado') ? `<select class="select" data-chamado="${esc(r.id)}" aria-label="Situação do chamado ${esc(r.id)}">${['Aberto', 'Em atendimento', 'Concluído'].map((v) => `<option${r.estado === v ? ' selected' : ''}>${v}</option>`).join('')}</select>` : badge(r.estado, CHAMADO[r.estado] || 'neutral')) }] },
  campanhas: { titulo: 'Campanhas (UTM)', desc: 'Campanhas de tráfego cadastradas, com o link pronto para divulgar.', cols: [
    { chave: 'nome', titulo: 'Campanha', classe: 'cell-first', html: (r) => `<b>${esc(r.nome)}</b>` }, { chave: 'origem', titulo: 'Origem' }, { chave: 'meio', titulo: 'Mídia' }, data('criado'),
    { chave: 'link', titulo: 'Link', sort: false, html: (r, ctx) => `<a class="btn btn--ghost btn--sm" href="${esc(ctx.loja + '/?' + new URLSearchParams({ utm_source: r.origem, utm_medium: r.meio, utm_campaign: r.nome }))}" target="_blank" rel="noopener">${icon('external', 14)} Abrir</a>` }] },
};
const paginas = {};

export const listaGestao = (view) => async (box, ctx) => {
  const cfg = CONFIG[view];
  paginas[view] ??= 0;
  const dados = await ctx.rpc(view, { pagina: paginas[view] });
  if (!ctx.ativo()) return;
  const acoes = view === 'chamados' && ctx.pode('abrir_chamado') ? `<button type="button" class="btn btn--primary" data-novo>${icon('plus', 16)} Abrir chamado</button>`
    : view === 'campanhas' && ctx.pode('criar_campanha') ? `<button type="button" class="btn btn--primary" data-novo>${icon('plus', 16)} Cadastrar campanha</button>`
    : view === 'usuarios' ? `<button type="button" class="btn btn--primary" data-novo>${icon('shield', 16)} Gerenciar acesso</button>` : '';
  box.innerHTML = cabecalho(cfg.titulo, cfg.desc, acoes) +
    `<section class="card"><div class="toolbar"><label class="search">${icon('search', 18)}<input type="search" data-busca placeholder="Buscar nesta página" aria-label="Buscar nesta página"></label><span class="muted"><small>${num(dados.length)} registro(s) nesta página</small></span></div><div data-tabela></div>${paginacao(paginas[view], dados.length)}</section>`;
  const cols = cfg.cols.map((c) => ({ ...c, html: c.html ? (r) => c.html(r, ctx) : undefined }));
  tabelaViva(box.querySelector('[data-tabela]'), cols, dados, { vazio: 'Nenhum registro encontrado.', busca: box.querySelector('[data-busca]') });
  box.querySelector('[data-tabela] table')?.classList.add('table--cards');
  for (const b of box.querySelectorAll('[data-page]')) b.onclick = () => { paginas[view] = Math.max(0, paginas[view] + Number(b.dataset.page)); ctx.recarregar(); };
  box.querySelector('[data-tabela]').addEventListener('change', (e) => {
    const s = e.target.closest('[data-chamado]'); if (!s) return;
    const t = dados.find((x) => String(x.id) === s.dataset.chamado);
    s.disabled = true;
    ctx.rpc('alterar_chamado', { id: t.id, anterior: t.estado, estado: s.value }).then(() => { ctx.aviso('Chamado #' + t.id + ' atualizado.'); ctx.recarregar(); }).catch((err) => { ctx.falha(err); ctx.recarregar(); });
  });
  const novo = box.querySelector('[data-novo]');
  if (!novo) return;
  novo.onclick = () => {
    if (view === 'usuarios') return gerenciarAcesso(ctx);
    const chamado = view === 'chamados';
    const d = painelLateral({ titulo: chamado ? 'Abrir chamado' : 'Cadastrar campanha', modal: true });
    d.corpo.innerHTML = '<form class="form">' + (chamado ? campo('Assunto', '<input name="assunto" required maxlength="180">') + campo('Número do pedido (opcional)', '<input name="pedido" type="number" min="1">')
      : campo('Nome da campanha', '<input name="nome" required maxlength="120">') + '<div class="form-grid">' + campo('Origem do tráfego', '<input name="origem" required maxlength="100" placeholder="instagram">') + campo('Mídia', '<input name="meio" required maxlength="100" placeholder="social">') + '</div>') +
      '<div class="modal-actions"><button type="button" class="btn btn--secondary" data-fechar>Cancelar</button><button class="btn btn--primary">Salvar</button></div></form>';
    const f = d.corpo.querySelector('form');
    f.onsubmit = (e) => { e.preventDefault(); carregando(f.querySelector('.btn--primary'), async () => {
      try { await ctx.rpc(chamado ? 'abrir_chamado' : 'criar_campanha', Object.fromEntries(new FormData(f))); d.fechar(); ctx.aviso(chamado ? 'Chamado aberto.' : 'Campanha cadastrada.'); ctx.recarregar(); } catch (err) { ctx.falha(err); }
    }); };
  };
};

function gerenciarAcesso(ctx) {
  const d = painelLateral({ titulo: 'Gerenciar acesso', subtitulo: 'A conta precisa estar confirmada no Supabase Auth. Contas de superadministrador são protegidas.', modal: true });
  d.corpo.innerHTML = '<form class="form">' + campo('E-mail da conta', '<input name="email" type="email" required>') +
    '<div class="form-grid">' + campo('Perfil', `<select name="perfil">${Object.entries(perfis).filter(([k]) => k !== 'superadmin').map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>`) +
    campo('Situação', '<select name="ativo"><option value="true">Ativo</option><option value="false">Desativado</option></select>') + '</div>' +
    '<label class="check"><input type="checkbox" required> Confirmo o perfil e a situação desta conta</label>' +
    '<div class="modal-actions"><button type="button" class="btn btn--secondary" data-fechar>Cancelar</button><button class="btn btn--primary">Salvar acesso</button></div></form>';
  const f = d.corpo.querySelector('form');
  f.onsubmit = (e) => { e.preventDefault(); carregando(f.querySelector('.btn--primary'), async () => {
    const v = Object.fromEntries(new FormData(f));
    try { await ctx.operacao('acesso_usuario', { email: v.email, perfil: v.perfil, ativo: v.ativo === 'true' }); d.fechar(); ctx.aviso('Acesso salvo.'); ctx.recarregar(); } catch (err) { ctx.falha(err); }
  }); };
}
export const usuarios = listaGestao('usuarios');

export async function integracoes(box, ctx) {
  const d = await ctx.rpc('integracoes');
  if (!ctx.ativo()) return;
  const extra = [['Catálogo de produtos', 'Google Drive → importação para o banco e o armazenamento'], ['Rastreamento externo', 'RastroCode: envio dos pedidos pagos em Vendas → Rastreio (chave só no servidor)'], ['Funil e conversão', 'Contador anônimo próprio da loja (migração 019)']];
  box.innerHTML = cabecalho('Integrações', 'Serviços conectados à loja. Credenciais ficam apenas no servidor e nunca aparecem no painel.') +
    `<section class="card"><div class="card-body card-body--flush">${tabelaFixa([...Object.entries(d).map(([k, v]) => [k, v]), ...extra])}</div></section>` +
    `<div class="notice mt-2">${icon('info', 18)}<div>Formas de pagamento, frete e dados da loja são configurados por variáveis de ambiente no servidor da loja (veja <span class="mono">.env.example</span>). Alterá-los pelo painel exigiria guardar credenciais no banco, o que não é feito por segurança.</div></div>`;
}
const tabelaFixa = (linhas) => `<div class="table-wrap"><table class="table"><tbody>${linhas.map(([k, v]) => `<tr><td class="strong">${esc(k.charAt(0).toUpperCase() + k.slice(1))}</td><td>${esc(v)}</td></tr>`).join('')}</tbody></table></div>`;

export async function saude(box, ctx) {
  const d = await ctx.operacao('saude');
  if (!ctx.ativo()) return;
  box.innerHTML = cabecalho('Banco de dados', 'Migrações que faltam rodar e contagens gerais do banco da loja (somente leitura).') + '<div data-migracoes class="mb-2"></div>' +
    `<section class="kpis">${Object.entries(d).filter(([k]) => !['verificado', 'banco'].includes(k)).map(([k, v]) => `<article class="kpi"><span class="kpi-top">${esc(k.charAt(0).toUpperCase() + k.slice(1))}<span class="kpi-ico">${icon('db', 18)}</span></span><strong>${esc(num(v))}</strong></article>`).join('')}</section>` +
    `<p class="muted mt-2"><small>Banco ${esc(d.banco)} · verificado em ${esc(dataHora(d.verificado))}.</small></p>`;
  migracoesBanco(box.querySelector('[data-migracoes]'), ctx);
}

/** Texto do banner (legado, migração 008): usado pela vitrine antiga; a home atual usa a tela Banners. */
export async function vitrineTexto(box, ctx) {
  const data = await ctx.request('/rest/v1/rpc/sc_vitrine', {});
  if (!ctx.ativo()) return;
  box.innerHTML = cabecalho('Texto do banner (legado)', 'Título e subtítulo da vitrine antiga. A página inicial atual usa os banners configurados em <a href="#/banners">Banners</a>.') +
    '<section class="card"><form class="card-body form">' + campo('Título', `<input name="headline" maxlength="72" required value="${esc(data.headline)}">`) +
    campo('Subtítulo', `<textarea name="subtitle" maxlength="160" required>${esc(data.subtitle)}</textarea>`) + '<div class="row"><button class="btn btn--primary">Salvar</button></div></form></section>';
  const f = box.querySelector('form');
  f.onsubmit = (e) => { e.preventDefault(); carregando(f.querySelector('button'), async () => {
    try { await ctx.rpc('salvar_vitrine', { revision: data.revision, ...Object.fromEntries(new FormData(f)) }); ctx.aviso('Texto salvo.'); ctx.recarregar(); } catch (err) { ctx.falha(err); }
  }); };
}
