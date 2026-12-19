/**
 * Séries escolares: a variação dos kits (a mesma lista da migração 063, em sports.tamanhos_da_categoria e
 * sports.ordem_serie). Guardadas em variants.size_label; complementos (etiquetas etc.) usam "Único".
 */
export const SERIES = Object.freeze(['Educação Infantil', '1º ao 5º ano', '6º ao 9º ano']);

export const isSerie = (label) => SERIES.includes(label);

/** Ordem de exibição: séries na ordem escolar, depois o resto em ordem natural. */
export function compareVariacao(a, b) {
  const ia = SERIES.indexOf(a), ib = SERIES.indexOf(b);
  if (ia !== -1 || ib !== -1) return (ia === -1 ? 100 : ia) - (ib === -1 ? 100 : ib);
  return String(a).localeCompare(String(b), 'pt-BR', { numeric: true });
}
export const ordenarVariacoes = (list) => [...list].sort(compareVariacao);

/**
 * Rótulo curto da variação de um item, para carrinho, pedido, e-mails e gateways:
 * "1º ao 5º ano" (série), "Tam. M" (outros) ou "" (Único/sem variação).
 */
export function rotuloVariacao(label) {
  const v = String(label ?? '').trim();
  if (!v || v === 'Único') return '';
  return isSerie(v) ? v : 'Tam. ' + v;
}

/** Nome da variação para títulos de campo: "Série" quando todas são séries, senão "Tamanho". */
export const nomeVariacao = (labels = []) => (labels.length && labels.every(isSerie) ? 'Série' : 'Tamanho');
