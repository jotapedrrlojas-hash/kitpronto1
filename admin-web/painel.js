// Painel administrativo da loja: sessão (Supabase Auth), menu, rotas e chamadas ao banco.
// Todas as permissões são verificadas também no banco (funções security definer com perfil ativo).
import { endpoint, key, loja, nome } from './conexao.js';
import { esc, icon, toast, skeleton, confirmar, empty } from './ui.js';
import { perfis } from './gestao.js';
import { VIEWS, GRUPOS, GRUPO_LEGADO, ESQUELETOS } from './rotas.js';
import { registrarServiceWorker, sincronizarAparelho } from './notificacoes.js';
import { criarCache } from './cache-painel.mjs';
import { tocarSom, destravarSom } from './som.js';
import { criarSessao, lerSessao, precisaRenovar, inativo, aalDoToken, lerRetornoEmail, mensagemAuth } from './sessao.mjs';

const el = (id) => document.getElementById(id);
const CHAVE_SESSAO = 'sc.admin.session';
let sessao = lerSessao(sessionStorage.getItem(CHAVE_SESSAO));
let token = sessao?.access_token || '';
let renovando = null;

function guardarSessao(s) { sessao = s; token = s.access_token; sessionStorage.setItem(CHAVE_SESSAO, JSON.stringify(s)); }

/** Renova o token antes de vencer (o Supabase troca também o refresh token a cada renovação). */
function tokenValido() {
  if (!token || !precisaRenovar(sessao)) return Promise.resolve(token);
  renovando ||= (async () => {
    try {
      const res = await fetch(endpoint + '/auth/v1/token?grant_type=refresh_token', { method: 'POST', headers: { apikey: key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: sessao.refresh_token }), cache: 'no-store', signal: AbortSignal.timeout(15000) });
      // 400/401: sessão revogada (ex.: "Sair de todos os aparelhos" em outro aparelho) ou vencida.
      if (res.status === 400 || res.status === 401) { clearSession(); return ''; }
      if (res.ok) guardarSessao(criarSessao(await res.json()));
    } catch {} finally { renovando = null; }
    return token;
  })().then((t) => { if (!t) throw Error('Sua sessão terminou. Entre novamente.'); return t; });
  return renovando;
}
let role = '', access = [], sequence = 0, atual = null, sujoFn = null;

/** Tempo limite da chamada, junto com o cancelamento de quem pediu (ex.: trocar o período do Dashboard). */
function sinal(ms, externo) {
  const limite = AbortSignal.timeout(ms);
  return externo && AbortSignal.any ? AbortSignal.any([limite, externo]) : limite;
}
const cancelada = () => Object.assign(Error('Busca cancelada.'), { code: 'CANCELADO' });

async function request(path, body, method = 'POST', { signal } = {}) {
  if (!path.startsWith('/auth/v1/token')) await tokenValido();
  const headers = { apikey: key, 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  let res;
  try { res = await fetch(endpoint + path, { method, headers, body: JSON.stringify(body), cache: 'no-store', signal: sinal(15000, signal) }); }
  catch { if (signal?.aborted) throw cancelada(); throw Error('Sem conexão com o servidor. Verifique a internet e tente de novo.'); }
  const result = await res.json().catch(() => null);
  if (signal?.aborted) throw cancelada();
  if (!res.ok) {
    if (res.status === 401 && token) clearSession();
    if (result?.message === 'MFA_NECESSARIO') { exigirSegundaEtapa(); const e2 = Error('Confirme o código do app autenticador (2FA).'); e2.code = 'MFA'; throw e2; }
    const err = Error(path.includes('/auth/v1/token') ? (res.status === 429 ? 'Muitas tentativas seguidas. Aguarde alguns minutos.' : 'Confira o e-mail e a senha.')
      : res.status === 401 || res.status === 403 ? 'Acesso administrativo necessário para esta ação.'
      : result?.code === 'P0001' ? result.message
      : res.status === 404 || result?.code === 'PGRST202' || result?.code === '42883' ? 'Recurso ainda não disponível no banco (migração pendente).'
      : 'Não foi possível realizar a operação. Tente novamente.');
    err.status = res.status; err.code = result?.code;
    throw err;
  }
  return result;
}

// Envio de imagem ao Storage (bucket produtos): pastas banners/ e avaliacoes/ (migração 022) e
// fotos/<produto>/ (fotos dos produtos, migração 024).
async function enviarFoto(pasta, arquivo, produto = '') {
  await tokenValido();
  const tipos = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
  const fotoProduto = pasta === 'fotos' && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(produto);
  if (!(['banners', 'avaliacoes'].includes(pasta) || fotoProduto) || !tipos[arquivo.type]) throw Error('Use imagens JPG, PNG ou WebP.');
  if (arquivo.size > 5 * 1024 * 1024) throw Error('Imagem acima de 5 MB. Reduza o arquivo e tente de novo.');
  const nome = (fotoProduto ? 'fotos/' + produto : pasta) + '/' + new Date().toISOString().slice(0, 10) + '-' + crypto.randomUUID().slice(0, 8) + '.' + tipos[arquivo.type];
  const res = await fetch(endpoint + '/storage/v1/object/produtos/' + nome, { method: 'POST', headers: { apikey: key, Authorization: 'Bearer ' + token, 'Content-Type': arquivo.type, 'x-upsert': 'false' }, body: arquivo, signal: AbortSignal.timeout(60000) })
    .catch(() => { throw Error('Sem conexão para enviar a imagem.'); });
  // O Storage do Supabase responde 400 com { statusCode: "403" } quando a regra de upload recusa o envio.
  const negado = res.status === 403 || res.status === 401 || (res.status === 400 && /"statusCode"\s*:\s*"40[13]"|row-level security/i.test(await res.clone().text().catch(() => '')));
  if (!res.ok) throw Error(negado ? 'Sem permissão para enviar imagens (rode a migração ' + (fotoProduto ? '024' : '022') + ' no SQL Editor do Supabase).' : res.status === 501 ? 'Envio de imagens indisponível neste ambiente.' : 'Não foi possível enviar a imagem.');
  return nome;
}

// Servidor da loja (rotas /api/painel/*): integrações cujas chaves ficam só no servidor, como a RastroCode.
// Usa o mesmo token da sessão; o servidor confere o token e o perfil no banco.
async function servidor(path, body, { signal } = {}) {
  await tokenValido();
  const headers = { Authorization: 'Bearer ' + token };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res;
  try { res = await fetch(loja + path, { method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store', signal: sinal(25000, signal) }); }
  catch { if (signal?.aborted) throw cancelada(); throw Error('Sem conexão com o servidor da loja.'); }
  const result = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && token) clearSession();
    const err = Error(result?.erro || 'Não foi possível realizar a operação. Tente novamente.');
    err.status = res.status; err.dados = result;
    throw err;
  }
  return result;
}

// Chamada autenticada ao servidor da loja (ex.: atualizar métricas do TikTok Ads, CPF). O servidor confere a sessão e o perfil.
async function chamarLoja(path, dados = null) {
  await tokenValido();
  let res;
  const headers = { Authorization: 'Bearer ' + token, ...(dados ? { 'Content-Type': 'application/json' } : {}) };
  try { res = await fetch(loja + path, { method: 'POST', headers, body: dados ? JSON.stringify(dados) : undefined, cache: 'no-store', signal: AbortSignal.timeout(30000) }); }
  catch { throw Error('Sem conexão com a loja. Tente de novo.'); }
  const r = await res.json().catch(() => null);
  if (res.status === 404) throw Error('Integração ainda não ligada na loja (confira as variáveis na Vercel e faça o redeploy).');
  if (!res.ok || !r?.ok) throw Error(r?.mensagem || 'A loja não conseguiu concluir a operação.');
  return r;
}

// Galeria de clientes (migração 033): arquivos na pasta clientes/ (foto WebP já tratada no navegador, vídeo e capa).
const TIPOS_CLIENTES = { 'image/webp': 'webp', 'video/mp4': 'mp4', 'video/quicktime': 'mov' };
async function enviarArquivoCliente(arquivo) {
  await tokenValido();
  const ext = TIPOS_CLIENTES[arquivo.type];
  if (!ext) throw Error('Formato não aceito.');
  if (arquivo.size > 50 * 1024 * 1024) throw Error('Arquivo acima de 50 MB.');
  const nome = 'clientes/' + new Date().toISOString().slice(0, 10) + '-' + crypto.randomUUID().slice(0, 12) + '.' + ext;
  const res = await fetch(endpoint + '/storage/v1/object/produtos/' + nome, { method: 'POST', headers: { apikey: key, Authorization: 'Bearer ' + token, 'Content-Type': arquivo.type, 'x-upsert': 'false' }, body: arquivo, signal: AbortSignal.timeout(240000) })
    .catch(() => { throw Error('Sem conexão (ou envio lento demais). Tente de novo com uma conexão melhor.'); });
  const texto = res.ok ? '' : await res.text().catch(() => '');
  if (!res.ok) throw Error(res.status === 413 || /too large|exceeded|maximum allowed size/i.test(texto) ? 'O Storage recusou pelo tamanho. Envie um arquivo menor.'
    : /mime|content type|not supported/i.test(texto) ? 'O bucket "produtos" não aceita este tipo de arquivo. Libere vídeo (mp4/mov) nas configurações do bucket no Supabase.'
    : res.status === 403 || res.status === 401 || /"statusCode"\s*:\s*"40[13]"|row-level security/i.test(texto) ? 'Sem permissão para enviar (rode a migração 033 no SQL Editor do Supabase).'
    : 'Não foi possível enviar o arquivo.');
  return nome;
}
async function apagarArquivoCliente(nome) {
  await tokenValido();
  if (!/^clientes\/[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(nome)) return false;
  const res = await fetch(endpoint + '/storage/v1/object/produtos/' + nome, { method: 'DELETE', headers: { apikey: key, Authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(20000) }).catch(() => null);
  return Boolean(res?.ok);
}

// Memória curta (cache-painel.mjs): números de agora, usados no Dashboard e nos contadores do menu, e os períodos já abertos.
const cacheAgora = criarCache(), cachePeriodos = criarCache();
const AGORA = {
  pendencias: () => request('/rest/v1/rpc/sc_pendencias', {}),
  contagens: () => ctx.v2('contagens'),
  atividade: () => ctx.v2('atividade'),
  filas: () => request('/rest/v1/rpc/sc_pedidos_fila', { acao: 'contagens', dados: {} }),
};

/** Contexto entregue a cada tela. */
const ctx = {
  request, enviarFoto, enviarArquivoCliente, apagarArquivoCliente, loja, chamarLoja, servidor,
  rpc: (acao, dados = {}) => request('/rest/v1/rpc/sc_painel', { acao, dados }),
  operacao: (acao, dados = {}) => request('/rest/v1/rpc/sc_operacao', { acao, dados }),
  v2: (acao, dados = {}) => request('/rest/v1/rpc/sc_painel_v2', { acao, dados }),
  agora: (nome, maxIdade = 60_000) => cacheAgora.buscar(nome, AGORA[nome], { maxIdade }),
  agoraGuardado: (nome) => cacheAgora.ler(nome)?.dado,
  cachePeriodos,
  get role() { return role; },
  get aal() { return aalDoToken(token); },
  auth: (path, body, method) => auth(path, body, method),
  cadastrarTotp: () => cadastrarTotp(),
  confirmarTotp: async (id, codigo) => { guardarSessao(criarSessao(await confirmarTotp(id, codigo))); },
  sairDeTodos: () => encerrar('global', 'Sessão encerrada em todos os aparelhos.'),
  get access() { return access; },
  pode: (v) => access.includes(v),
  ir: (rota) => { location.hash = '#/' + rota; },
  // O perfil abre a tela (id de rotas.js)?
  abre: (id) => VIEWS.some((v) => v.id === id && v.pode(ctx)),
  recarregar: () => show(true),  // recarrega a tela atual sem piscar (troca quando os dados chegam)
  get sujo() { return sujoFn; },
  set sujo(fn) { sujoFn = fn; },  // tela com alterações não salvas (confirma antes de sair)
  imagem: (chave, largura = 360) => (chave ? loja + '/img/' + largura + '/' + String(chave).split('/').map(encodeURIComponent).join('/') : ''),
  aviso: (texto, tipo = 'success') => { el('aviso').textContent = texto; toast(texto, tipo); },
  falha: (e) => { const t = e?.message || 'Falha de conexão.'; el('aviso').textContent = t; toast(t, 'error'); },
  contador: (view, n, alerta = false) => {
    const a = el('abas').querySelector(`[data-view="${view}"]`);
    if (!a) return;
    a.querySelector('.sb-count')?.remove();
    if (n > 0) a.insertAdjacentHTML('beforeend', `<span class="sb-count${alerta ? ' is-warn' : ''}" aria-label="${n} pendente(s)">${n > 99 ? '99+' : n}</span>`);
    // Mesmo número na barra inferior do celular, quando a tela tem atalho lá.
    const t = el('barraInferior').querySelector(`[data-tab="${view}"]`);
    if (!t) return;
    t.querySelector('.tabbar-count')?.remove();
    if (n > 0) t.querySelector('.tabbar-ico').insertAdjacentHTML('beforeend', `<span class="tabbar-count${alerta ? ' is-warn' : ''}" aria-label="${n} pendente(s)">${n > 99 ? '99+' : n}</span>`);
  },
};

function clearSession() {
  cacheAgora.limpar(); cachePeriodos.limpar();
  sequence++; access = []; token = ''; role = ''; ctx.sujo = null; fatorPendente = null;
  for (const d of document.querySelectorAll('.login-etapa')) d.hidden = d.dataset.etapa !== 'senha';
  sessao = null; sessionStorage.removeItem(CHAVE_SESSAO);
  el('conteudo').replaceChildren(); el('abas').replaceChildren();
  el('app').hidden = true; el('login').hidden = false; el('entrar').reset();
  document.title = 'Painel administrativo | ' + nome;
}

const permitidas = () => VIEWS.filter((v) => v.pode(ctx));

function montarMenu() {
  const nav = el('abas');
  const lista = permitidas();
  nav.innerHTML = GRUPOS.map((g) => {
    const itens = lista.filter((v) => v.grupo === g);
    if (!itens.length) return '';
    const links = itens.map((v) => `<a class="sb-link" href="#/${v.id}" data-view="${v.id}" title="${esc(v.titulo)}">${icon(v.icone)}<span class="sb-text">${esc(v.titulo)}</span></a>`).join('');
    // Ferramentas antigas: recolhidas; abrem sozinhas na busca ou quando a tela atual é uma delas.
    if (g === GRUPO_LEGADO) return `<details class="sb-group sb-legado"><summary class="sb-group-title">${esc(g)}</summary>${links}</details>`;
    return `<div class="sb-group${g === 'Dia a dia' ? ' sb-fixo' : ''}"><span class="sb-group-title">${esc(g)}</span>` + links + '</div>';
  }).join('') + '<p class="sb-empty" hidden>Nenhuma opção encontrada.</p>';
  montarBarraInferior(lista);
}

// Celular: atalhos fixos embaixo (Início, Pedidos, Produtos) e Menu, que abre a mesma gaveta do topo.
const ATALHOS = [['resumo', 'Início', 'home'], ['pedidos', 'Pedidos', 'bag'], ['produtos', 'Produtos', 'box']];
function montarBarraInferior(lista) {
  const barra = el('barraInferior');
  const itens = ATALHOS.filter(([id]) => lista.some((v) => v.id === id));
  barra.innerHTML = itens.map(([id, t, ic]) => `<a class="tabbar-item" href="#/${id}" data-tab="${id}"><span class="tabbar-ico">${icon(ic, 22)}</span><span class="tabbar-txt">${t}</span></a>`).join('') +
    `<button type="button" class="tabbar-item" data-tab-menu aria-controls="sidebar" aria-expanded="false"><span class="tabbar-ico">${icon('menu', 22)}</span><span class="tabbar-txt">Menu</span></button>`;
  barra.dataset.n = String(itens.length + 1);
  barra.hidden = false;
  barra.querySelector('[data-tab-menu]').onclick = abrirMenuMovel;
}

async function openPanel() {
  [role, access] = await Promise.all([ctx.rpc('perfil'), ctx.rpc('acesso')]);
  if (!Object.hasOwn(perfis, role) || !Array.isArray(access)) throw Error('Acesso administrativo necessário.');
  el('login').hidden = true; el('app').hidden = false;
  el('perfil').textContent = perfis[role];
  montarMenu();
  await show();
  atualizarContadores();
  sincronizarAparelho(ctx);
  adiantarTelas();
}

/** Com o painel parado, deixa prontas as telas do dia a dia: o toque seguinte abre sem esperar o arquivo. */
function adiantarTelas() {
  if (navigator.connection?.saveData) return;
  const quando = window.requestIdleCallback || ((fn) => setTimeout(fn, 1500));
  quando(() => { for (const v of permitidas()) if (['pedidos', 'produtos'].includes(v.id)) v.render.carregar?.().catch(() => {}); });
}

async function atualizarContadores() {
  const c = await ctx.agora('contagens').catch(() => null);
  if (c?.avaliacoes_pendentes != null) ctx.contador('avaliacoes', c.avaliacoes_pendentes, true);
  const p = await ctx.agora('pendencias').catch(() => null);
  if (p) ctx.contador('pedidos', p.a_preparar, false);
}

function rotaAtual() {
  const [id, qs] = location.hash.replace(/^#\/?/, '').split('?');
  return { id, params: Object.fromEntries(new URLSearchParams(qs || '')) };
}

async function show(recarga = false) {
  if (!token || !role) return;
  const lista = permitidas();
  if (!lista.length) return;
  let { id, params } = rotaAtual();
  let view = lista.find((v) => v.id === id);
  if (!view) { view = lista[0]; history.replaceState(null, '', '#/' + view.id); params = {}; }
  const serial = ++sequence;
  atual = view;
  ctx.sujo = null;
  for (const a of el('abas').querySelectorAll('[data-view]')) {
    if (a.dataset.view === view.id) { a.setAttribute('aria-current', 'page'); const d = a.closest('details'); if (d) d.open = true; } else a.removeAttribute('aria-current');
  }
  el('crumb').textContent = view.grupo;
  el('tituloTopo').textContent = view.titulo;
  for (const t of el('barraInferior').querySelectorAll('[data-tab]')) { if (t.dataset.tab === view.id) t.setAttribute('aria-current', 'page'); else t.removeAttribute('aria-current'); }
  document.title = view.titulo + ' | Painel ' + nome;
  fecharMenuMovel();
  const box = document.createElement('div');
  box.className = 'view';
  const mesma = recarga && el('conteudo').firstElementChild?.dataset.view === view.id;
  box.dataset.view = view.id;
  if (mesma) { const antes = el('conteudo').firstElementChild; antes.classList.add('is-atualizando'); antes.setAttribute('aria-busy', 'true'); }
  else { box.classList.add('view--entra'); box.innerHTML = skeleton(ESQUELETOS[view.id] || 'tabela'); el('conteudo').replaceChildren(box); el('conteudo').scrollTop = 0; window.scrollTo(0, 0); }
  try {
    await view.render(box, Object.assign(Object.create(ctx), { params, ativo: () => serial === sequence && Boolean(token) }));
    if (mesma && serial === sequence) el('conteudo').replaceChildren(box);
  } catch (e) {
    if (mesma && serial === sequence) el('conteudo').replaceChildren(box);
    if (serial !== sequence) return;
    box.innerHTML = empty({ icone: 'alert', titulo: 'Não foi possível abrir esta tela', texto: esc(/dynamically imported|module script/i.test(e.message) ? 'Sem conexão para carregar a tela.' : e.message || 'Falha de conexão.'), acao: '<button type="button" class="btn btn--secondary" data-tentar>' + icon('refresh', 16) + ' Tentar novamente</button>' });
    box.querySelector('[data-tentar]').onclick = () => show(true);
  }
}

// Alterações não salvas: confirma antes de trocar de tela ou fechar a aba.
let hashAnterior = location.hash;
window.addEventListener('hashchange', async () => {
  if (ctx.sujo?.() && location.hash !== hashAnterior) {
    const destino = location.hash;
    history.replaceState(null, '', hashAnterior);
    if (!(await confirmar({ titulo: 'Sair sem salvar?', texto: 'Há alterações não salvas nesta tela. Elas serão perdidas.', ok: 'Sair sem salvar', perigo: true }))) return;
    ctx.sujo = null;
    history.pushState(null, '', destino);
  }
  hashAnterior = location.hash;
  show();
});
window.addEventListener('beforeunload', (e) => { if (ctx.sujo?.()) { e.preventDefault(); e.returnValue = ''; } });

/* ------------------------------------------------------------ Menu lateral */
const app = el('app');
const MINI = 'sc.admin.menuRecolhido';
const aplicarMini = (v) => {
  app.classList.toggle('is-mini', v);
  const b = el('sbRecolher');
  b.setAttribute('aria-pressed', String(v));
  b.innerHTML = icon('collapse') + '<span>' + (v ? 'Expandir menu' : 'Recolher menu') + '</span>';
  b.title = v ? 'Expandir menu' : 'Recolher menu';
};
aplicarMini(localStorage.getItem(MINI) === '1');
el('sbRecolher').onclick = () => { const v = !app.classList.contains('is-mini'); localStorage.setItem(MINI, v ? '1' : '0'); aplicarMini(v); };
el('sbAbrir').innerHTML = icon('menu');
el('sbFechar').innerHTML = icon('close', 18);
el('sair').innerHTML = icon('logout');
el('verLoja').innerHTML = icon('external', 16) + '<span>Ver loja</span>';
el('verLoja').href = loja + '/';
// Marca e link da loja vêm da conexão gerada no build (admin-web/build.mjs).
document.title = 'Painel administrativo | ' + nome;
el('loginMarca').textContent = nome + ' · Gestão';
if (loja) { el('irLoja').href = loja + '/'; el('irLoja').hidden = false; }
function abrirMenuMovel() { app.classList.add('is-open'); el('scrim').hidden = false; el('barraInferior').querySelector('[data-tab-menu]')?.setAttribute('aria-expanded', 'true'); el('menuBusca').focus(); }
function fecharMenuMovel() { app.classList.remove('is-open'); el('scrim').hidden = true; el('barraInferior').querySelector('[data-tab-menu]')?.setAttribute('aria-expanded', 'false'); }
el('sbAbrir').onclick = abrirMenuMovel;
el('sbFechar').onclick = fecharMenuMovel;
el('scrim').onclick = fecharMenuMovel;

/* ------------------------------------------------------------ Tema (claro, escuro ou automático; aplicado por tema.js) */
const TEMAS = { claro: ['sun', 'Claro'], escuro: ['moon', 'Escuro'], auto: ['monitor', 'Automático (sistema)'] };
const temaMenu = el('temaMenu'), temaBotao = el('temaBotao');
for (const b of temaMenu.querySelectorAll('[data-tema]')) b.innerHTML = icon(TEMAS[b.dataset.tema][0], 18) + '<span>' + TEMAS[b.dataset.tema][1] + '</span>' + icon('check', 16).replace('class="i"', 'class="i tema-ok"');
function mostrarTema() {
  const pref = window.scTema?.ler() || 'auto';
  const tema = document.documentElement.dataset.tema === 'escuro' ? 'escuro' : 'claro';
  temaBotao.innerHTML = icon(pref === 'auto' ? 'monitor' : TEMAS[tema][0]);
  const rotulo = 'Tema: ' + TEMAS[pref][1].toLowerCase() + (pref === 'auto' ? ', agora ' + tema : '');
  temaBotao.setAttribute('aria-label', rotulo + '. Alterar tema');
  temaBotao.title = rotulo;
  for (const b of temaMenu.querySelectorAll('[data-tema]')) b.setAttribute('aria-pressed', String(b.dataset.tema === pref));
}
function fecharTema(foco = false) { temaMenu.hidden = true; temaBotao.setAttribute('aria-expanded', 'false'); if (foco) temaBotao.focus(); }
temaBotao.onclick = () => {
  const abrir = temaMenu.hidden;
  temaMenu.hidden = !abrir; temaBotao.setAttribute('aria-expanded', String(abrir));
  if (abrir) (temaMenu.querySelector('[aria-pressed=true]') || temaMenu.querySelector('[data-tema]')).focus();
};
temaMenu.onclick = (e) => {
  const b = e.target.closest('[data-tema]');
  if (!b) return;
  window.scTema?.definir(b.dataset.tema);
  fecharTema(true);
};
temaMenu.addEventListener('keydown', (e) => {
  const itens = [...temaMenu.querySelectorAll('[data-tema]')], i = itens.indexOf(document.activeElement);
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); itens[(i + (e.key === 'ArrowDown' ? 1 : itens.length - 1)) % itens.length].focus(); }
  if (e.key === 'Escape') { e.stopPropagation(); fecharTema(true); }
});
document.addEventListener('click', (e) => { if (!temaMenu.hidden && !e.target.closest('.tema')) fecharTema(); });
document.addEventListener('focusin', (e) => { if (!temaMenu.hidden && !e.target.closest('.tema')) fecharTema(); });
document.addEventListener('sc:tema', mostrarTema);
mostrarTema();

document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && !app.hidden) {
    e.preventDefault();
    if (app.classList.contains('is-mini')) aplicarMini(false);
    if (matchMedia('(max-width: 1024px)').matches) abrirMenuMovel();
    el('menuBusca').focus();
  }
  if (e.key === 'Escape' && app.classList.contains('is-open')) fecharMenuMovel();
});
// Busca global no menu: filtra opções e Enter abre a primeira.
const semAcento = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
el('menuBusca').oninput = () => {
  const termo = semAcento(el('menuBusca').value.trim());
  // Cada palavra casa pelo radical (cupom → cupons, pedido → pedidos), em qualquer ordem.
  const radicais = termo.split(/\s+/).filter(Boolean).map((w) => (w.length > 4 ? w.slice(0, w.length - 2) : w));
  let total = 0;
  for (const g of el('abas').querySelectorAll('.sb-group')) {
    let n = 0;
    for (const a of g.querySelectorAll('.sb-link')) {
      const v = VIEWS.find((x) => x.id === a.dataset.view);
      const texto = semAcento(v.titulo + ' ' + v.grupo + ' ' + (v.termos || ''));
      const ok = radicais.every((r) => texto.includes(r));
      a.hidden = !ok; if (ok) n++;
    }
    g.hidden = !n; total += n;
  }
  el('abas').querySelector('.sb-empty').hidden = total > 0;
  const legado = el('abas').querySelector('.sb-legado');
  if (legado && termo) legado.open = true;
};
el('menuBusca').onkeydown = (e) => {
  if (e.key === 'Enter') { const a = el('abas').querySelector('.sb-link:not([hidden])'); if (a) { location.hash = a.getAttribute('href'); el('menuBusca').value = ''; el('menuBusca').oninput(); } }
  if (e.key === 'Escape') { el('menuBusca').value = ''; el('menuBusca').oninput(); el('menuBusca').blur(); }
};

/* ------------------------------------------------------------ Sessão: senha → (código 2FA) → painel */
/** Chamada ao Supabase Auth (/auth/v1...) com mensagens em português. */
async function auth(path, body, method = 'POST', tk = token) {
  const headers = { apikey: key, 'Content-Type': 'application/json' };
  if (tk) headers.Authorization = 'Bearer ' + tk;
  let res;
  try { res = await fetch(endpoint + '/auth/v1' + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store', signal: AbortSignal.timeout(15000) }); }
  catch { throw Error('Sem conexão com o servidor. Verifique a internet e tente de novo.'); }
  const data = await res.json().catch(() => null);
  if (!res.ok) { const e = Error(mensagemAuth(res.status, data?.msg || data?.message || data?.error_description || '')); e.status = res.status; throw e; }
  return data;
}
let fatorPendente = null, tokenRecuperacao = '', pedindoCodigo = false;
function msgLogin(texto, erro = false) { const m = el('loginMsg'); m.hidden = !texto; m.textContent = texto || ''; m.classList.toggle('is-erro', erro); }
function etapa(nome, mensagem = '', erro = false) {
  el('app').hidden = true; el('login').hidden = false;
  for (const d of document.querySelectorAll('.login-etapa')) d.hidden = d.dataset.etapa !== nome;
  msgLogin(mensagem, erro);
  document.querySelector(`.login-etapa[data-etapa="${nome}"] input`)?.focus();
}
const fatorVerificado = (u) => (u?.factors || []).find((f) => f.factor_type === 'totp' && f.status === 'verified') || null;
/** Começa o cadastro do app autenticador (apaga tentativas antigas não confirmadas). */
async function cadastrarTotp() {
  const u = await auth('/user', undefined, 'GET');
  for (const f of (u.factors || []).filter((x) => x.status !== 'verified')) await auth('/factors/' + f.id, undefined, 'DELETE').catch(() => {});
  const r = await auth('/factors', { factor_type: 'totp', friendly_name: nome + ' ' + new Date().toISOString().slice(0, 16).replace('T', ' ') });
  return { id: r.id, qr: r.totp?.qr_code || '', chave: r.totp?.secret || '' };
}
/** Confere o código do app e troca a sessão por uma com 2FA (aal2). */
async function confirmarTotp(id, codigo, tk = token) {
  if (!/^\d{6}$/.test(String(codigo).trim())) throw Error('Digite os 6 números do app autenticador.');
  const ch = await auth(`/factors/${id}/challenge`, {}, 'POST', tk);
  return auth(`/factors/${id}/verify`, { challenge_id: ch.id, code: String(codigo).trim() }, 'POST', tk);
}
/** Depois da senha (ou ao reabrir com sessão salva): pede o código ou o cadastro do 2FA quando preciso, e abre o painel. */
async function posLogin(novoLogin = false) {
  const [seg, u] = await Promise.all([
    request('/rest/v1/rpc/sc_minha_seguranca', {}).catch((e) => (e.status === 404 ? null : Promise.reject(e))),
    auth('/user', undefined, 'GET'),
  ]);
  const fator = fatorVerificado(u);
  if (fator && aalDoToken(token) !== 'aal2') { fatorPendente = fator.id; return etapa('codigo'); }
  if (seg?.exige_2fa && !fator) {
    const c = await cadastrarTotp();
    fatorPendente = c.id;
    document.querySelector('[data-qr]').src = c.qr;
    document.querySelector('[data-chave]').textContent = c.chave.replace(/(.{4})/g, '$1 ').trim();
    return etapa('cadastro');
  }
  await openPanel();
  if (novoLogin) registrarAcesso();
}
function exigirSegundaEtapa() {
  if (pedindoCodigo || !token) return;
  pedindoCodigo = true;
  posLogin(true).catch((e) => { clearSession(); ctx.falha(e); }).finally(() => { pedindoCodigo = false; });
}
/** Registra a entrada no servidor: aparelho novo gera aviso no celular do dono da conta e dos superadmins. */
function registrarAcesso() {
  let aparelho = localStorage.getItem('sc.admin.aparelho');
  if (!/^[0-9a-f-]{36}$/.test(aparelho || '')) { aparelho = crypto.randomUUID(); localStorage.setItem('sc.admin.aparelho', aparelho); }
  servidor('/api/painel/notificacoes/acesso', { aparelho }).catch(() => {});
}
const comBotao = async (f, fn) => {
  const b = f.querySelector('button.btn--primary');
  b.disabled = true; b.classList.add('is-loading');
  try { await fn(); } finally { b.disabled = false; b.classList.remove('is-loading'); }
};
el('entrar').onsubmit = (e) => {
  // conexao.js do repositório não aponta para banco nenhum: sem o build (variáveis PAINEL_*), não há onde entrar.
  if (!endpoint || !key) { e.preventDefault(); msgLogin('Painel sem conexão configurada: cadastre PAINEL_SUPABASE_URL, PAINEL_SUPABASE_PUBLISHABLE_KEY e PAINEL_LOJA_URL no projeto do painel e publique de novo.', true); return; }
  e.preventDefault();
  const f = e.target;
  if (!f.email.value.trim() || !f.senha.value) return msgLogin('Preencha o e-mail e a senha.', true);
  comBotao(f, async () => {
    try {
      const data = await request('/auth/v1/token?grant_type=password', { email: f.email.value.trim(), password: f.senha.value });
      guardarSessao(criarSessao(data)); f.reset(); msgLogin('');
      await posLogin(true);
    } catch (err) { clearSession(); msgLogin(err.message, true); }
  });
};
for (const f of [el('formCodigo'), el('formCadastro')]) {
  f.onsubmit = (e) => {
    e.preventDefault();
    comBotao(f, async () => {
      try {
        guardarSessao(criarSessao(await confirmarTotp(fatorPendente, f.codigo.value)));
        f.reset(); msgLogin('');
        await openPanel(); registrarAcesso();
        if (f.id === 'formCadastro') ctx.aviso('Verificação em duas etapas ativada.');
      } catch (err) { f.codigo.select(); msgLogin(err.message, true); }
    });
  };
}
el('formEsqueci').onsubmit = (e) => {
  e.preventDefault();
  const f = e.target, email = f.email.value.trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return msgLogin('Digite um e-mail válido.', true);
  comBotao(f, async () => {
    try {
      await auth('/recover?redirect_to=' + encodeURIComponent(location.origin + location.pathname), { email }, 'POST', '');
      f.reset();
      // Mesma resposta exista ou não a conta (não revela quem tem acesso).
      etapa('senha', 'Se este e-mail tiver acesso ao painel, enviamos um link para criar a senha nova. Confira também o spam.');
    } catch (err) { msgLogin(err.message, true); }
  });
};
el('formNovaSenha').onsubmit = (e) => {
  e.preventDefault();
  const f = e.target;
  if (f.senha.value.length < 10) return msgLogin('Use pelo menos 10 caracteres.', true);
  if (f.senha.value !== f.repetir.value) return msgLogin('As duas senhas estão diferentes.', true);
  comBotao(f, async () => {
    try {
      let tk = tokenRecuperacao;
      if (fatorPendente) tk = (await confirmarTotp(fatorPendente, f.codigo.value, tk)).access_token;
      await auth('/user', { password: f.senha.value }, 'PUT', tk);
      // Senha trocada: encerra todas as sessões abertas (inclusive de quem pudesse estar usando a senha antiga).
      await auth('/logout?scope=global', {}, 'POST', tk).catch(() => {});
      tokenRecuperacao = ''; fatorPendente = null; f.reset();
      etapa('senha', 'Senha nova salva. Por segurança, todas as sessões foram encerradas: entre com a senha nova.');
    } catch (err) { msgLogin(err.message, true); }
  });
};
for (const b of document.querySelectorAll('[data-ir]')) {
  b.onclick = () => (b.dataset.ir === 'sair' ? encerrar('local', 'Sessão encerrada.') : etapa(b.dataset.ir));
}
document.querySelector('[data-ver-senha]').onclick = (e) => {
  const i = el('entrar').senha, ver = i.type === 'password';
  i.type = ver ? 'text' : 'password';
  e.currentTarget.textContent = ver ? 'Ocultar' : 'Mostrar';
  e.currentTarget.setAttribute('aria-pressed', String(ver));
  e.currentTarget.setAttribute('aria-label', ver ? 'Ocultar senha' : 'Mostrar senha');
};
async function iniciarNovaSenha(tk) {
  tokenRecuperacao = tk; fatorPendente = null;
  const u = await auth('/user', undefined, 'GET', tk).catch(() => null);
  if (!u) return etapa('esqueci', 'O link venceu ou já foi usado. Peça outro abaixo.', true);
  const fator = fatorVerificado(u);
  fatorPendente = fator?.id ?? null;
  document.querySelector('[data-codigo-recuperacao]').hidden = !fator;
  etapa('nova-senha');
}
// Sair: deste aparelho (scope=local) ou de todos (scope=global, revoga as renovações em todos os aparelhos).
function escolherSaida() {
  return new Promise((resolve) => {
    const d = document.createElement('dialog');
    d.className = 'modal modal--sm';
    d.innerHTML = `<form method="dialog" class="modal-body"><div class="confirm-icon">${icon('logout', 22)}</div><h2>Sair do painel</h2>` +
      (ctx.sujo?.() ? '<p>Há alterações não salvas nesta tela. Elas serão perdidas.</p>' : '') +
      '<p class="muted small">"Todos os aparelhos" encerra também o painel aberto em outros celulares e computadores (use se perdeu um aparelho ou suspeita de acesso indevido).</p>' +
      '<div class="modal-actions modal-actions--saida"><button value="" class="btn btn--secondary">Cancelar</button><button value="global" class="btn btn--secondary">Todos os aparelhos</button><button value="local" class="btn btn--primary">Sair deste aparelho</button></div></form>';
    document.body.append(d);
    let feito = false;
    const fim = (v) => { if (feito) return; feito = true; if (d.open) d.close(); d.remove(); resolve(v); };
    d.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); fim(e.submitter?.value || ''); });
    d.addEventListener('cancel', (e) => { e.preventDefault(); fim(''); });
    d.showModal();
  });
}
async function encerrar(escopo, aviso) {
  try { await request('/auth/v1/logout?scope=' + escopo, {}); } catch {} finally { clearSession(); toast(aviso, 'info'); }
}
el('sair').onclick = async () => {
  const escopo = await escolherSaida();
  if (escopo) encerrar(escopo, escopo === 'global' ? 'Sessão encerrada em todos os aparelhos.' : 'Sessão encerrada.');
};
// Inatividade: encerra depois de 60 min sem uso (não encerra com alterações não salvas na tela).
let ultimaAtividade = Date.now();
for (const ev of ['pointerdown', 'keydown', 'wheel', 'touchstart']) addEventListener(ev, () => { ultimaAtividade = Date.now(); }, { passive: true, capture: true });
setInterval(() => { if (token && inativo(ultimaAtividade, Date.now(), Boolean(ctx.sujo?.()))) encerrar('local', 'Sessão encerrada por inatividade.'); }, 60_000);
// Abertura: link de recuperação de senha, link vencido ou sessão salva nesta aba.
const retorno = lerRetornoEmail(location.hash);
if (retorno) history.replaceState(null, '', location.pathname + location.search);
if (retorno?.tipo === 'recuperacao') { clearSession(); iniciarNovaSenha(retorno.token); }
else if (retorno?.tipo === 'erro') etapa('esqueci', retorno.vencido ? 'O link venceu ou já foi usado. Peça outro abaixo.' : 'Não foi possível abrir o link. Peça outro abaixo.', true);
else if (token) posLogin().catch((e) => { clearSession(); ctx.falha(e); });
// App instalável e notificações push: o service worker abre a tela da notificação tocada.
registrarServiceWorker();
// Instalar como app (Android/Chrome/Edge): o botão só aparece quando o navegador oferece a instalação.
let pedidoInstalacao = null;
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); pedidoInstalacao = e; el('instalarApp').hidden = false; });
addEventListener('appinstalled', () => { pedidoInstalacao = null; el('instalarApp').hidden = true; });
el('instalarApp').onclick = async () => {
  if (!pedidoInstalacao) return;
  pedidoInstalacao.prompt();
  await pedidoInstalacao.userChoice.catch(() => null);
  pedidoInstalacao = null; el('instalarApp').hidden = true;
};
navigator.serviceWorker?.addEventListener('message', (e) => {
  if (typeof e.data?.abrir === 'string' && e.data.abrir.startsWith('#/')) location.hash = e.data.abrir;
  // Aviso push com o painel aberto: toca o som do tipo (venda, lead...), se estiver ligado neste aparelho.
  if (typeof e.data?.som === 'string') tocarSom(e.data.som);
});
// O navegador só libera o áudio depois de um toque: o primeiro toque no painel já deixa o som pronto.
addEventListener('pointerdown', destravarSom, { once: true, capture: true });
addEventListener('keydown', destravarSom, { once: true, capture: true });
