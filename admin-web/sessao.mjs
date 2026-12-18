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
