// Contas do resultado (Fase 4), separadas da tela para serem testadas. Entrada: sc_relatorios('geral').
export function resultado(g) {
  const n = (v) => Number(v || 0);
  const faturamento = n(g.pedidos_valor) + n(g.pix_avulso);
  const custos = n(g.custo_produtos) + n(g.taxas) + n(g.impostos) + n(g.frete);
  const anuncios = n(g.anuncios), fixo = n(g.custo_fixo);
  const lucro = faturamento - custos - anuncios - fixo;
  return {
    faturamento, custos, anuncios, fixo, lucro,
    margem: faturamento ? lucro / faturamento : null,
    roas: anuncios ? faturamento / anuncios : null,
    variacao: n(g.anterior) ? (faturamento - n(g.anterior)) / n(g.anterior) : null,
  };
}

/** Taxas do funil (cada etapa sobre a anterior), com os pedidos pagos no fim. */
export function etapasFunil(f, pagos) {
  const etapas = [['Visitantes', f?.visitantes], ['Viram um produto', f?.produto], ['Adicionaram ao carrinho', f?.carrinho], ['Iniciaram o checkout', f?.checkout], ['Pedidos pagos', pagos]]
    .map(([t, v]) => [t, Number(v || 0)]);
  return etapas.map(([t, v], i) => ({ etapa: t, quantidade: v, taxa: i && etapas[i - 1][1] ? v / etapas[i - 1][1] : null }));
}
