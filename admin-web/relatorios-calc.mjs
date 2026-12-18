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

/**
 * Loja, Pix avulso e total recebido lado a lado (Fase 9), cada um com o que entra no número.
 * Entrada: sc_relatorios('geral'). Saída: [{ titulo, valor, qtd, parte, explica, total? }].
 */
export function origemReceita(g) {
  const n = (v) => Number(v || 0);
  const loja = n(g.pedidos_valor), avulso = n(g.pix_avulso), total = loja + avulso;
  const parte = (v) => (total ? v / total : null);
  const pedidos = n(g.pedidos_pagos), cobr = n(g.pix_avulso_qtd);
  return [
    { titulo: 'Vendas da loja', valor: loja, parte: parte(loja), qtd: `${pedidos} pedido${pedidos === 1 ? '' : 's'} pago${pedidos === 1 ? '' : 's'}`,
      explica: 'Pedidos feitos no site e pagos (Pix ou cartão), com o frete cobrado. Só estes entram em ticket médio, tamanhos, produtos e campanhas.' },
    { titulo: 'Pix avulsos', valor: avulso, parte: parte(avulso), qtd: `${cobr} cobrança${cobr === 1 ? '' : 's'} paga${cobr === 1 ? '' : 's'}`,
      explica: 'Cobranças Pix criadas no painel e Pix recebidos por fora que a equipe registrou (ex.: venda pelo WhatsApp). Não têm pedido nem produto ligado.' },
    { titulo: 'Total recebido', valor: total, parte: null, total: true, qtd: `${pedidos + cobr} pagamento${pedidos + cobr === 1 ? '' : 's'}`,
      explica: 'Vendas da loja + Pix avulsos. É o "Faturamento" do resultado abaixo, antes de custos, taxas e anúncios.' },
  ];
}
