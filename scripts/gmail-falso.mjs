/**
 * Google e Gmail FALSOS para os testes e o ambiente local: nenhuma chamada sai do computador.
 * Responde como oauth2.googleapis.com (token e revogação) e gmail.googleapis.com (messages.send) e guarda as mensagens.
 *
 * estado.proximo = 400 | 401 | 403 | 429 | 500 | 'queda'  → o próximo envio falha assim.
 * estado.refresh = 'invalid_grant'                        → a autorização venceu.
 * No ambiente local, destinatário com "falha" recebe 400 e com "incerto" fica sem resposta.
 */
export function createGmailFalso() {
  const estado = { mensagens: [], chamadas: [], proximo: null, refresh: null, escopo: 'https://www.googleapis.com/auth/gmail.send', revogados: [] };
  const json = (status, corpo) => ({ ok: status < 300, status, json: async () => corpo });
  async function fetchImpl(url, opcoes = {}) {
    const u = new URL(url);
    estado.chamadas.push(u.host + u.pathname);
    if (u.href === 'https://oauth2.googleapis.com/token') {
      const p = new URLSearchParams(opcoes.body);
      if (p.get('grant_type') === 'authorization_code') {
        if (p.get('code') === 'codigo-ruim') return json(400, { error: 'invalid_grant' });
        return json(200, { access_token: 'acesso-falso', refresh_token: 'refresh-falso-123', expires_in: 3599, scope: estado.escopo, token_type: 'Bearer' });
      }
      if (estado.refresh) return json(400, { error: estado.refresh });
      return p.get('refresh_token') === 'refresh-falso-123' ? json(200, { access_token: 'acesso-falso', expires_in: 3599, scope: estado.escopo, token_type: 'Bearer' }) : json(400, { error: 'invalid_grant' });
    }
    if (u.href === 'https://oauth2.googleapis.com/revoke') { estado.revogados.push(new URLSearchParams(opcoes.body).get('token')); return json(200, {}); }
    if (u.href === 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send') {
      if (opcoes.headers?.Authorization !== 'Bearer acesso-falso') return json(401, {});
      const mime = Buffer.from(JSON.parse(opcoes.body).raw, 'base64url').toString('utf8');
      const para = /^To: (.*)$/m.exec(mime)?.[1].trim() ?? '';
      const falha = estado.proximo ?? (para.includes('falha') ? 400 : para.includes('incerto') ? 'queda' : null);
      estado.proximo = null;
      if (falha === 'queda') throw new TypeError('fetch failed');
      if (falha) return json(falha, { error: { code: falha, errors: [{ reason: falha === 403 ? 'userRateLimitExceeded' : 'erro' }] } });
      const id = 'msg' + String(estado.mensagens.length + 1).padStart(6, '0');
      estado.mensagens.push({ id, para, mime, ...lerMime(mime) });
      return json(200, { id, threadId: id, labelIds: ['SENT'] });
    }
    throw new Error('Gmail falso: chamada inesperada para ' + u.host);
  }
  return { estado, fetchImpl };
}

/** Lê o que os testes e a página local precisam: assunto, texto, HTML e cabeçalhos. */
export function lerMime(mime) {
  const corte = mime.indexOf('\r\n\r\n');
  const cabecalhos = mime.slice(0, corte).replace(/\r\n[ \t]+/g, ' ');
  const pega = (nome) => new RegExp(`^${nome}: (.*)$`, 'mi').exec(cabecalhos)?.[1].trim() ?? '';
  const palavras = (v) => v.replace(/=\?UTF-8\?B\?([^?]+)\?=\s*/g, (_, b) => Buffer.from(b, 'base64').toString('utf8'));
  const parte = (tipo) => { const m = new RegExp(`Content-Type: ${tipo};[^]*?\\r\\n\\r\\n([A-Za-z0-9+/=\\r\\n]+?)\\r\\n--`).exec(mime); return m ? Buffer.from(m[1], 'base64').toString('utf8') : ''; };
  return { assunto: palavras(pega('Subject')), de: pega('From'), listUnsubscribe: pega('List-Unsubscribe'), listUnsubscribePost: pega('List-Unsubscribe-Post'), texto: parte('text/plain'), html: parte('text/html') };
}
