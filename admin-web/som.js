// Som das notificações com o painel aberto (venda paga, pagamento gerado, lead novo etc.).
// Os sons são sintetizados pelo navegador (Web Audio): nenhum arquivo, nada de terceiros, a CSP não muda.
// Com o painel fechado, quem toca é o celular, com o som de notificação do próprio sistema (ver sw.js).

/** Notas de cada tipo: [frequência em Hz, início em s, duração em s]. Tipos do servidor: notificacoes-painel.mjs. */
export const SONS = {
  // Venda paga: "plim-plim" alegre e subindo, o mais chamativo.
  venda: [[1318.5, 0, 0.18], [1760, 0.1, 0.32], [1318.5, 0.42, 0.18], [2093, 0.52, 0.5]],
  // Pagamento gerado (cliente finalizou e vai pagar): uma nota curta.
  pagamento: [[987.8, 0, 0.25]],
  // Lead novo: dois toques suaves.
  lead: [[784, 0, 0.2], [1046.5, 0.14, 0.35]],
  // Pagamento em revisão: dois toques graves (pede atenção).
  revisao: [[440, 0, 0.22], [440, 0.3, 0.22]],
  avaliacao: [[880, 0, 0.3]],
  trafego: [[523.3, 0, 0.2], [392, 0.18, 0.35]],
  resumo: [[659.3, 0, 0.2], [784, 0.15, 0.3]],
  teste: [[1046.5, 0, 0.2], [1318.5, 0.12, 0.35]],
};
/** Vibração no Android (o iPhone ignora): venda vibra mais. */
export const VIBRACAO = { venda: [200, 100, 200, 100, 400], lead: [150, 80, 150], revisao: [400, 150, 400] };

export const somDe = (tipo) => SONS[tipo] ?? SONS.teste;

const CHAVE = 'painel:som';
/** Ligado por padrão; a escolha fica neste aparelho. */
export function somLigado() {
  try { return localStorage.getItem(CHAVE) !== 'off'; } catch { return true; }
}
export function ligarSom(ligado) {
  try { localStorage.setItem(CHAVE, ligado ? 'on' : 'off'); } catch { /* modo privado: vale só nesta visita */ }
}

let ctx = null;
const Contexto = () => globalThis.AudioContext || globalThis.webkitAudioContext;
/**
 * O navegador só deixa tocar som depois de um toque ou clique na página. Chamado no primeiro toque do painel:
 * a partir daí os avisos que chegarem tocam mesmo sem novo clique.
 */
export function destravarSom() {
  const C = Contexto();
  if (!C) return;
  ctx ??= new C();
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
}

/** Toca o som do tipo (ignora se o som estiver desligado, salvo `forcar`, usado pelo botão "Ouvir"). */
export function tocarSom(tipo, { forcar = false } = {}) {
  if (!forcar && !somLigado()) return false;
  destravarSom();
  if (!ctx) return false;
  if (ctx.state !== 'running') {
    // Ainda sem toque na página: tenta retomar; se o navegador não deixar, o aviso aparece sem som.
    ctx.resume().then(() => { if (ctx.state === 'running') tocarNotas(tipo); }).catch(() => {});
    return false;
  }
  tocarNotas(tipo);
  return true;
}

function tocarNotas(tipo) {
  const t0 = ctx.currentTime + 0.02;
  const saida = ctx.createGain();
  saida.gain.value = 0.25;
  saida.connect(ctx.destination);
  for (const [freq, inicio, dur] of somDe(tipo)) {
    const osc = ctx.createOscillator(), env = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.value = freq;
    // Ataque rápido e queda suave, como um sino.
    env.gain.setValueAtTime(0.0001, t0 + inicio);
    env.gain.exponentialRampToValueAtTime(1, t0 + inicio + 0.012);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + inicio + dur);
    osc.connect(env).connect(saida);
    osc.start(t0 + inicio);
    osc.stop(t0 + inicio + dur + 0.05);
  }
}
