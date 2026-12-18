// Contas dos gráficos e cartões do Dashboard, separadas da tela para serem testadas (node --test).
// Nada aqui busca dados: recebe o que as RPCs já devolveram e só organiza para desenhar.

const DIA = 86400000;
const iso = (t) => new Date(t).toISOString().slice(0, 10);
const t0 = (d) => Date.parse(d + 'T12:00:00Z');
const somarDias = (d, n) => iso(t0(d) + n * DIA);

/** Período anterior com o mesmo número de dias, encostado no atual (o mesmo que sc_relatorio usa em "anterior"). */
export function periodoAnterior(inicio, fim) {
  const dias = Math.round((t0(fim) - t0(inicio)) / DIA) + 1;
  return [somarDias(inicio, -dias), somarDias(inicio, -1)];
}

/** Início de cada balde do período (dia, semana começando na segunda, como o date_trunc do banco, ou mês). */
export function baldes(inicio, fim, agrupamento = 'day') {
  const out = [];
  if (agrupamento === 'month') {
    let [a, m] = inicio.slice(0, 7).split('-').map(Number);
    const lim = fim.slice(0, 7);
    for (let k = 0; k < 400; k++) {
      const chave = `${a}-${String(m).padStart(2, '0')}`;
      if (chave > lim) break;
      out.push(chave + '-01');
      m += 1; if (m > 12) { m = 1; a += 1; }
    }
    return out;
  }
  let d = inicio;
  if (agrupamento === 'week') { const dow = (new Date(t0(inicio)).getUTCDay() + 6) % 7; d = somarDias(inicio, -dow); }
  const passo = agrupamento === 'week' ? 7 : 1;
  for (let k = 0; d <= fim && k < 400; k++, d = somarDias(d, passo)) out.push(d);
  return out;
}

/** Série do banco ([{ periodo, recebido, pagamentos }]) encaixada nos baldes, com zero onde não houve pagamento. */
export function encaixar(serie, chaves, campo = 'recebido') {
  const mapa = new Map((serie ?? []).map((s) => [String(s.periodo).slice(0, 10), Number(s[campo]) || 0]));
  return chaves.map((k) => mapa.get(k) || 0);
}

/** Variação percentual inteira em relação ao anterior; null quando não há base (anterior zero ou ausente). */
export function variacao(atual, anterior) {
  const a = Number(atual), b = Number(anterior);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b === 0) return null;
  return Math.round(((a - b) / Math.abs(b)) * 100);
}

/** Escala "redonda" do eixo Y: topo e passos (1, 2, 2,5 ou 5 × 10^n) com `partes` divisões. */
export function escalaY(maximo, partes = 4) {
  const m = Math.max(Number(maximo) || 0, 0);
  if (m === 0) return { topo: partes, passo: 1, marcas: Array.from({ length: partes + 1 }, (_, i) => i) };
  const bruto = m / partes;
  const pot = 10 ** Math.floor(Math.log10(bruto));
  const passo = [1, 2, 2.5, 5, 10].map((f) => f * pot).find((p) => p >= bruto);
  const topo = passo * partes;
  return { topo, passo, marcas: Array.from({ length: partes + 1 }, (_, i) => +(i * passo).toFixed(10)) };
}

/** Quais rótulos do eixo X mostrar para caber na largura (sempre o primeiro e o último). */
export function rotulosX(total, largura, minimo = 64) {
  if (total <= 1) return total ? [0] : [];
  const cabem = Math.max(2, Math.floor(largura / minimo));
  const passo = Math.max(1, Math.ceil((total - 1) / (cabem - 1)));
  const idx = [];
  for (let i = 0; i < total; i += passo) idx.push(i);
  if (idx[idx.length - 1] !== total - 1) { if (idx.length > 1 && total - 1 - idx[idx.length - 1] < passo * 0.8) idx.pop(); idx.push(total - 1); }
  return idx;
}

/** Proporção de cada situação ([{ status, quantidade }]) em %, somando 100 (maiores restos levam o arredondamento). */
export function proporcoes(itens) {
  const lista = (itens ?? []).map((x) => ({ ...x, quantidade: Number(x.quantidade) || 0 })).filter((x) => x.quantidade > 0);
  const total = lista.reduce((s, x) => s + x.quantidade, 0);
  if (!total) return { total: 0, itens: [] };
  const brutos = lista.map((x) => (x.quantidade * 100) / total);
  const pct = brutos.map(Math.floor);
  let falta = 100 - pct.reduce((s, v) => s + v, 0);
  for (const i of brutos.map((v, i) => [v - Math.floor(v), i]).sort((a, b) => b[0] - a[0]).map(([, i]) => i)) { if (falta <= 0) break; pct[i] += 1; falta -= 1; }
  return { total, itens: lista.map((x, i) => ({ ...x, pct: pct[i], fracao: x.quantidade / total })).sort((a, b) => b.quantidade - a.quantidade) };
}

/** Meta de ROAS: número positivo com até 2 casas; qualquer outra coisa volta ao padrão 2,0. */
export function metaRoas(valor, padrao = 2) {
  const n = Number(String(valor ?? '').replace(',', '.'));
  return Number.isFinite(n) && n > 0 && n <= 100 ? Math.round(n * 100) / 100 : padrao;
}
