// Memória curta do painel (só enquanto a aba está aberta; some ao sair da conta). Nada vai para o disco.
// Serve para a tela responder na hora com o último resultado e conferir no banco em seguida.

/**
 * buscar(chave, fn, { maxIdade }): devolve o guardado se tiver até maxIdade ms; senão chama fn(signal).
 * Duas buscas da mesma chave ao mesmo tempo viram uma só. Falha não é guardada.
 */
export function criarCache({ agora = Date.now, limite = 30 } = {}) {
  let itens = new Map(), voos = new Map();
  const guardar = (chave, dado) => {
    itens.delete(chave); itens.set(chave, { dado, em: agora() });
    while (itens.size > limite) itens.delete(itens.keys().next().value);
  };
  return {
    ler: (chave) => itens.get(chave) ?? null,
    idade: (chave) => (itens.has(chave) ? agora() - itens.get(chave).em : Infinity),
    buscar(chave, fn, { maxIdade = 0 } = {}) {
      if (itens.has(chave) && agora() - itens.get(chave).em <= maxIdade) return Promise.resolve(itens.get(chave).dado);
      if (voos.has(chave)) return voos.get(chave).promessa;
      const ctrl = new AbortController(), voo = {};
      voos.set(chave, voo);
      voo.ctrl = ctrl;
      voo.promessa = (async () => {
        try {
          const dado = await fn(ctrl.signal);
          if (voos.get(chave) === voo) guardar(chave, dado);  // cancelada ou sessão encerrada: não guarda
          return dado;
        } finally { if (voos.get(chave) === voo) voos.delete(chave); }
      })();
      return voo.promessa;
    },
    /** Cancela as buscas em andamento, menos a da chave pedida. */
    cancelar(menos = null) {
      for (const [chave, voo] of [...voos]) if (chave !== menos) { voos.delete(chave); voo.ctrl.abort(); }
    },
    limpar() { this.cancelar(); itens = new Map(); },
  };
}
