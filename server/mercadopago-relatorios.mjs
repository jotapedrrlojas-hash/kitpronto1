/**
 * Relatórios do Mercado Pago (somente leitura): saldo a liberar e extrato da conta.
 *
 * O Mercado Pago não documenta um endpoint para ler o saldo direto; o saldo vem dos relatórios oficiais:
 *  - Liberações (release_report): "composição do saldo disponível" no período (saldo inicial, liberações, saldo final).
 *  - Dinheiro em conta (settlement_report): transações e movimentações que afetaram o saldo (bruto, tarifa, líquido).
 * Docs: https://www.mercadopago.com.br/developers/pt/docs/checkout-api-orders/resources/reports/introduction
 *       https://www.mercadopago.com.br/developers/pt/docs/checkout-pro/additional-content/reports/released-money/api
 *       https://www.mercadopago.com.br/developers/pt/docs/checkout-pro/additional-content/reports/account-money/api
 *
 * Endpoints usados (base https://api.mercadopago.com, Authorization: Bearer MERCADOPAGO_ACCESS_TOKEN):
 *   GET/POST /v1/account/{tipo}/config · POST /v1/account/{tipo} {begin_date,end_date} (202, gera em segundo plano)
 *   GET /v1/account/{tipo}/list · GET /v1/account/{tipo}/{file_name}
 * Nada aqui move dinheiro nem altera cobrança. O token fica só no servidor.
 */

export const TIPOS = { liberacoes: 'release_report', extrato: 'settlement_report' };
const API = 'https://api.mercadopago.com';
const ARQUIVO = /^[\w.-]{1,200}\.(csv|xlsx)$/i;
const DIA = /^\d{4}-\d{2}-\d{2}$/;
/** Período máximo por relatório (a documentação fala em até 60 dias). */
export const MAX_DIAS = 60;

// Configuração enviada quando a conta ainda não tem o relatório configurado. Campos e colunas tirados dos
// exemplos oficiais; o fuso de exibição fica no de Brasília.
const COLUNAS_LIBERACOES = ['DATE', 'SOURCE_ID', 'EXTERNAL_REFERENCE', 'RECORD_TYPE', 'DESCRIPTION', 'NET_CREDIT_AMOUNT', 'NET_DEBIT_AMOUNT',
  'GROSS_AMOUNT', 'MP_FEE_AMOUNT', 'FINANCING_FEE_AMOUNT', 'SHIPPING_FEE_AMOUNT', 'TAXES_AMOUNT', 'COUPON_AMOUNT', 'INSTALLMENTS', 'PAYMENT_METHOD'];
const COLUNAS_EXTRATO = ['EXTERNAL_REFERENCE', 'SOURCE_ID', 'PAYMENT_METHOD_TYPE', 'PAYMENT_METHOD', 'TRANSACTION_TYPE', 'TRANSACTION_AMOUNT',
  'TRANSACTION_DATE', 'FEE_AMOUNT', 'SETTLEMENT_NET_AMOUNT', 'SETTLEMENT_DATE', 'REAL_AMOUNT', 'COUPON_AMOUNT', 'MKP_FEE_AMOUNT',
  'FINANCING_FEE_AMOUNT', 'SHIPPING_FEE_AMOUNT', 'TAXES_AMOUNT', 'INSTALLMENTS'];
export const CONFIG_PADRAO = {
  release_report: { file_name_prefix: 'sportschuteiras-liberacoes', display_timezone: 'GMT-03', report_translation: 'pt',
    frequency: { hour: 0, type: 'monthly', value: 1 }, columns: COLUNAS_LIBERACOES.map((key) => ({ key })) },
  settlement_report: { file_name_prefix: 'sportschuteiras-extrato', display_timezone: 'GMT-03', header_language: 'pt', report_translation: 'pt',
    frequency: { hour: 0, type: 'monthly', value: 1 }, columns: COLUNAS_EXTRATO.map((key) => ({ key })) },
};

export class ErroMp extends Error {
  constructor(status, mensagem) { super(mensagem); this.status = status; }
}

/** Mensagem para o painel a partir da resposta HTTP do Mercado Pago (sem repassar o corpo cru). */
function erroHttp(status) {
  if (status === 401) return new ErroMp(401, 'O Mercado Pago recusou o access token (401). Confira MERCADOPAGO_ACCESS_TOKEN na Vercel.');
  if (status === 403) return new ErroMp(403, 'O access token não tem permissão para relatórios (403). Use o token de produção da conta dona da loja.');
  if (status === 404) return new ErroMp(404, 'O Mercado Pago não encontrou este relatório (404).');
  if (status === 409) return new ErroMp(409, 'Já existe um relatório sendo gerado para este período. Aguarde e atualize a lista.');
  if (status === 429) return new ErroMp(429, 'Muitas consultas ao Mercado Pago agora. Tente de novo em um minuto.');
  if (status >= 500) return new ErroMp(502, 'O Mercado Pago está instável agora. Tente de novo em instantes.');
  return new ErroMp(502, `O Mercado Pago não aceitou o pedido (HTTP ${status}).`);
}

/** Datas do painel (dias de Brasília) → begin_date/end_date em UTC, como nos exemplos da documentação. */
export function periodoUtc(inicio, fim) {
  if (!DIA.test(String(inicio)) || !DIA.test(String(fim))) throw new ErroMp(400, 'Informe as datas de início e fim.');
  const a = new Date(`${inicio}T00:00:00-03:00`), b = new Date(`${fim}T23:59:59-03:00`);
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime()) || b < a) throw new ErroMp(400, 'A data final precisa ser depois da inicial.');
  const dias = Math.round((b - a) / 86_400_000);
  if (dias > MAX_DIAS) throw new ErroMp(400, `O Mercado Pago aceita até ${MAX_DIAS} dias por relatório.`);
  if (a > new Date()) throw new ErroMp(400, 'O período não pode começar no futuro.');
  const iso = (d) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');
  return { begin_date: iso(a), end_date: iso(b) };
}

export function createMpRelatorios({ accessToken, fetch: f = globalThis.fetch, base = API, timeoutMs = 20_000 }) {
  if (!accessToken) return null;
  async function call(method, path, body) {
    let res;
    try {
      res = await f(base + path, { method, headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json, text/csv',
        ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeoutMs) });
    } catch { throw new ErroMp(502, 'Sem resposta do Mercado Pago. Tente de novo em instantes.'); }
    return res;
  }
  const caminho = (tipo) => {
    if (!Object.values(TIPOS).includes(tipo)) throw new ErroMp(400, 'Relatório inválido.');
    return `/v1/account/${tipo}`;
  };
  return {
    /** null quando a conta ainda não tem o relatório configurado. */
    async config(tipo) {
      const res = await call('GET', `${caminho(tipo)}/config`);
      if (res.status === 404) return null;
      if (!res.ok) throw erroHttp(res.status);
      return res.json().catch(() => ({}));
    },
    async configurar(tipo) {
      const res = await call('POST', `${caminho(tipo)}/config`, CONFIG_PADRAO[tipo]);
      if (!res.ok) throw erroHttp(res.status);
      return res.json().catch(() => ({}));
    },
    async listar(tipo) {
      const res = await call('GET', `${caminho(tipo)}/list`);
      if (!res.ok) throw erroHttp(res.status);
      const lista = await res.json().catch(() => []);
      return (Array.isArray(lista) ? lista : []).map(resumoArquivo).filter(Boolean)
        .sort((x, y) => String(y.criado ?? '').localeCompare(String(x.criado ?? ''))).slice(0, 50);
    },
    async gerar(tipo, inicio, fim) {
      const res = await call('POST', caminho(tipo), periodoUtc(inicio, fim));
      if (!res.ok) throw erroHttp(res.status);
      return true;
    },
    async baixar(tipo, arquivo) {
      if (!ARQUIVO.test(String(arquivo ?? '')) || !/\.csv$/i.test(arquivo)) throw new ErroMp(400, 'Arquivo inválido (o painel lê só CSV).');
      const res = await call('GET', `${caminho(tipo)}/${encodeURIComponent(arquivo)}`);
      if (!res.ok) throw erroHttp(res.status);
      const texto = await res.text();
      if (texto.length > 15_000_000) throw new ErroMp(413, 'Relatório grande demais para abrir no painel. Gere um período menor.');
      return texto;
    },
  };
}

/** Item da lista do Mercado Pago → campos que o painel usa (só os documentados; o resto é ignorado). */
export function resumoArquivo(x) {
  if (!x || typeof x !== 'object') return null;
  const arquivo = typeof x.file_name === 'string' && ARQUIVO.test(x.file_name) ? x.file_name : null;
  return { id: x.id ?? null, arquivo, inicio: x.begin_date ?? null, fim: x.end_date ?? null, criado: x.date_created ?? x.generation_date ?? x.last_modified ?? null,
    situacao: typeof x.status === 'string' ? x.status : (arquivo ? 'processed' : null), origem: x.created_from ?? null, formato: x.format ?? (arquivo ? arquivo.split('.').pop().toUpperCase() : null) };
}

// ---------- Leitura do CSV ----------

/** CSV com vírgula ou ponto e vírgula (a documentação mostra os dois), aspas e quebras de linha dentro de aspas. */
export function lerCsv(texto) {
  const t = String(texto ?? '').replace(/^\uFEFF/, '');
  const primeira = t.slice(0, t.indexOf('\n') === -1 ? t.length : t.indexOf('\n'));
  const sep = (primeira.match(/;/g)?.length ?? 0) > (primeira.match(/,/g)?.length ?? 0) ? ';' : ',';
  const linhas = []; let campo = '', linha = [], aspas = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (aspas) {
      if (c === '"' && t[i + 1] === '"') { campo += '"'; i++; } else if (c === '"') aspas = false; else campo += c;
    } else if (c === '"') aspas = true;
    else if (c === sep) { linha.push(campo); campo = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && t[i + 1] === '\n') i++;
      linha.push(campo); campo = '';
      if (linha.some((v) => v !== '')) linhas.push(linha);
      linha = [];
    } else campo += c;
  }
  linha.push(campo);
  if (linha.some((v) => v !== '')) linhas.push(linha);
  if (!linhas.length) return [];
  const cab = linhas[0].map((h) => h.trim().toUpperCase());
  return linhas.slice(1).map((l) => Object.fromEntries(cab.map((h, i) => [h, (l[i] ?? '').trim()])));
}

/** "1234.56", "-12.30", "1.234,56" → centavos (inteiro); vazio → 0. */
export function centavos(v) {
  let s = String(v ?? '').replace(/\s|R\$/g, '');
  if (!s) return 0;
  if (/,\d{1,2}$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
  else s = s.replace(/,/g, '');
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** EXTERNAL_REFERENCE da loja: id do pedido (uuid) ou "avulso-<uuid>" (Pix avulso). */
export function referenciaLoja(ref) {
  const r = String(ref ?? '').trim();
  if (UUID.test(r)) return { pedido: r.toLowerCase() };
  if (r.startsWith('avulso-') && UUID.test(r.slice(7))) return { avulso: r.slice(7).toLowerCase() };
  return null;
}

const MAX_LINHAS = 1500;
const abs = Math.abs;

/** Liberações: saldo inicial, o que foi liberado, o que saiu e o saldo no fim do período (pelas linhas do relatório). */
export function resumoLiberacoes(linhas) {
  let inicial = 0, liberado = 0, saidas = 0, tarifas = 0, qtd = 0, total = null, final = null;
  const itens = [];
  for (const l of linhas) {
    const tipo = String(l.RECORD_TYPE ?? '').toLowerCase();
    const cred = centavos(l.NET_CREDIT_AMOUNT), deb = centavos(l.NET_DEBIT_AMOUNT);
    if (tipo === 'initial_available_balance') { inicial += cred - deb; continue; }
    if (tipo === 'total') { total = (total ?? 0) + cred - deb; continue; }
    if (tipo === 'available_balance') { final = (final ?? 0) + cred - deb; continue; }
    if (tipo !== 'release') continue;
    qtd++; liberado += cred; saidas += deb;
    const tarifa = abs(centavos(l.MP_FEE_AMOUNT)) + abs(centavos(l.FINANCING_FEE_AMOUNT)) + abs(centavos(l.SHIPPING_FEE_AMOUNT)) + abs(centavos(l.TAXES_AMOUNT));
    tarifas += tarifa;
    if (itens.length < MAX_LINHAS) itens.push({ data: l.DATE || null, descricao: l.DESCRIPTION || '', origem_id: l.SOURCE_ID || '', referencia: l.EXTERNAL_REFERENCE || '',
      forma: l.PAYMENT_METHOD || '', bruto: centavos(l.GROSS_AMOUNT), tarifa, credito: cred, debito: deb });
  }
  return { tipo: 'liberacoes', resumo: { saldo_inicial: inicial, liberado, saidas, tarifas, saldo_calculado: inicial + liberado - saidas, total_relatorio: total, saldo_disponivel: final, quantidade: qtd }, itens, cortado: qtd > itens.length };
}

/** Dinheiro em conta: bruto, tarifa e líquido por tipo de movimento. */
export function resumoExtrato(linhas) {
  const porTipo = {}; const itens = []; let bruto = 0, tarifa = 0, liquido = 0, qtd = 0;
  for (const l of linhas) {
    const tipo = String(l.TRANSACTION_TYPE ?? '').toUpperCase() || 'OUTRO';
    const b = centavos(l.TRANSACTION_AMOUNT), fee = abs(centavos(l.FEE_AMOUNT)) + abs(centavos(l.MKP_FEE_AMOUNT)) + abs(centavos(l.FINANCING_FEE_AMOUNT)) + abs(centavos(l.SHIPPING_FEE_AMOUNT)) + abs(centavos(l.TAXES_AMOUNT));
    const liq = l.SETTLEMENT_NET_AMOUNT !== undefined && l.SETTLEMENT_NET_AMOUNT !== '' ? centavos(l.SETTLEMENT_NET_AMOUNT) : b - fee;
    qtd++; bruto += b; tarifa += fee; liquido += liq;
    const t = (porTipo[tipo] ??= { quantidade: 0, bruto: 0, tarifa: 0, liquido: 0 });
    t.quantidade++; t.bruto += b; t.tarifa += fee; t.liquido += liq;
    if (itens.length < MAX_LINHAS) itens.push({ data: l.TRANSACTION_DATE || null, liberacao: l.SETTLEMENT_DATE || null, tipo, forma: l.PAYMENT_METHOD || l.PAYMENT_METHOD_TYPE || '',
      origem_id: l.SOURCE_ID || '', referencia: l.EXTERNAL_REFERENCE || '', bruto: b, tarifa: fee, liquido: liq });
  }
  return { tipo: 'extrato', resumo: { bruto, tarifa, liquido, quantidade: qtd, por_tipo: porTipo }, itens, cortado: qtd > itens.length };
}

/** Liga cada linha ao pedido (número) ou ao Pix avulso (descrição) da loja, pelo EXTERNAL_REFERENCE. */
export async function ligarReferencias(db, itens) {
  const pedidos = new Set(), avulsos = new Set();
  for (const i of itens) { const r = referenciaLoja(i.referencia); if (r?.pedido) pedidos.add(r.pedido); if (r?.avulso) avulsos.add(r.avulso); }
  const mapaP = new Map(), mapaA = new Map();
  if (pedidos.size) {
    const { rows } = await db.query('SELECT id::text, order_number::text AS numero FROM sports.orders WHERE id = ANY($1::uuid[])', [[...pedidos]]);
    for (const r of rows) mapaP.set(r.id, r.numero);
  }
  if (avulsos.size) {
    const { rows } = await db.query('SELECT id::text, description FROM sports.pix_avulso WHERE id = ANY($1::uuid[])', [[...avulsos]]).catch(() => ({ rows: [] }));
    for (const r of rows) mapaA.set(r.id, r.description);
  }
  for (const i of itens) {
    const r = referenciaLoja(i.referencia);
    i.pedido = r?.pedido ? mapaP.get(r.pedido) ?? null : null;
    i.avulso = r?.avulso ? mapaA.get(r.avulso) ?? null : null;
    i.da_loja = Boolean(i.pedido || i.avulso);
  }
  return itens;
}
