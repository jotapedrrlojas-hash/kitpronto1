// Pix avulsos pagos (Vendas → Gerar Pix) no Dashboard: soma com a receita dos pedidos.
// Os dados vêm de GET /api/painel/pix-avulso/resumo (servidor da loja); aqui só se junta com os números dos pedidos.

/** Série de receita dos pedidos (sc_relatorio) + série dos Pix avulsos, somadas por período (AAAA-MM-DD). */
export function somarSerie(pedidos = [], avulsos = []) {
  const mapa = new Map();
  for (const s of [...(pedidos ?? []), ...(avulsos ?? [])]) {
    const k = String(s.periodo).slice(0, 10);
    const atual = mapa.get(k) ?? { periodo: k, recebido: 0, pagamentos: 0 };
    atual.recebido += Number(s.recebido) || 0;
    atual.pagamentos += Number(s.pagamentos) || 0;
    mapa.set(k, atual);
  }
  return [...mapa.values()].sort((a, b) => a.periodo.localeCompare(b.periodo));
}

/** Últimos pagamentos: pedidos e Pix avulsos juntos, do mais recente para o mais antigo. */
export function misturarPagos(pedidos = [], avulsos = [], limite = 8) {
  const av = (avulsos ?? []).map((a) => ({ avulso: true, numero: a.descricao, nome: a.nome, status: 'paid', gateway: a.provedor === 'manual' ? 'Pix recebido por fora' : a.provedor || 'Pix avulso', metodo: a.provedor === 'manual' || !a.provedor ? null : 'pix',
    centavos: a.centavos, desconto: 0, pago: a.pago }));
  const t = (r) => (r.pago ? Date.parse(r.pago) || 0 : 0);
  return [...(pedidos ?? []), ...av].sort((a, b) => t(b) - t(a)).slice(0, limite);
}
