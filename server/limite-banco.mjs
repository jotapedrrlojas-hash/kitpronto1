/**
 * Limite de tentativas compartilhado entre as instâncias da Vercel (Fase 1, item S5).
 *
 * O express-rate-limit guarda a contagem na memória de cada instância serverless: com várias instâncias,
 * o limite real fica multiplicado. Aqui a contagem vai para sports.rate_limits (migração 047).
 * - A chave é guardada como hash (SHA-256): nenhum IP fica gravado no banco (LGPD).
 * - Se o banco estiver lento ou fora (ou a migração ainda não rodou), cai na memória da instância,
 *   como antes: o limite nunca derruba a loja.
 */
import { createHash } from 'node:crypto';
import { rateLimit, MemoryStore } from 'express-rate-limit';

let banco = null;
let indisponivelAte = 0;
const ESPERA_MS = 60_000; // depois de uma falha, fica 1 min só na memória antes de tentar o banco de novo
const TEMPO_MAX_MS = 1500;

/** Liga o limite no banco (chamar uma vez, com o pool do pg). Sem chamar, tudo fica na memória. */
export function configurarLimiteBanco(db) { banco = db; indisponivelAte = 0; }

const comTempo = (p) => Promise.race([p, new Promise((_, nao) => setTimeout(() => nao(Object.assign(Error('tempo'), { code: 'LIMITE_TEMPO' })), TEMPO_MAX_MS).unref?.())]);

export class BancoStore {
  constructor(nome, { log = console.error } = {}) {
    if (!/^[a-z0-9-]{2,40}$/.test(nome)) throw Error('nome de limite inválido');
    this.nome = nome;
    this.log = log;
    this.memoria = new MemoryStore();
    this.localKeys = false;
  }
  init(options) { this.windowMs = options.windowMs; this.memoria.init(options); }
  chave(key) { return createHash('sha256').update(this.nome + '|' + key).digest('hex').slice(0, 40); }
  disponivel() { return banco && Date.now() >= indisponivelAte; }
  falhou(error) {
    indisponivelAte = Date.now() + ESPERA_MS;
    this.log('limite.banco', /^[A-Z0-9_]{1,40}$/.test(error?.code ?? '') ? error.code : 'SEM_CODIGO');
  }
  async increment(key) {
    if (this.disponivel()) {
      try {
        const { rows: [r] } = await comTempo(banco.query(
          `INSERT INTO sports.rate_limits AS l (chave, hits, reset_em) VALUES ($1, 1, now() + make_interval(secs => $2::double precision / 1000))
           ON CONFLICT (chave) DO UPDATE SET
             hits = CASE WHEN l.reset_em <= now() THEN 1 ELSE l.hits + 1 END,
             reset_em = CASE WHEN l.reset_em <= now() THEN excluded.reset_em ELSE l.reset_em END
           RETURNING hits, reset_em`, [this.chave(key), this.windowMs]));
        // Limpeza ocasional dos registros vencidos (sem atrasar a resposta).
        if (Math.random() < 0.01) banco.query('DELETE FROM sports.rate_limits WHERE reset_em < now() - interval \'1 hour\'').catch(() => {});
        return { totalHits: Number(r.hits), resetTime: new Date(r.reset_em) };
      } catch (error) { this.falhou(error); }
    }
    return this.memoria.increment(key);
  }
  async decrement(key) {
    if (this.disponivel()) {
      try { await comTempo(banco.query('UPDATE sports.rate_limits SET hits = greatest(hits - 1, 0) WHERE chave = $1', [this.chave(key)])); return; }
      catch (error) { this.falhou(error); }
    }
    return this.memoria.decrement(key);
  }
  async resetKey(key) {
    await this.memoria.resetKey(key);
    if (this.disponivel()) {
      try { await comTempo(banco.query('DELETE FROM sports.rate_limits WHERE chave = $1', [this.chave(key)])); }
      catch (error) { this.falhou(error); }
    }
  }
}

/** Igual ao rateLimit(), mas com a contagem no banco. `nome` separa os contadores (ex.: 'login-admin'). */
export const limitar = (nome, opcoes) => rateLimit({ ...opcoes, store: new BancoStore(nome) });
