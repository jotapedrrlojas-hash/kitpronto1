// Texto ÚNICO da regra de uma promoção (brinde ou desconto no carrinho). O mesmo arquivo é usado pelo painel
// (prévia "Como aparece na loja") e pela loja (home, página do produto e carrinho), para que a regra nunca seja
// descrita de dois jeitos. Sem dependências: roda no navegador e no Node.
//
// Campanha: { benefit: 'gift'|'percent'|'fixed', value, scope: 'all'|'department'|'category'|'collection'|'products',
//   scope_value, min_quantity, min_subtotal_cents, gift (nome curto do brinde, ex.: "a Society"), combo_label }

const ITEM = {
  chuteiras: ['chuteira', 'chuteiras'], bolas: ['bola', 'bolas'], bolsas: ['bolsa ou mochila', 'bolsas ou mochilas'],
  garrafas: ['garrafa', 'garrafas'], acessorios: ['acessório', 'acessórios'], camisas: ['camisa', 'camisas'],
};
const titulo = (s) => String(s ?? '').replace(/(^|[-\s])(\p{L})/gu, (_, a, b) => (a === '-' ? ' ' : a) + b.toUpperCase());

/** "2 chuteiras", "1 item participante", "2 itens da coleção Premium" (ou '' quando vale qualquer compra). */
function itens(c) {
  const n = Math.max(1, Number(c.min_quantity) || 1);
  if (c.scope === 'all') return n > 1 ? `${n} itens` : '';
  if (c.scope === 'department' && ITEM[c.scope_value]) return `${n} ${ITEM[c.scope_value][n === 1 ? 0 : 1]}`;
  const palavra = n === 1 ? 'item' : 'itens';
  if (c.scope === 'collection') return `${n} ${palavra} da coleção ${titulo(c.scope_value)}`;
  return `${n} ${palavra} ${n === 1 ? 'participante' : 'participantes'}`;
}

/** O prêmio: "ganhe a Society", "ganhe 10% de desconto", "ganhe R$ 30,00 de desconto". */
export function premio(c, brl) {
  if (c.benefit === 'gift') return 'ganhe ' + (c.gift || 'um brinde');
  return 'ganhe ' + (c.benefit === 'percent' ? `${c.value}% de desconto` : `${brl(c.value)} de desconto`);
}

/**
 * A regra em uma frase, sem ponto final:
 * "Na compra de 2 chuteiras participantes, a partir de R$ 300,00, ganhe a Society".
 */
export function textoRegra(c, brl) {
  const qtd = itens(c);
  const valor = Number(c.min_subtotal_cents) > 0 ? brl(Number(c.min_subtotal_cents)) : '';
  const combo = c.combo_label ? ` levando também ${c.combo_label}` : '';
  const ganho = premio(c, brl);
  if (qtd) return `Na compra de ${qtd}${valor ? `, a partir de ${valor}` : ''}${combo}, ${ganho}`;
  if (valor) return `Em compras a partir de ${valor}${combo}, ${ganho}`;
  if (combo) return `Na compra de qualquer item${combo}, ${ganho}`;
  return `${ganho.charAt(0).toUpperCase() + ganho.slice(1)} em qualquer compra`;
}

/**
 * Quanto falta no carrinho, a partir do aviso do banco (sports.campaign_eval → hints):
 * "Falta 1 item para ganhar a Society", "Faltam R$ 50,00 em produtos participantes para ganhar a Society".
 * Devolve '' quando nada falta.
 */
export function faltaTexto(h, brl) {
  const ganhar = h.benefit === 'gift' ? 'ganhar ' + (h.gift || 'o brinde') : 'liberar o desconto';
  const q = Number(h.missing_quantity) || 0, cents = Number(h.missing_cents) || 0;
  const partes = [q ? `${q} ${q === 1 ? 'item' : 'itens'}` : '', cents ? `${brl(cents)} em produtos participantes` : ''].filter(Boolean);
  if (h.missing_combo) partes.push(h.missing_combo);
  if (!partes.length) return '';
  const verbo = partes.length === 1 && q === 1 && !cents && !h.missing_combo ? 'Falta' : 'Faltam';
  if (h.missing_combo && partes.length === 1) return `Adicione ${h.missing_combo} para ${ganhar}`;
  return `${verbo} ${partes.join(' e ')} para ${ganhar}`;
}

/** Progresso de 0 a 100 até a meta (quantidade e valor mínimos; vale a meta mais distante). */
export function progresso(h) {
  const parte = (tem, meta) => (meta > 0 ? Math.min(1, Math.max(0, tem / meta)) : 1);
  const p = Math.min(parte(Number(h.quantity) || 0, Number(h.min_quantity) || 0), parte(Number(h.subtotal_cents) || 0, Number(h.min_subtotal_cents) || 0));
  return Math.round(p * 100);
}
