// Fase 6 (migração 053): filas de trabalho em Pedidos, histórico de consultas ao gateway, "aceito pela RastroCode" ≠ "postado"
// e a aba Transações em Vendas → Pagamentos. Sem a 053, nada daqui aparece e as telas seguem como antes.
import { esc, icon, brl, num, badge, dataHora, relativo, cabecalho, tabelaViva, paginacao, carregando, confirmar, empty } from './ui.js';
import { listaGestao } from './gestao.js';
import { relatoriosMp } from './mercadopago-relatorios.js';

const fila = (ctx, acao, dados = {}) => ctx.request('/rest/v1/rpc/sc_pedidos_fila', { acao, dados });

/** Filas na ordem em que a equipe trabalha. [chave, rótulo, tom do estado, explicação]. */
export const FILAS = [
  ['divergencia', 'Divergência', 'danger', 'O gateway informou algo diferente do pedido (valor, pago depois de expirar). Confira antes de confirmar.'],
  ['pix_aberto', 'Pix em aberto', 'warning', 'Cobrança Pix ainda válida, sem pagamento confirmado.'],
  ['pix_expirado', 'Pix expirado', 'neutral', 'O Pix venceu sem pagamento. Bom momento para chamar o cliente.'],
  ['a_preparar', 'Pago, a preparar', 'info', 'Pagamento confirmado: separar e enviar.'],
  ['aceito', 'Aceito, falta postar', 'info', 'A RastroCode aceitou e gerou o código; falta levar à transportadora e marcar como postado.'],
  ['falha_envio', 'Falha de envio', 'danger', 'A RastroCode recusou ou não respondeu com certeza. Veja em Rastreio (RastroCode).'],
];
const NOME_FILA = Object.fromEntries(FILAS.map(([k, t, tom]) => [k, [t, tom]]));

/** Contagens por fila, ou null se a migração 053 ainda não rodou. */
export async function contagensFilas(ctx) {
  try { return await fila(ctx, 'contagens'); } catch { return null; }
}

export function chipsFilas(contagens, atual) {
  if (!contagens) return '';
  return `<div class="chips filas-pedidos" role="group" aria-label="Filas de trabalho">` +
    FILAS.map(([k, t]) => `<button type="button" class="chip" data-fila="${k}" aria-pressed="${atual === k}" title="${esc(FILAS.find((f) => f[0] === k)[3])}">${esc(t)} <span class="n">${num(contagens[k] || 0)}</span></button>`).join('') +
    `</div>`;
}

export const explicacaoFila = (k) => { const f = FILAS.find((x) => x[0] === k); return f ? f[3] : ''; };
export const listarFila = (ctx, f, pagina) => fila(ctx, 'listar', { fila: f, pagina });
export const badgeFila = (k) => (NOME_FILA[k] ? badge(NOME_FILA[k][0], NOME_FILA[k][1]) : '');

const SITUACAO_CONSULTA = { confirmado: 'Pago e confirmado', revisao: 'Pago no gateway, em revisão', pendente: 'Pendente', expirado: 'Expirado', recusado: 'Recusado',
  cancelado: 'Cancelado', estornado: 'Estornado', nao_encontrado: 'Não encontrado no gateway' };
const SITUACAO_COBRANCA = { pending: ['Pendente', 'warning'], paid: ['Paga', 'success'], expired: ['Expirada', 'neutral'], refused: ['Recusada', 'danger'], cancelled: ['Cancelada', 'neutral'], refunded: ['Estornada', 'danger'] };
const GATEWAYS = { mercadopago: 'Mercado Pago', stripe: 'Stripe', paradise: 'Paradise', omegapay: 'OmegaPay', vizzionpay: 'VizzionPay', manual: 'Manual' };
const FORMAS = { pix: 'Pix', cartao: 'Cartão', dinheiro: 'Dinheiro', transferencia: 'Transferência', link: 'Link' };

/** Texto curto da última consulta (lista de pedidos). */
export const ultimaConsultaHtml = (u) => (u ? `<span title="${esc(dataHora(u.em))}">${esc(SITUACAO_CONSULTA[u.situacao] || u.situacao)} · ${esc(relativo(u.em))}</span>` : '<span class="muted">Nunca consultado</span>');

/** Detalhe do pedido (fila, cobranças, consultas, remessa), ou null sem a 053. */
export async function detalheFila(ctx, numero) {
  try { return await fila(ctx, 'detalhe', { numero }); } catch { return null; }
}

/** Cartão "Cobranças e consultas ao gateway" do detalhe do pedido. */
export function cobrancasHtml(info) {
  if (!info) return '';
  const cob = info.cobrancas.length
    ? '<div class="items">' + info.cobrancas.map((c) => {
      const [t, tom] = SITUACAO_COBRANCA[c.situacao] || [c.situacao, 'neutral'];
      return `<div class="item"><div><b>${esc(FORMAS[c.forma] || c.forma || 'Pagamento')} · ${esc(GATEWAYS[c.provedor] || c.provedor)}</b><small>Criada ${esc(dataHora(c.criada))}` +
        (c.paga ? ` · paga ${esc(dataHora(c.paga))}` : c.situacao === 'pending' && c.expira ? ` · vence ${esc(dataHora(c.expira))}` : '') + `</small>` +
        (c.divergencias ? `<small class="text-danger">${icon('alert', 13)} Divergência registrada pelo checkout</small>` : '') +
        `</div><div class="text-right"><b>${esc(brl(c.valor))}</b><div>${badge(t, tom)}</div></div></div>`;
    }).join('') + '</div>'
    : '<p class="muted">Nenhuma cobrança registrada para este pedido.</p>';
  const ult = info.consultas[0];
  const cons = ult
    ? `<dl class="dl mt-1"><dt>Última consulta</dt><dd>${esc(dataHora(ult.em))} (${esc(relativo(ult.em))}) · ${ult.origem === 'automatico' ? 'automática' : 'pelo painel'}</dd>` +
      `<dt>Resultado</dt><dd>${esc(SITUACAO_CONSULTA[ult.situacao] || ult.situacao)}</dd>` +
      (ult.gateway ? `<dt>Resposta do gateway</dt><dd class="mono">${esc(ult.gateway)}</dd>` : '') + '</dl>' +
      (info.consultas.length > 1 ? `<details class="mt-1"><summary class="muted">Consultas anteriores (${info.consultas.length - 1})</summary><ul class="lista-simples">` +
        info.consultas.slice(1).map((k) => `<li>${esc(dataHora(k.em))} · ${esc(SITUACAO_CONSULTA[k.situacao] || k.situacao)}${k.gateway ? ` · <span class="mono">${esc(k.gateway)}</span>` : ''}</li>`).join('') + '</ul></details>' : '')
    : ['pix_aberto', 'pix_expirado', 'divergencia'].includes(info.fila) ? '<p class="muted mt-1"><small>Ainda não consultado no gateway.</small></p>' : '';
  return `<section class="card"><div class="card-head"><h3>${icon('card', 18)} Cobranças e consultas ao gateway</h3>${info.fila ? badgeFila(info.fila) : ''}</div><div class="card-body">${cob}${cons}</div></section>`;
}

/** Bloco "aceito pela RastroCode / postado" do cartão de entrega, com o botão de postagem. */
export function remessaHtml(info, podePostar) {
  const r = info?.remessa;
  if (!r || !r.aceito_em) return '';
  if (r.postado_em) return `<dl class="dl"><dt>Aceito pela RastroCode</dt><dd>${esc(dataHora(r.aceito_em))}</dd><dt>Postado</dt><dd>${esc(dataHora(r.postado_em))}</dd></dl>`;
  return `<div class="notice">${icon('info', 18)}<div><b>Aceito pela RastroCode em ${esc(dataHora(r.aceito_em))}. Ainda não postado.</b>` +
    `<br><small>O cliente só vê o código no rastreio depois da postagem. Marque quando o pacote for entregue à transportadora.</small>` +
    (podePostar ? `<div class="row"><button type="button" class="btn btn--primary btn--sm" data-postar>${icon('truck', 15)} Marcar como postado</button></div>` : '') + '</div></div>';
}

export function ligarPostagem(corpo, ctx, numero, pronto) {
  const b = corpo.querySelector('[data-postar]');
  if (!b) return;
  b.onclick = async () => {
    if (!(await confirmar({ titulo: 'Marcar o pedido #' + numero + ' como postado?', texto: 'O pedido passa a Enviado e o cliente passa a ver o código no rastreio da loja.', ok: 'Marcar postado' }))) return;
    carregando(b, async () => {
      try { await fila(ctx, 'postar', { numero }); pronto('Pedido #' + numero + ' postado.'); } catch (e) { ctx.falha(e); }
    });
  };
}

// ---------- Vendas → Pagamentos: abas Cobranças · Transações ----------
let aba = 'transacoes', pagina = 0, periodo = null;
const hoje = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
const diasAtras = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return d.toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' }); };

export async function pagamentos(box, ctx) {
  box.innerHTML = `<div class="tabs" role="tablist"><button type="button" role="tab" data-aba="transacoes" aria-selected="${aba === 'transacoes'}">Transações</button>` +
    `<button type="button" role="tab" data-aba="cobrancas" aria-selected="${aba === 'cobrancas'}">Cobranças</button>` +
    `<button type="button" role="tab" data-aba="mercadopago" aria-selected="${aba === 'mercadopago'}">Saldo Mercado Pago</button></div><div data-aba-corpo class="mt-2"></div>`;
  for (const b of box.querySelectorAll('[data-aba]')) b.onclick = () => { aba = b.dataset.aba; ctx.recarregar(); };
  const corpo = box.querySelector('[data-aba-corpo]');
  if (aba === 'cobrancas') return listaGestao('financeiro')(corpo, ctx);
  if (aba === 'mercadopago') return relatoriosMp(corpo, ctx);
  return transacoes(corpo, ctx);
}

async function transacoes(box, ctx) {
  periodo ??= { inicio: diasAtras(29), fim: hoje() };
  let r;
  try { r = await fila(ctx, 'pagamentos', { ...periodo, pagina }); }
  catch (e) {
    if (!ctx.ativo()) return;
    box.innerHTML = cabecalho('Transações', 'Pix e cartão do checkout e Pix avulsos, com taxa e líquido.') +
      (/sc_pedidos_fila|function|404/i.test(String(e.message)) ? empty({ icone: 'db', titulo: 'Falta rodar a migração 053', texto: 'Rode <span class="mono">db/migrations/053_filas_pedidos.sql</span> no SQL Editor do Supabase (depois da 052).' })
        : empty({ icone: 'alert', titulo: 'Não foi possível carregar', texto: esc(e.message) }));
    return;
  }
  if (!ctx.ativo()) return;
  const t = r.totais;
  box.innerHTML = cabecalho('Transações', 'Pix e cartão do checkout e Pix avulsos no mesmo lugar, com o pedido ligado. Somente leitura: nada aqui cria ou altera cobrança.') +
    `<section class="card"><form class="toolbar" data-periodo><label class="field field--inline"><span class="field-label">De</span><input type="date" name="inicio" value="${esc(r.inicio)}" required></label>` +
    `<label class="field field--inline"><span class="field-label">Até</span><input type="date" name="fim" value="${esc(r.fim)}" required></label><button class="btn btn--secondary">${icon('filter', 16)} Aplicar</button></form></section>` +
    (t.divergentes ? `<div class="notice notice--danger mt-2">${icon('alert', 18)}<div><b>${num(t.divergentes)} ${t.divergentes === 1 ? 'transação paga no gateway com pedido ainda pendente' : 'transações pagas no gateway com pedido ainda pendente'}.</b> Abra o pedido e use “Consultar pagamento”.</div></div>` : '') +
    `<div class="kpis mt-2">` +
    kpi('Recebido (bruto)', brl(t.bruto), `${num(t.pagos)} pagos de ${num(t.quantidade)} transações no período`) +
    kpi('Vendas da loja', brl(t.loja), 'Pix e cartão do checkout, pagos') +
    kpi('Pix avulsos', brl(t.avulso), 'Cobranças criadas em Gerar Pix, pagas') +
    kpi('Taxa estimada', brl(t.taxa), 'Pelas taxas cadastradas em Tráfego pago → Custos') +
    kpi('Líquido estimado', brl(t.bruto - t.taxa), 'Bruto menos a taxa estimada') +
    `</div><section class="card mt-2"><div data-tabela></div>${paginacao(pagina, r.itens.length, t.quantidade, 100)}</section>` +
    '<p class="muted mt-2"><small>A taxa é uma estimativa pelas porcentagens que você cadastrou; a taxa real e o saldo a liberar do Mercado Pago estão na aba Saldo Mercado Pago. Pix avulso não tem pedido ligado.</small></p>';
  tabelaViva(box.querySelector('[data-tabela]'), [
    { chave: 'criada', titulo: 'Data', classe: 'nowrap', valor: (x) => x.criada, html: (x) => esc(dataHora(x.criada)) },
    { chave: 'origem', titulo: 'Origem', html: (x) => esc(x.origem === 'avulso' ? 'Pix avulso' : 'Loja') },
    { chave: 'forma', titulo: 'Forma', html: (x) => esc(`${FORMAS[x.forma] || x.forma || '—'} · ${GATEWAYS[x.provedor] || x.provedor}`) },
    { chave: 'situacao', titulo: 'Situação', html: (x) => { const [s, tom] = SITUACAO_COBRANCA[x.situacao] || [x.situacao === 'creating' ? 'Criando' : x.situacao === 'failed' ? 'Falhou' : x.situacao, 'neutral']; return badge(s, tom) + (x.divergente ? ' ' + badge('Pedido pendente', 'danger') : ''); } },
    { chave: 'valor', titulo: 'Bruto', classe: 'num', valor: (x) => Number(x.valor), html: (x) => esc(brl(x.valor)) },
    { chave: 'taxa', titulo: 'Taxa est.', classe: 'num', valor: (x) => Number(x.taxa_estimada || 0), html: (x) => (x.taxa_estimada == null ? '<span class="muted">—</span>' : esc(brl(x.taxa_estimada))) },
    { chave: 'liquido', titulo: 'Líquido est.', classe: 'num', valor: (x) => Number(x.valor) - Number(x.taxa_estimada || 0), html: (x) => (x.taxa_estimada == null ? '<span class="muted">—</span>' : `<b>${esc(brl(x.valor - x.taxa_estimada))}</b>`) },
    { chave: 'pedido', titulo: 'Pedido', html: (x) => (x.pedido ? `<a href="#/pedidos?busca=${encodeURIComponent(x.pedido)}" class="mono">#${esc(x.pedido)}</a>` : '<span class="muted">—</span>') },
  ], r.itens, { vazio: 'Nenhuma transação no período.' });
  box.querySelector('[data-tabela] table')?.classList.add('table--cards');
  const f = box.querySelector('[data-periodo]');
  f.onsubmit = (e) => { e.preventDefault(); const d = Object.fromEntries(new FormData(f)); periodo = { inicio: d.inicio, fim: d.fim }; pagina = 0; ctx.recarregar(); };
  for (const b of box.querySelectorAll('[data-page]')) b.onclick = () => { pagina = Math.max(0, pagina + Number(b.dataset.page)); ctx.recarregar(); };
}

const kpi = (rotulo, valor, ajuda) => `<article class="kpi"><span class="kpi-top">${esc(rotulo)}</span><strong>${esc(valor)}</strong><small>${esc(ajuda)}</small></article>`;
