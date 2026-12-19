/**
 * Gmail (só envio): OAuth 2.0 de servidor web com o escopo gmail.send e envio por users.messages.send.
 * Com este escopo a loja NÃO lê a caixa de entrada nem o perfil da conta.
 *
 * Documentação: developers.google.com/identity/protocols/oauth2/web-server,
 * developers.google.com/workspace/gmail/api/guides/sending e .../guides/handle-errors.
 *
 * Segredos: GMAIL_OAUTH_CLIENT_ID e GMAIL_OAUTH_CLIENT_SECRET ficam só na Vercel. O token de atualização vai para o banco
 * cifrado (AES-256-GCM) com uma chave derivada do client secret: se o secret for trocado, basta conectar de novo.
 * Nenhum erro daqui leva token, código ou resposta do Google para o log ou para o painel.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

import { site } from './store-config.mjs';

const EMAIL = /^[a-z0-9._%+-]{1,64}@[a-z0-9.-]{1,180}\.[a-z]{2,24}$/i;
/** Conta Gmail que envia (GMAIL_REMETENTE): a mesma que autoriza o OAuth. Sem ela, a recuperação por e-mail fica desligada. */
export const remetenteDe = (env = process.env) => { const v = String(env.GMAIL_REMETENTE ?? '').trim().toLowerCase(); return EMAIL.test(v) ? v : ''; };
export const GMAIL_REMETENTE = remetenteDe();
export const GMAIL_ESCOPO = 'https://www.googleapis.com/auth/gmail.send';
const AUTORIZAR = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN = 'https://oauth2.googleapis.com/token';
const REVOGAR = 'https://oauth2.googleapis.com/revoke';
const ENVIAR = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';

/** { clientId, clientSecret } ou { faltam: [nomes das variáveis] } (sem valores). */
export function gmailConfig(env = process.env) {
  const clientId = env.GMAIL_OAUTH_CLIENT_ID?.trim() ?? '';
  const clientSecret = env.GMAIL_OAUTH_CLIENT_SECRET?.trim() ?? '';
  const faltam = [];
  if (!/^[\w.-]+\.apps\.googleusercontent\.com$/.test(clientId)) faltam.push('GMAIL_OAUTH_CLIENT_ID');
  if (clientSecret.length < 16) faltam.push('GMAIL_OAUTH_CLIENT_SECRET');
  if (!remetenteDe(env)) faltam.push('GMAIL_REMETENTE');
  return faltam.length ? { faltam } : { clientId, clientSecret };
}

/** codigo: curto e sem dados. resultado: 'falhou' (com certeza não saiu) ou 'incerto'. parar: não adianta tentar os próximos. */
export class ErroGmail extends Error {
  constructor(codigo, { resultado = 'falhou', parar = false } = {}) {
    super(codigo);
    this.codigo = codigo; this.resultado = resultado; this.parar = parar;
  }
}

const ascii = (s) => /^[\x20-\x7e]*$/.test(s);
/** Cabeçalho com acentos (RFC 2047), em pedaços de até 75 caracteres. Quebras de linha nunca passam. */
export function cabecalhoMime(valor) {
  const texto = String(valor).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  if (ascii(texto) && !texto.includes('=?')) return texto;
  const partes = [];
  let atual = '';
  for (const ch of texto) {
    if (Buffer.byteLength(atual + ch) > 42) { partes.push(atual); atual = ''; }
    atual += ch;
  }
  if (atual) partes.push(atual);
  return partes.map((p) => `=?UTF-8?B?${Buffer.from(p).toString('base64')}?=`).join('\r\n ');
}
const b64linhas = (s) => Buffer.from(s, 'utf8').toString('base64').replace(/.{76}(?=.)/g, '$&\r\n');

/** Mensagem MIME com UM destinatário, texto + HTML e descadastro de um clique (RFC 8058). */
export function montarMime({ para, assunto, texto, html, linkDescadastro, de = GMAIL_REMETENTE, nome = site.name }) {
  // Sem vírgula, espaço, aspas ou <>: um endereço só, sem chance de virar dois destinatários.
  if (!/^[a-z0-9._%+-]{1,64}@[a-z0-9.-]{1,180}\.[a-z]{2,24}$/i.test(para ?? '')) throw new ErroGmail('DESTINATARIO_INVALIDO');
  if (!/^https?:\/\/[^\s<>]+$/.test(linkDescadastro ?? '')) throw new ErroGmail('SEM_DESCADASTRO');
  const limite = 'sc_' + randomBytes(12).toString('hex');
  const parte = (tipo, corpo) => `--${limite}\r\nContent-Type: ${tipo}; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64linhas(corpo)}\r\n`;
  return [
    `From: ${cabecalhoMime(nome)} <${de}>`, `To: ${para}`, `Subject: ${cabecalhoMime(assunto)}`,
    `List-Unsubscribe: <${linkDescadastro}>`, 'List-Unsubscribe-Post: List-Unsubscribe=One-Click',
    'MIME-Version: 1.0', `Content-Type: multipart/alternative; boundary="${limite}"`, '',
    parte('text/plain', texto) + parte('text/html', html) + `--${limite}--`, '',
  ].join('\r\n');
}

/** redirectUri: precisa ser idêntico ao cadastrado no Google Cloud. fetchImpl: falso nos testes. */
export function createGmail({ clientId, clientSecret, redirectUri, fetchImpl = fetch, tempoMs = 8000 }) {
  const chave = Buffer.from(hkdfSync('sha256', clientSecret, 'kitpronto', 'gmail:token:v1', 32));
  const post = (url, campos) => fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(campos).toString(), redirect: 'error', signal: AbortSignal.timeout(tempoMs) });

  async function pedirToken(campos) {
    let r; let corpo;
    try {
      r = await post(TOKEN, { client_id: clientId, client_secret: clientSecret, ...campos });
      corpo = await r.json().catch(() => null);
    } catch { throw new ErroGmail('GOOGLE_SEM_RESPOSTA', { parar: true }); }
    if (r.ok && corpo?.access_token) return corpo;
    const erro = corpo?.error;
    if (erro === 'invalid_grant') throw new ErroGmail('AUTORIZACAO_EXPIRADA', { parar: true });
    if (['invalid_client', 'deleted_client', 'unauthorized_client'].includes(erro)) throw new ErroGmail('CLIENTE_INVALIDO', { parar: true });
    if (erro === 'redirect_uri_mismatch') throw new ErroGmail('REDIRECIONAMENTO_DIFERENTE', { parar: true });
    throw new ErroGmail('GOOGLE_RECUSOU', { parar: true });
  }

  const api = {
    redirectUri,
    urlAutorizacao(estado) {
      const u = new URL(AUTORIZAR);
      u.search = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: GMAIL_ESCOPO,
        access_type: 'offline', prompt: 'consent', login_hint: GMAIL_REMETENTE, state: estado }).toString();
      return u.toString();
    },
    /** Troca o código pelo token de atualização. Recusa (e revoga) se o Google conceder algo diferente de só gmail.send. */
    async trocarCodigo(code) {
      const t = await pedirToken({ grant_type: 'authorization_code', code, redirect_uri: redirectUri });
      if (String(t.scope ?? '').trim() !== GMAIL_ESCOPO) {
        await api.revogar(t.refresh_token || t.access_token);
        throw new ErroGmail('ESCOPO_DIFERENTE', { parar: true });
      }
      if (!t.refresh_token) throw new ErroGmail('SEM_TOKEN_DE_ATUALIZACAO', { parar: true });
      return t.refresh_token;
    },
    async acesso(refreshToken) { return (await pedirToken({ grant_type: 'refresh_token', refresh_token: refreshToken })).access_token; },
    async revogar(token) { try { return (await post(REVOGAR, { token })).ok; } catch { return false; } },
    cifrar(token) {
      const iv = randomBytes(12);
      const c = createCipheriv('aes-256-gcm', chave, iv);
      const corpo = Buffer.concat([c.update(token, 'utf8'), c.final()]);
      return Buffer.concat([iv, c.getAuthTag(), corpo]).toString('base64');
    },
    decifrar(texto) {
      try {
        const b = Buffer.from(texto, 'base64');
        const d = createDecipheriv('aes-256-gcm', chave, b.subarray(0, 12), { authTagLength: 16 });
        d.setAuthTag(b.subarray(12, 28));
        return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
      } catch { throw new ErroGmail('AUTORIZACAO_EXPIRADA', { parar: true }); } // client secret trocado: conectar de novo
    },
    /** Envia UMA mensagem. Devolve o ID do Gmail ou lança ErroGmail. Nunca repete sozinho. */
    async enviar(accessToken, mime) {
      let r;
      try {
        r = await fetchImpl(ENVIAR, { method: 'POST', headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
          body: JSON.stringify({ raw: Buffer.from(mime, 'utf8').toString('base64url') }), redirect: 'error', signal: AbortSignal.timeout(tempoMs) });
      } catch { throw new ErroGmail('SEM_RESPOSTA', { resultado: 'incerto' }); } // pode ter saído: não reenviar
      if (r.ok) {
        const j = await r.json().catch(() => null);
        return String(j?.id ?? '').slice(0, 100) || null;
      }
      if (r.status >= 500) throw new ErroGmail('GMAIL_' + r.status, { resultado: 'incerto' });
      if (r.status === 401) throw new ErroGmail('AUTORIZACAO_EXPIRADA', { parar: true });
      if (r.status === 429) throw new ErroGmail('LIMITE_DO_GMAIL', { parar: true });
      if (r.status === 403) {
        const motivo = (await r.json().catch(() => null))?.error?.errors?.[0]?.reason;
        throw new ErroGmail(/limitExceeded$/i.test(motivo ?? '') ? 'LIMITE_DO_GMAIL' : 'SEM_PERMISSAO', { parar: true });
      }
      throw new ErroGmail('RECUSADO_' + r.status);
    },
  };
  return api;
}
