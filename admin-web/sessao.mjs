// Sessão do painel (Fase 1, item S6): renovação do token antes de expirar e tempo máximo parado.
// Funções puras, testadas em tests/sessao-painel.test.mjs; painel.js cuida do navegador.

/** Sem mexer no painel por este tempo, a sessão é encerrada (exceto com alterações não salvas na tela). */
export const INATIVIDADE_MS = 60 * 60_000;
/** Renova quando faltar menos que isto para o token vencer. */
export const RENOVAR_ANTES_MS = 2 * 60_000;

/** Monta a sessão guardada a partir da resposta do Supabase Auth (login ou renovação). */
export function criarSessao(data, agora = Date.now()) {
  const access = typeof data?.access_token === 'string' ? data.access_token : '';
  if (!access) throw Error('Resposta de login sem token.');
  const segundos = Number(data.expires_in);
  const expira = Number.isFinite(Number(data.expires_at)) && Number(data.expires_at) > 0
    ? Number(data.expires_at) * 1000
    : agora + (Number.isFinite(segundos) && segundos > 0 ? segundos * 1000 : 3600_000);
  return { access_token: access, refresh_token: typeof data.refresh_token === 'string' ? data.refresh_token : '', expira };
}

/** Lê o que está no sessionStorage. Aceita o formato antigo (só o token, texto puro). */
export function lerSessao(bruto) {
  if (!bruto) return null;
  try {
    const s = JSON.parse(bruto);
    if (s && typeof s.access_token === 'string' && s.access_token) return { access_token: s.access_token, refresh_token: String(s.refresh_token || ''), expira: Number(s.expira) || 0 };
  } catch {}
  return /^[\w-]+\.[\w-]+\.[\w-]+$/.test(bruto) ? { access_token: bruto, refresh_token: '', expira: 0 } : null;
}

/** true quando dá para renovar e o token está perto de vencer (ou já venceu). */
export const precisaRenovar = (s, agora = Date.now()) => Boolean(s?.refresh_token) && (!s.expira || s.expira - agora < RENOVAR_ANTES_MS);

/** true quando a sessão deve ser encerrada por inatividade. */
export const inativo = (ultimaAtividade, agora = Date.now(), sujo = false) => !sujo && agora - ultimaAtividade > INATIVIDADE_MS;

/** Nível do login lido do token: 'aal2' depois do código do app autenticador, senão 'aal1'. Só para a interface; o banco confere de verdade. */
export function aalDoToken(token) {
  try {
    const b = String(token).split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(b + '='.repeat((4 - (b.length % 4)) % 4)))?.aal === 'aal2' ? 'aal2' : 'aal1';
  } catch { return /\.aal2$/.test(String(token)) ? 'aal2' : 'aal1'; } // token do ambiente local
}

/** Lê o retorno do e-mail de recuperação (#access_token=...&type=recovery ou #error_code=...). */
export function lerRetornoEmail(hash) {
  const p = new URLSearchParams(String(hash || '').replace(/^#/, ''));
  if (p.get('type') === 'recovery' && /^[\w.-]{10,4000}$/.test(p.get('access_token') || '')) return { tipo: 'recuperacao', token: p.get('access_token') };
  if (p.get('error_code') || p.get('error')) return { tipo: 'erro', vencido: /expired|invalid/i.test(p.get('error_code') + ' ' + p.get('error_description')) };
  return null;
}

/** Mensagens do Supabase Auth em português (o texto original nunca aparece para a equipe). */
export function mensagemAuth(status, texto = '') {
  const m = String(texto);
  if (/invalid totp|invalid.*code|challenge.*expired/i.test(m)) return 'Código incorreto ou vencido. Confira se o horário do celular está automático e digite o código atual.';
  if (/aal2/i.test(m)) return 'Confirme o código do app autenticador antes desta ação.';
  if (/different from the old|same.*password/i.test(m)) return 'A senha nova precisa ser diferente da atual.';
  if (status === 422 && /password/i.test(m)) return 'Senha fraca: use pelo menos 10 caracteres, misturando letras e números.';
  if (status === 429) return 'Muitas tentativas seguidas. Aguarde alguns minutos e tente de novo.';
  if (status === 401 || status === 403) return 'Sessão expirada. Entre novamente.';
  return 'Não foi possível concluir agora. Tente de novo.';
}
