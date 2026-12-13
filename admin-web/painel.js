// Painel administrativo SportsChuteiras: sessão (Supabase Auth), menu, rotas e chamadas ao banco.
// Todas as permissões são verificadas também no banco (funções security definer com perfil ativo).
import { endpoint, key, loja } from './conexao.js';
import { esc, icon, toast, skeleton, confirmar, empty } from './ui.js';
import { perfis } from './gestao.js';
import { VIEWS, GRUPOS } from './rotas.js';
import { registrarServiceWorker, sincronizarAparelho } from './notificacoes.js';

const el = (id) => document.getElementById(id);
let token = sessionStorage.getItem('sc.admin.session') || '';
let role = '', access = [], sequence = 0, atual = null, sujoFn = null;

async function request(path, body, method = 'POST') {
  const headers = { apikey: key, 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  let res;
  try { res = await fetch(endpoint + path, { method, headers, body: JSON.stringify(body), cache: 'no-store', signal: AbortSignal.timeout(15000) }); }
  catch { throw Error('Sem conexão com o servidor. Verifique a internet e tente de novo.'); }
  const result = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && token) clearSession();
    const err = Error(path.includes('/auth/v1/token') ? 'Confira o e-mail e a senha.'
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
async function servidor(path, body) {
  const headers = { Authorization: 'Bearer ' + token };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res;
  try { res = await fetch(loja + path, { method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store', signal: AbortSignal.timeout(25000) }); }
  catch { throw Error('Sem conexão com o servidor da loja.'); }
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
  if (!/^clientes\/[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(nome)) return false;
  const res = await fetch(endpoint + '/storage/v1/object/produtos/' + nome, { method: 'DELETE', headers: { apikey: key, Authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(20000) }).catch(() => null);
  return Boolean(res?.ok);
}

/** Contexto entregue a cada tela. */
const ctx = {
  request, enviarFoto, enviarArquivoCliente, apagarArquivoCliente, loja, chamarLoja, servidor,
  rpc: (acao, dados = {}) => request('/rest/v1/rpc/sc_painel', { acao, dados }),
  operacao: (acao, dados = {}) => request('/rest/v1/rpc/sc_operacao', { acao, dados }),
  v2: (acao, dados = {}) => request('/rest/v1/rpc/sc_painel_v2', { acao, dados }),
  get role() { return role; },
  get access() { return access; },
  pode: (v) => access.includes(v),
  ir: (rota) => { location.hash = '#/' + rota; },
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
  },
};

function clearSession() {
  sequence++; access = []; token = ''; role = ''; ctx.sujo = null;
  sessionStorage.removeItem('sc.admin.session');
  el('conteudo').replaceChildren(); el('abas').replaceChildren();
  el('app').hidden = true; el('login').hidden = false; el('entrar').reset();
  document.title = 'Painel administrativo | SportsChuteiras';
}

const permitidas = () => VIEWS.filter((v) => v.pode(ctx));

function montarMenu() {
  const nav = el('abas');
  const lista = permitidas();
  nav.innerHTML = GRUPOS.map((g) => {
    const itens = lista.filter((v) => v.grupo === g);
    if (!itens.length) return '';
    return `<div class="sb-group"><span class="sb-group-title">${esc(g)}</span>` +
      itens.map((v) => `<a class="sb-link" href="#/${v.id}" data-view="${v.id}" title="${esc(v.titulo)}">${icon(v.icone)}<span class="sb-text">${esc(v.titulo)}</span></a>`).join('') + '</div>';
  }).join('') + '<p class="sb-empty" hidden>Nenhuma opção encontrada.</p>';
}

async function openPanel() {
  role = await ctx.rpc('perfil');
  access = await ctx.rpc('acesso');
  if (!Object.hasOwn(perfis, role) || !Array.isArray(access)) throw Error('Acesso administrativo necessário.');
  el('login').hidden = true; el('app').hidden = false;
  el('perfil').textContent = perfis[role];
  montarMenu();
  await show();
  atualizarContadores();
  sincronizarAparelho(ctx);
}

async function atualizarContadores() {
  const c = await ctx.v2('contagens').catch(() => null);
  if (c?.avaliacoes_pendentes != null) ctx.contador('avaliacoes', c.avaliacoes_pendentes, true);
  const p = await request('/rest/v1/rpc/sc_pendencias', {}).catch(() => null);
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
    if (a.dataset.view === view.id) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  el('crumb').textContent = view.grupo;
  el('tituloTopo').textContent = view.titulo;
  document.title = view.titulo + ' | Painel SportsChuteiras';
  fecharMenuMovel();
  const box = document.createElement('div');
  box.className = 'view';
  const mesma = recarga && el('conteudo').firstElementChild?.dataset.view === view.id;
  box.dataset.view = view.id;
  if (!mesma) { box.innerHTML = skeleton(); el('conteudo').replaceChildren(box); el('conteudo').scrollTop = 0; window.scrollTo(0, 0); }
  try {
    await view.render(box, Object.assign(Object.create(ctx), { params, ativo: () => serial === sequence && Boolean(token) }));
    if (mesma && serial === sequence) el('conteudo').replaceChildren(box);
  } catch (e) {
    if (mesma && serial === sequence) el('conteudo').replaceChildren(box);
    if (serial !== sequence) return;
    box.innerHTML = empty({ icone: 'alert', titulo: 'Não foi possível abrir esta tela', texto: esc(e.message || 'Falha de conexão.'), acao: '<button type="button" class="btn btn--secondary" data-tentar>' + icon('refresh', 16) + ' Tentar novamente</button>' });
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
function abrirMenuMovel() { app.classList.add('is-open'); el('scrim').hidden = false; el('menuBusca').focus(); }
function fecharMenuMovel() { app.classList.remove('is-open'); el('scrim').hidden = true; }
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
};
el('menuBusca').onkeydown = (e) => {
  if (e.key === 'Enter') { const a = el('abas').querySelector('.sb-link:not([hidden])'); if (a) { location.hash = a.getAttribute('href'); el('menuBusca').value = ''; el('menuBusca').oninput(); } }
  if (e.key === 'Escape') { el('menuBusca').value = ''; el('menuBusca').oninput(); el('menuBusca').blur(); }
};

/* ------------------------------------------------------------ Sessão */
el('entrar').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target, b = f.querySelector('button');
  b.disabled = true; b.classList.add('is-loading');
  try {
    const data = await request('/auth/v1/token?grant_type=password', { email: f.email.value.trim(), password: f.senha.value });
    token = data.access_token; f.reset();
    await openPanel();
    sessionStorage.setItem('sc.admin.session', token);
  } catch (err) { clearSession(); ctx.falha(err); }
  finally { b.disabled = false; b.classList.remove('is-loading'); }
};
el('sair').onclick = async () => {
  if (ctx.sujo?.() && !(await confirmar({ titulo: 'Sair sem salvar?', texto: 'Há alterações não salvas nesta tela.', ok: 'Sair', perigo: true }))) return;
  try { await request('/auth/v1/logout?scope=local', {}); } catch {} finally { clearSession(); toast('Sessão encerrada.', 'info'); }
};
if (token) openPanel().catch((e) => { clearSession(); ctx.falha(e); });
// App instalável e notificações push: o service worker abre a tela da notificação tocada.
registrarServiceWorker();
navigator.serviceWorker?.addEventListener('message', (e) => { if (typeof e.data?.abrir === 'string' && e.data.abrir.startsWith('#/')) location.hash = e.data.abrir; });
