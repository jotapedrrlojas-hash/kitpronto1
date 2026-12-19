// Notificações no celular (Web Push): cada admin ativa no próprio aparelho e escolhe o que quer receber.
// O servidor da loja guarda a inscrição (migração 039) e envia com as chaves VAPID, que ficam só na Vercel.
import { esc, icon, badge, dataHora, cabecalho, empty, toast, carregando, confirmar } from './ui.js';
import { nome } from './conexao.js';
import { somLigado, ligarSom, tocarSom } from './som.js';

const API = '/api/painel/notificacoes';
const SW = '/admin/sw.js';
const ESCOPO = '/admin';
const TURNOS = [['manha', 'Manhã (dia anterior)'], ['tarde', 'Tarde (parcial de hoje)'], ['noite', 'Noite (fechamento de hoje)']];

const suporta = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && window.isSecureContext;
const ehIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const instalado = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

/** Registra o service worker do painel (necessário para receber notificações e instalar como app). */
export async function registrarServiceWorker() {
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return null;
  try { return await navigator.serviceWorker.register(SW, { scope: ESCOPO }); } catch { return null; }
}

/** Nome amigável do aparelho para a lista ("Android · Chrome"). Só para o admin reconhecer; não identifica ninguém. */
function nomeAparelho() {
  const ua = navigator.userAgent;
  const so = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) ? 'iPad'
    : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'Aparelho';
  const nav = /Edg\//.test(ua) ? 'Edge' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox'
    : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'navegador';
  return `${so} · ${nav}${instalado() ? ' (app)' : ''}`;
}

const chaveBytes = (b64) => {
  const s = atob((b64 + '='.repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
};
const mesmaChave = (sub, chave) => {
  const atual = sub?.options?.applicationServerKey;
  if (!atual) return true; // navegador não informa: assume a mesma
  const a = new Uint8Array(atual), b = chaveBytes(chave);
  return a.length === b.length && a.every((v, i) => v === b[i]);
};

/** Inscrição do navegador com a chave VAPID atual (refaz se a chave do servidor mudou). */
async function inscricao(reg, chave, criar) {
  let sub = await reg.pushManager.getSubscription();
  if (sub && !mesmaChave(sub, chave)) { await sub.unsubscribe().catch(() => {}); sub = null; }
  if (!sub && criar) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: chaveBytes(chave) });
  return sub;
}

/**
 * Ao entrar no painel: se este aparelho já permitiu notificações, confirma a inscrição no servidor (mantém o aparelho
 * ligado ao admin que entrou e acompanha troca de chave). Silencioso; nunca atrapalha o painel.
 */
export async function sincronizarAparelho(ctx) {
  try {
    if (!suporta() || Notification.permission !== 'granted') return;
    const estado = await ctx.servidor(API + '/estado');
    if (!estado.configurado || !estado.migracao || !estado.chavePublica) return;
    const reg = await registrarServiceWorker();
    const sub = reg && await inscricao(reg, estado.chavePublica, true);
    if (sub) await ctx.servidor(API + '/inscrever', { inscricao: sub.toJSON(), aparelho: nomeAparelho() });
  } catch { /* sem conexão ou sem permissão: tenta de novo no próximo acesso */ }
}

/** Som dos avisos com o painel aberto (som.js) e como fica com o painel fechado. */
const OUVIR = [['venda', 'Venda paga'], ['pagamento', 'Pagamento gerado'], ['lead', 'Lead novo'], ['revisao', 'Em revisão']];
const caixaSom = () => `<section class="card"><div class="card-head"><h3>${icon('bell', 18)} Som dos avisos</h3></div><div class="card-body stack">` +
  `<label class="check"><input type="checkbox" data-som${somLigado() ? ' checked' : ''}> <span><b>Tocar som com o painel aberto</b><br>` +
  '<small class="muted">Um som diferente para cada tipo: venda paga é o mais chamativo. Vale só para este aparelho.</small></span></label>' +
  `<div class="row">${OUVIR.map(([t, n]) => `<button type="button" class="btn btn--ghost btn--sm" data-ouvir="${t}">${icon('bell', 14)} Ouvir: ${esc(n)}</button>`).join('')}</div>` +
  '<p class="muted"><small>Com o painel fechado, o celular usa o som de notificação dele. No Android, dá para trocar em Configurações → Apps → ' +
  '(navegador ou app do painel) → Notificações; venda paga e lead também vibram. No iPhone, toca o som padrão de notificações do sistema.</small></p></div></section>';

export async function notificacoes(box, ctx) {
  let estado;
  try { estado = await ctx.servidor(API + '/estado'); }
  catch (e) {
    if (!ctx.ativo()) return;
    box.innerHTML = cabecalho('Notificações no celular') + empty({ icone: 'alert', titulo: 'Não foi possível falar com o servidor da loja', texto: esc(e.message) +
      (e.status ? '' : ' Confira se ADMIN_PANEL_ORIGIN está configurada no servidor da loja com o endereço deste painel.') });
    return;
  }
  const ok = suporta();
  const reg = ok ? await registrarServiceWorker() : null;
  const sub = reg && estado.chavePublica ? await inscricao(reg, estado.chavePublica, false).catch(() => null) : null;
  const meu = sub ? estado.aparelhos.find((a) => a.endpoint === sub.endpoint) : null;
  const permissao = ok ? Notification.permission : 'indisponivel';
  if (!ctx.ativo()) return;

  const pronto = estado.configurado && estado.migracao;
  const marcados = new Set(meu?.tipos ?? estado.tipos.map((t) => t.id));
  const recebeResumo = estado.tipos.some((t) => t.id === 'resumo');
  const avisos = [];
  if (!estado.configurado) avisos.push(['warning', 'Notificações desligadas no servidor: cadastre <span class="mono">VAPID_PUBLIC_KEY</span>, <span class="mono">VAPID_PRIVATE_KEY</span> e <span class="mono">VAPID_SUBJECT</span> nas variáveis de ambiente da loja (Vercel) e faça um novo deploy.' +
    (estado.motivo ? `<br><small><b>Motivo informado pelo servidor:</b> ${esc(estado.motivo)}</small>` : '')]);
  if (!estado.migracao) avisos.push(['warning', 'Rode <span class="mono">db/migrations/039_notificacoes_push.sql</span> no SQL Editor do Supabase para liberar as notificações.']);
  if (ok && ehIos() && !instalado()) avisos.push(['info', '<b>No iPhone, instale o painel antes:</b> no Safari, toque em Compartilhar → <b>Adicionar à Tela de Início</b>, abra o app <b>' + esc(nome) + '</b> pela tela inicial, entre e ative aqui (iOS 16.4 ou mais novo).']);
  else if (!ok) avisos.push(['warning', ehIos() ? 'No iPhone, abra este painel no Safari, toque em Compartilhar → <b>Adicionar à Tela de Início</b> e ative pelo app instalado (iOS 16.4 ou mais novo).' : 'Este navegador não recebe notificações push. Use o Chrome, Edge, Firefox ou Samsung Internet (no Android) ou o Safari instalado na tela de início (no iPhone).']);
  else if (!instalado() && /Android/.test(navigator.userAgent)) avisos.push(['info', 'Dica: instale o painel como app (menu ⋮ do navegador → <b>Instalar app</b> ou <b>Adicionar à tela inicial</b>) para abrir direto pelo ícone.']);
  if (permissao === 'denied') avisos.push(['danger', 'As notificações foram <b>bloqueadas</b> neste navegador. Libere em Configurações do site (ícone de cadeado ao lado do endereço → Notificações → Permitir) e volte aqui.']);

  box.innerHTML = cabecalho('Notificações no celular', 'Receba no celular, em tempo real, cada venda, pagamento gerado e lead, além de resumos do dia às 9h, 15h e 21h.') +
    avisos.map(([tom, t]) => `<div class="notice notice--${tom}">${icon(tom === 'info' ? 'info' : 'alert', 18)}<div>${t}</div></div>`).join('') +
    (pronto ? `<div class="grid-2"><section class="card"><div class="card-head"><h3>${icon('bell', 18)} Este aparelho</h3>${meu ? badge('Ativo', 'success') : badge('Desativado', 'neutral')}</div><div class="card-body">` +
      `<p class="muted"><small>${esc(nomeAparelho())}</small></p>` +
      `<form class="form" data-prefs><fieldset class="stack notif-tipos"><legend class="field-label">O que este aparelho recebe</legend>` +
      (estado.tipos.length ? estado.tipos.map((t) => `<label class="check"><input type="checkbox" name="tipos" value="${esc(t.id)}"${marcados.has(t.id) ? ' checked' : ''}> <span><b>${esc(t.titulo)}</b><br><small class="muted">${esc(t.descricao)}</small></span></label>`).join('')
        : '<p class="muted">Seu perfil não recebe avisos comerciais (só o teste).</p>') + '</fieldset>' +
      '<div class="row">' + (meu
        ? `<button class="btn btn--primary">${icon('check', 16)} Salvar preferências</button><button type="button" class="btn btn--secondary" data-teste>${icon('bell', 16)} Enviar teste</button><button type="button" class="btn btn--ghost" data-desativar>Desativar neste aparelho</button>`
        : `<button class="btn btn--primary"${ok && permissao !== 'denied' ? '' : ' disabled'}>${icon('bell', 16)} Ativar notificações neste aparelho</button>`) + '</div></form>' +
      (meu && recebeResumo ? `<hr><div class="row"><select class="select" data-turno aria-label="Qual resumo">${TURNOS.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select><button type="button" class="btn btn--secondary" data-resumo>${icon('chart', 16)} Receber o resumo agora</button></div>` +
        '<p class="muted"><small>Os resumos automáticos chegam às 9h (como foi ontem e a meta de hoje), 15h (parcial) e 21h (fechamento), horário de Brasília.</small></p>' : '') +
      '</div></section>' +
      `<section class="card"><div class="card-head"><h3>${icon('monitor', 18)} Seus aparelhos</h3></div><div class="card-body">` +
      (estado.aparelhos.length ? '<ul class="list-plain">' + estado.aparelhos.map((a) => `<li class="row" data-id="${esc(a.id)}"><span><b>${esc(a.aparelho || 'Aparelho')}</b>${sub && a.endpoint === sub.endpoint ? ' ' + badge('este', 'info') : ''}<br>` +
        `<small class="muted">${a.tipos.length} tipo(s) · ativado em ${esc(dataHora(a.criado))}${a.ultimoEnvio ? ' · último aviso ' + esc(dataHora(a.ultimoEnvio)) : ''}${a.falhas ? ` · ${a.falhas} falha(s) seguidas` : ''}</small></span>` +
        `<button type="button" class="btn btn--ghost btn--sm" data-remover="${esc(a.id)}" aria-label="Remover ${esc(a.aparelho || 'aparelho')}">${icon('trash', 15)}</button></li>`).join('') + '</ul>'
        : '<p class="muted">Nenhum aparelho ativado ainda. Abra este painel no celular e toque em "Ativar notificações".</p>') +
      '<p class="muted"><small>Cada admin ativa no próprio celular, entrando com a própria conta. Os avisos chegam mesmo com o painel fechado.</small></p></div></section></div>' +
      caixaSom() +
      `<section class="card"><div class="card-head"><h3>${icon('history', 18)} Últimas notificações</h3></div><div class="card-body">` +
      (estado.historico.length ? '<ul class="list-plain notif-hist">' + estado.historico.map((h) => `<li><b>${esc(h.titulo)}</b> <small class="muted">${esc(dataHora(h.criado))} · ${h.enviados} aparelho(s)${h.falhas ? ` · ${h.falhas} falha(s)` : ''}</small>` +
        `<p class="notif-corpo">${esc(h.corpo)}</p>${h.url ? `<a href="${esc(h.url)}" class="btn btn--ghost btn--sm">Abrir ${icon('chevron', 14)}</a>` : ''}</li>`).join('') + '</ul>'
        : '<p class="muted">Nenhuma notificação enviada ainda.</p>') + '</div></section>' : '');
  if (!pronto) return;

  const som = box.querySelector('[data-som]');
  som.onchange = () => { ligarSom(som.checked); toast(som.checked ? 'Som ligado neste aparelho.' : 'Som desligado neste aparelho.', 'info'); };
  for (const b of box.querySelectorAll('[data-ouvir]')) b.onclick = () => tocarSom(b.dataset.ouvir, { forcar: true });

  const form = box.querySelector('[data-prefs]');
  const tipos = () => [...form.querySelectorAll('input[name="tipos"]:checked')].map((i) => i.value);
  form.onsubmit = (e) => {
    e.preventDefault();
    carregando(form.querySelector('button.btn--primary'), async () => {
      try {
        if (meu) {
          await ctx.servidor(API + '/preferencias', { endpoint: meu.endpoint, tipos: tipos() });
          toast('Preferências salvas.', 'success');
        } else {
          const perm = await Notification.requestPermission();
          if (perm !== 'granted') { toast('Permita as notificações quando o navegador perguntar.', 'error'); ctx.recarregar(); return; }
          const r = reg || await registrarServiceWorker();
          if (!r) throw Error('Não foi possível preparar o aparelho para notificações.');
          await navigator.serviceWorker.ready;
          const nova = await inscricao(r, estado.chavePublica, true);
          await ctx.servidor(API + '/inscrever', { inscricao: nova.toJSON(), tipos: tipos(), aparelho: nomeAparelho() });
          await ctx.servidor(API + '/teste', { endpoint: nova.endpoint }).catch(() => null);
          toast('Notificações ativadas. Enviamos um teste para este aparelho.', 'success');
        }
        ctx.recarregar();
      } catch (err) { ctx.falha(err); }
    });
  };
  box.querySelector('[data-teste]')?.addEventListener('click', (e) => carregando(e.currentTarget, async () => {
    try { await ctx.servidor(API + '/teste', { endpoint: meu.endpoint }); toast('Teste enviado. Deve chegar em alguns segundos.', 'success'); }
    catch (err) { ctx.falha(err); }
  }));
  box.querySelector('[data-resumo]')?.addEventListener('click', (e) => carregando(e.currentTarget, async () => {
    try { await ctx.servidor(API + '/teste', { endpoint: meu.endpoint, resumo: box.querySelector('[data-turno]').value }); toast('Resumo enviado para este aparelho.', 'success'); }
    catch (err) { ctx.falha(err); }
  }));
  box.querySelector('[data-desativar]')?.addEventListener('click', (e) => carregando(e.currentTarget, async () => {
    try {
      await ctx.servidor(API + '/remover', { endpoint: meu.endpoint });
      await sub?.unsubscribe().catch(() => {});
      toast('Notificações desativadas neste aparelho.', 'info');
      ctx.recarregar();
    } catch (err) { ctx.falha(err); }
  }));
  for (const b of box.querySelectorAll('[data-remover]')) {
    b.onclick = async () => {
      if (!(await confirmar({ titulo: 'Remover este aparelho?', texto: 'Ele deixa de receber as notificações até ser ativado de novo.', ok: 'Remover', perigo: true }))) return;
      try {
        await ctx.servidor(API + '/remover', { id: b.dataset.remover });
        if (sub && estado.aparelhos.find((a) => a.id === b.dataset.remover)?.endpoint === sub.endpoint) await sub.unsubscribe().catch(() => {});
        toast('Aparelho removido.', 'info');
        ctx.recarregar();
      } catch (err) { ctx.falha(err); }
    };
  }
}
