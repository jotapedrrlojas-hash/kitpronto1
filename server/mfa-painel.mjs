/**
 * 2FA do painel no servidor da loja (Fase 2, migração 049).
 * O banco já barra o painel sem 2FA (db_pre_request); aqui as rotas /api/painel/* e o /admin da loja fazem o mesmo.
 * A assinatura do token é conferida antes pelo Supabase Auth (getUser); só então o nível (aal) do token é lido.
 */
const CACHE_MS = 30_000;

/** 'aal2' quando o token já passou pelo código do app autenticador; senão 'aal1'. */
export function aalDoToken(token) {
  try {
    const payload = JSON.parse(Buffer.from(String(token).split('.')[1] ?? '', 'base64url').toString('utf8'));
    return payload?.aal === 'aal2' ? 'aal2' : 'aal1';
  } catch { return 'aal1'; }
}

/** Devolve mfaPendente(subject, token): true quando o perfil exige 2FA e o token ainda é aal1. */
export function criarChecagemMfa(db, { agora = () => Date.now() } = {}) {
  let cache = { em: -Infinity, perfis: [] };
  async function perfisExigidos() {
    if (agora() - cache.em < CACHE_MS) return cache.perfis;
    try {
      const { rows: [r] } = await db.query('SELECT exigir_2fa_perfis FROM sports.seguranca_config WHERE singleton');
      cache = { em: agora(), perfis: r?.exigir_2fa_perfis ?? [] };
    } catch (error) {
      if (error?.code !== '42P01') throw error; // falha do banco: não libera (a rota responde erro)
      cache = { em: agora(), perfis: [] }; // migração 049 ainda não aplicada: nada a exigir
    }
    return cache.perfis;
  }
  return async function mfaPendente(subject, token) {
    if (aalDoToken(token) === 'aal2') return false;
    const perfis = await perfisExigidos();
    if (!perfis.length) return false;
    const { rows: [a] } = await db.query('SELECT role::text AS role FROM sports.admins WHERE subject_id = $1 AND active', [subject]);
    return Boolean(a && perfis.includes(a.role));
  };
}

/** Envolve auth.getUser: com 2FA pendente responde como sessão sem acesso (403), sem chegar às rotas. */
export const getUserComMfa = (getUser, mfaPendente) => async (token) => {
  const r = await getUser(token);
  if (r?.error || !r?.data?.user?.id) return r;
  if (await mfaPendente(r.data.user.id, token)) {
    return { data: { user: null }, error: Object.assign(new Error('MFA_NECESSARIO'), { status: 403, code: 'MFA_NECESSARIO' }) };
  }
  return r;
};
