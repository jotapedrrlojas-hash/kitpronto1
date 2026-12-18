// Contas e textos puros de Financeiro → Sócios e repasses (sem DOM; testados em tests/socios-calc.test.mjs).
// Dinheiro é sempre em centavos inteiros e percentual em centésimos de ponto (60% = 6000).

/** tipo → [nome, o que acontece com o que a empresa deve ao sócio, explicação]. */
export const TIPOS = {
  aporte: ['Aporte', 'Aumenta o investido', 'Dinheiro que o sócio colocou na empresa. Não é receita e não muda o lucro.'],
  despesa_socio: ['Despesa paga pelo sócio', 'Aumenta o reembolso pendente', 'O sócio pagou do próprio bolso algo da empresa. Gera reembolso a receber.'],
  reembolso: ['Reembolso', 'Diminui o reembolso pendente', 'A empresa devolveu uma despesa adiantada. Não conta a despesa de novo.'],
  devolucao_aporte: ['Devolução de aporte', 'Diminui o investido', 'A empresa devolveu parte do dinheiro investido. Não é lucro nem despesa.'],
  repasse: ['Repasse de lucro', 'Diminui o lucro a receber', 'Pagamento de lucro já apurado em um mês fechado. Pode ser parcial.'],
  despesa_empresa: ['Despesa paga pela empresa', 'Não muda', 'Gasto do caixa da empresa que não entra sozinho no cálculo (ferramentas, equipe, embalagem).'],
  estorno: ['Estorno feito por fora', 'Não muda', 'Dinheiro devolvido ao cliente sem passar pelo gateway, ou estorno parcial.'],
  ajuste: ['Ajuste do resultado', 'Não muda', 'Correção de um mês já fechado, lançada no mês aberto.'],
  lucro: ['Parte do lucro', 'Aumenta o lucro a receber', 'Parte do sócio em um mês fechado.'],
};

/** categoria → [nome, já entra sozinha no cálculo do mês?]. */
export const CATEGORIAS = {
  ferramentas: ['Ferramentas e sistemas', false], embalagem: ['Embalagem', false], equipe: ['Equipe e serviços', false], outras: ['Outras', false],
  estoque: ['Compra de produtos', true], frete: ['Frete e envio', true], anuncios: ['Anúncios', true], taxas: ['Taxas de pagamento', true], impostos: ['Impostos', true],
};

/** "1.234,56", "1234,5", "R$ 10" ou "12.50" → centavos; null quando não é um valor válido. */
export function centavos(texto) {
  const s = String(texto ?? '').replace(/R\$|\s/g, '');
  const m = s.match(/^(\d{1,3}(?:\.\d{3})+|\d{1,10})(?:,(\d{1,2}))?$/) || s.match(/^(\d{1,10})\.(\d{1,2})$/);
  return m ? Number(m[1].replaceAll('.', '')) * 100 + Number((m[2] || '').padEnd(2, '0')) : null;
}
/** "60", "33,33" ou "33.33%" → centésimos de ponto (3333); null quando inválido ou fora de 0–100. */
export function percentual(texto) {
  const m = String(texto ?? '').replace(/[%\s]/g, '').match(/^(\d{1,3})(?:[.,](\d{1,2}))?$/);
  const bp = m ? Number(m[1]) * 100 + Number((m[2] || '').padEnd(2, '0')) : null;
  return bp === null || bp > 10000 ? null : bp;
}
/** Centavos → "1234,56" (campo de formulário e CSV). */
export const decimal = (c) => { const n = Math.abs(Number(c || 0)); return (Number(c) < 0 ? '-' : '') + Math.floor(n / 100) + ',' + String(n % 100).padStart(2, '0'); };
export const pct = (bp) => (Number(bp || 0) / 100).toLocaleString('pt-BR', { maximumFractionDigits: 2 }) + '%';

/**
 * Mesma regra do banco (sports.socios_dividir), para a prévia enquanto a pessoa digita a reserva.
 * O centavo que sobra vai para o maior resto; empate: maior percentual; novo empate: a ordem recebida.
 */
export function dividir(total, partes) {
  const base = partes.map((p, i) => ({ ...p, i, valor: Math.floor((total * p.percentual_bp) / 10000), resto: (total * p.percentual_bp) % 10000 }));
  let sobra = total - base.reduce((s, p) => s + p.valor, 0);
  for (const p of [...base].sort((a, b) => b.resto - a.resto || b.percentual_bp - a.percentual_bp || a.i - b.i)) { if (sobra-- <= 0) break; p.valor += 1; }
  return base.map(({ i, resto, ...p }) => p);
}

const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
export const nomeMes = (m) => (m ? `${MESES[Number(m.slice(5, 7)) - 1]} de ${m.slice(0, 4)}` : '');
export const somarMes = (m, n) => { const [a, b] = m.split('-').map(Number); return new Date(Date.UTC(a, b - 1 + n, 1)).toISOString().slice(0, 7); };
/** Data sem hora ('AAAA-MM-DD'): não passa por Date, para não voltar um dia no fuso do Brasil. */
export const diaBr = (d) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : '—');

export const COLUNAS_CSV = ['Data', 'Tipo', 'Sócio', 'Valor (R$)', 'Efeito para o sócio', 'Categoria', 'Entra no resultado do mês', 'Pedido', 'Observação', 'Situação', 'Motivo da anulação', 'Comprovantes', 'Registrado por', 'Registrado em'];
/** Linhas do CSV do extrato, do mais antigo para o mais novo. Valor sempre positivo: o efeito diz se soma ou desconta. */
export function linhasCsv(extrato) {
  return [...extrato].sort((a, b) => a.dia.localeCompare(b.dia) || String(a.criado_em).localeCompare(String(b.criado_em))).map((x) => [
    diaBr(x.dia), TIPOS[x.tipo]?.[0] ?? x.tipo, x.socio ?? 'Empresa', decimal(x.valor), x.anulado_em ? 'Nenhum (anulado)' : TIPOS[x.tipo]?.[1] ?? '',
    CATEGORIAS[x.categoria]?.[0] ?? '',
    x.entra_no_resultado ? (x.tipo === 'ajuste' && x.sentido === 'credito' ? 'Sim, aumenta' : 'Sim, diminui') : 'Não',
    x.pedido ?? '', x.observacao ?? '', x.anulado_em ? 'Anulado' : 'Válido', x.anulado_motivo ?? '', x.comprovantes?.length || 0, x.por ?? '',
    x.criado_em ? new Date(x.criado_em).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' }) : '',
  ]);
}
