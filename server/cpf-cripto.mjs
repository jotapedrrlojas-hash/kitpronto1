/**
 * CPF criptografado (LGPD): AES-256-GCM com a chave CPF_ENCRYPTION_KEY, que fica só na Vercel.
 * O banco guarda apenas o texto cifrado (order_private_details.cpf_ciphertext); sem a chave, ninguém lê o CPF
 * nem pelo SQL Editor. Formato: [versão 1][iv 12 bytes][tag 16 bytes][cifrado].
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

const VERSAO = 1;

/** Chave a partir do ambiente. null = CPF não é gravado (a compra segue normalmente). */
export function cpfKey(env = process.env) {
  const s = String(env.CPF_ENCRYPTION_KEY ?? '');
  if (!s) return null;
  if (s.length < 32) return { error: 'CPF_ENCRYPTION_KEY precisa de 32+ caracteres' };
  return createHash('sha256').update('kitpronto:cpf:' + s).digest();
}

export const chaveValida = (key) => Buffer.isBuffer(key) && key.length === 32;

export function encryptCpf(cpf, key) {
  const d = String(cpf ?? '').replace(/\D/g, '');
  if (d.length !== 11 || !chaveValida(key)) return null;
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const corpo = Buffer.concat([c.update(d, 'utf8'), c.final()]);
  return Buffer.concat([Buffer.from([VERSAO]), iv, c.getAuthTag(), corpo]);
}

/** Devolve os 11 dígitos ou lança erro (chave errada ou dado corrompido). */
export function decryptCpf(buf, key) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf ?? []);
  if (b.length < 30 || b[0] !== VERSAO || !chaveValida(key)) throw Error('CPF_ILEGIVEL');
  const d = createDecipheriv('aes-256-gcm', key, b.subarray(1, 13));
  d.setAuthTag(b.subarray(13, 29));
  const cpf = Buffer.concat([d.update(b.subarray(29)), d.final()]).toString('utf8');
  if (!/^\d{11}$/.test(cpf)) throw Error('CPF_ILEGIVEL');
  return cpf;
}

export const formatarCpf = (d) => String(d).replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4');
