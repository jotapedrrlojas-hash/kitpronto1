/**
 * Web Push (padrão aberto, sem dependência externa): o que o pacote "web-push" faria, com node:crypto.
 *
 *  - RFC 8291: criptografia do conteúdo (ECDH P-256 + HKDF-SHA-256 + AES-128-GCM, "Content-Encoding: aes128gcm").
 *  - RFC 8292: identificação do servidor (VAPID, JWT ES256 no cabeçalho "Authorization: vapid t=…, k=…").
 *  - RFC 8030: envio por POST ao endpoint do serviço de push do navegador (Google, Apple, Mozilla, Microsoft).
 *
 * Chaves (SOMENTE nas variáveis de ambiente da Vercel; gere com `node scripts/gerar-chaves-vapid.mjs`):
 *   VAPID_PUBLIC_KEY  — ponto público P-256 não comprimido (65 bytes) em base64url (vai também para o navegador)
 *   VAPID_PRIVATE_KEY — escalar privado (32 bytes) em base64url (nunca sai do servidor)
 *   VAPID_SUBJECT     — contato do remetente: mailto:… ou https://… (exigido pelos serviços de push)
 */
import { createECDH, createPrivateKey, createPublicKey, createCipheriv, hkdfSync, randomBytes, sign } from 'node:crypto';

export class WebPushError extends Error {
  constructor(message, code) { super(message); this.name = 'WebPushError'; this.code = code; }
}

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const fromB64u = (s) => Buffer.from(String(s ?? ''), 'base64url');

/**
 * Serviços de push aceitos. O endpoint vem do navegador do admin: sem esta lista, o servidor poderia ser usado
 * para fazer requisições a endereços internos (SSRF).
 */
const HOSTS = [/^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /^([a-z0-9-]+\.)*push\.apple\.com$/,
  /^([a-z0-9-]+\.)*push\.services\.mozilla\.com$/, /^([a-z0-9-]+\.)*notify\.windows\.com$/];

/** Valida uma inscrição vinda do navegador (PushSubscription.toJSON()). Retorna { endpoint, p256dh, auth } ou null. */
export function parseSubscription(sub) {
  if (!sub || typeof sub !== 'object') return null;
  const endpoint = String(sub.endpoint ?? '');
  if (endpoint.length > 1000) return null;
  let url;
  try { url = new URL(endpoint); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !HOSTS.some((h) => h.test(url.hostname))) return null;
  const p256dh = String(sub.keys?.p256dh ?? ''), auth = String(sub.keys?.auth ?? '');
  if (!/^[A-Za-z0-9_-]{80,100}={0,2}$/.test(p256dh) || !/^[A-Za-z0-9_-]{16,32}={0,2}$/.test(auth)) return null;
  const pub = fromB64u(p256dh), sec = fromB64u(auth);
  if (pub.length !== 65 || pub[0] !== 4 || sec.length !== 16) return null;
  try { createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33)) }, format: 'jwk' }); } catch { return null; }
  return { endpoint: url.href, p256dh: b64u(pub), auth: b64u(sec) };
}

/** Lê e confere as chaves VAPID. null = não configurado; { error } = configurado errado. */
export function vapidConfig(env = process.env) {
  const publicKey = String(env.VAPID_PUBLIC_KEY ?? '').trim();
  const privateKey = String(env.VAPID_PRIVATE_KEY ?? '').trim();
  const subject = String(env.VAPID_SUBJECT ?? '').trim();
  if (!publicKey && !privateKey && !subject) return null;
  if (!publicKey || !privateKey || !subject) {
    const faltam = [['VAPID_PUBLIC_KEY', publicKey], ['VAPID_PRIVATE_KEY', privateKey], ['VAPID_SUBJECT', subject]].filter(([, v]) => !v).map(([k]) => k);
    return { error: `Notificações push: falta ${faltam.join(' e ')} neste deploy.` };
  }
  if (!/^(mailto:[^@\s]+@[^@\s]+|https:\/\/\S+)$/.test(subject)) return { error: 'VAPID_SUBJECT precisa ser mailto:email@dominio ou https://endereço.' };
  const pub = fromB64u(publicKey), d = fromB64u(privateKey);
  if (pub.length !== 65 || pub[0] !== 4 || d.length !== 32) return { error: 'VAPID_PUBLIC_KEY/VAPID_PRIVATE_KEY inválidas (gere com scripts/gerar-chaves-vapid.mjs).' };
  let key;
  try {
    key = createPrivateKey({ key: { kty: 'EC', crv: 'P-256', d: b64u(d), x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33)) }, format: 'jwk' });
    // A chave pública precisa ser a do par: recalcula a pública a partir da privada.
    const ecdh = createECDH('prime256v1'); ecdh.setPrivateKey(d);
    if (!ecdh.getPublicKey().equals(pub)) throw new Error('par');
  } catch { return { error: 'VAPID_PUBLIC_KEY e VAPID_PRIVATE_KEY não formam um par válido.' }; }
  return { publicKey: b64u(pub), key, subject };
}

/** Gera um par de chaves VAPID novo (base64url). */
export function generateVapidKeys() {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const d = ecdh.getPrivateKey();
  return { publicKey: b64u(ecdh.getPublicKey()), privateKey: b64u(Buffer.concat([Buffer.alloc(32 - d.length), d])) };
}

/** JWT VAPID (ES256) para a origem do serviço de push, válido por 12 h. */
export function vapidJwt({ key, subject }, audience, nowSec = Math.floor(Date.now() / 1000)) {
  const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const body = b64u(JSON.stringify({ aud: audience, exp: nowSec + 12 * 3600, sub: subject }));
  const sig = sign('sha256', Buffer.from(head + '.' + body), { key, dsaEncoding: 'ieee-p1363' });
  return head + '.' + body + '.' + b64u(sig);
}

/**
 * Criptografa o conteúdo para uma inscrição (RFC 8291, um único registro).
 * `local` (par ECDH do servidor) e `salt` só são passados nos testes.
 */
export function encryptPayload({ p256dh, auth }, payload, { local = null, salt = randomBytes(16) } = {}) {
  const uaPublic = fromB64u(p256dh), authSecret = fromB64u(auth);
  const plain = Buffer.from(payload);
  if (plain.length > 3800) throw new WebPushError('Conteúdo grande demais para uma notificação.', 'PAYLOAD_TOO_LARGE');
  const ecdh = local ?? createECDH('prime256v1');
  if (!local) ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);
  const ikm = Buffer.from(hkdfSync('sha256', shared, authSecret, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]), 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  // 0x02 = delimitador do último (e único) registro, sem preenchimento.
  const body = Buffer.concat([cipher.update(Buffer.concat([plain, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const rs = Buffer.alloc(4); rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, body]);
}

/**
 * Cliente de envio. send(inscricao, objeto) → { ok, status, expirada }.
 * expirada = o serviço disse que a inscrição não existe mais (404/410): apague-a.
 */
export function createWebPush({ vapid, fetchImpl = fetch, timeoutMs = 8000 }) {
  if (!vapid?.key) throw new WebPushError('VAPID não configurado.', 'NO_VAPID');
  return {
    publicKey: vapid.publicKey,
    async send(sub, message, { ttl = 24 * 3600, urgency = 'normal', topic = null } = {}) {
      const s = parseSubscription({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } });
      if (!s) return { ok: false, status: 0, expirada: true };
      const body = encryptPayload(s, JSON.stringify(message));
      const headers = {
        TTL: String(ttl), Urgency: urgency, 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream',
        Authorization: `vapid t=${vapidJwt(vapid, new URL(s.endpoint).origin)}, k=${vapid.publicKey}`,
      };
      if (topic && /^[A-Za-z0-9_-]{1,32}$/.test(topic)) headers.Topic = topic;
      let res;
      try { res = await fetchImpl(s.endpoint, { method: 'POST', headers, body, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) }); }
      catch { return { ok: false, status: 0, expirada: false }; }
      return { ok: res.status >= 200 && res.status < 300, status: res.status, expirada: res.status === 404 || res.status === 410 };
    },
  };
}
