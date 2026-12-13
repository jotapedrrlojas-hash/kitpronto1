/**
 * Gera um par de chaves VAPID para as notificações push do painel.
 *
 *   node scripts/gerar-chaves-vapid.mjs
 *
 * Cadastre o resultado SOMENTE nas variáveis de ambiente da Vercel (projeto da loja): VAPID_PUBLIC_KEY,
 * VAPID_PRIVATE_KEY e VAPID_SUBJECT. Nunca grave a chave privada no repositório. Trocar as chaves desativa as
 * inscrições atuais: cada aparelho precisa abrir o painel e ativar de novo.
 */
import { generateVapidKeys } from '../server/web-push.mjs';

const { publicKey, privateKey } = generateVapidKeys();
console.log(`VAPID_PUBLIC_KEY=${publicKey}`);
console.log(`VAPID_PRIVATE_KEY=${privateKey}`);
console.log('VAPID_SUBJECT=mailto:SEU-EMAIL-DE-CONTATO');
