// Fase 10: Vendas → Pagamentos → aba "Mercado Pago". Saldo a liberar (relatório de Liberações) e extrato
// (relatório de Dinheiro em conta), lidos pelo servidor da loja nos relatórios oficiais do Mercado Pago.
// Somente leitura: nada aqui move dinheiro. O Mercado Pago não tem endpoint de saldo; o saldo vem do relatório.
import { esc, icon, brl, num, badge, dataHora, cabecalho, tabelaViva, carregando, empty } from './ui.js';

const TIPOS = {
  liberacoes: ['Saldo e liberações', 'Saldo disponível no início e no fim do período e cada valor que foi liberado para saque.'],
  extrato: ['Extrato da conta', 'Cada movimento que afetou o saldo (vendas, estornos, saques) com tarifa e líquido.'],
};
const SITUACAO = { processed: ['Pronto', 'success'], available: ['Pronto', 'success'], pending: ['Gerando', 'warning'], processing: ['Gerando', 'warning'],
  failed: ['Falhou', 'danger'], error: ['Falhou', 'danger'], empty: ['Sem movimentos', 'neutral'], deleted: ['Apagado', 'neutral'] };
const MOVIMENTO = { SETTLEMENT: 'Venda aprovada', REFUND: 'Estorno', CHARGEBACK: 'Contestação', DISPUTE: 'Disputa', WITHDRAWAL: 'Saque',
  WITHDRAWAL_CANCEL: 'Saque cancelado', PAYOUT: 'Saque', TRAVA_DE_RECEBIVEL: 'Trava de recebível', OUTRO: 'Outro' };

let tipo = 'liberacoes', aberto = null;
const hoje = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
const diasAtras = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return d.toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' }); };
const dia = (iso) => (iso ? new Date(iso).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '—');
const kpi = (rotulo, valor, ajuda) => `<article class="kpi"><span class="kpi-top">${esc(rotulo)}</span><strong>${esc(valor)}</strong><small>${esc(ajuda)}</small></article>`;
const chamar = (ctx, acao, dados = {}) => ctx.chamarLoja('/api/painel/mercadopago', { acao, tipo, ...dados });

export async function relatoriosMp(box, ctx) {
  box.innerHTML = `<div class="tabs tabs--sub" role="tablist">${Object.entries(TIPOS).map(([k, [t]]) =>
    `<button type="button" role="tab" data-mp-tipo="${k}" aria-selected="${tipo === k}">${esc(t)}</button>`).join('')}</div><div data-mp-corpo class="mt-2">${carregando()}</div>`;
  for (const b of box.querySelectorAll('[data-mp-tipo]')) b.onclick = () => { tipo = b.dataset.mpTipo; aberto = null; ctx.recarregar(); };
  const corpo = box.querySelector('[data-mp-corpo]');
  if (aberto) return relatorio(corpo, ctx);
  let r;
  try { r = await chamar(ctx, 'listar'); }
  catch (e) {
    if (!ctx.ativo()) return;
    corpo.innerHTML = cabecalho(TIPOS[tipo][0], TIPOS[tipo][1]) + empty({ icone: 'alert', titulo: 'Não foi possível falar com o Mercado Pago', texto: esc(e.message) });
    return;
  }
  if (!ctx.ativo()) return;
  const selo = r.exemplo ? `<p class="mb-2">${badge('Exemplo local: não é a sua conta', 'warning')}</p>` : '';
  const ajuda = '<p class="muted mt-2"><small>O Mercado Pago não informa o saldo por consulta direta: ele vem destes relatórios oficiais, gerados pela própria conta. ' +
    'Cada relatório cobre até 60 dias e leva alguns minutos para ficar pronto. Nada aqui move dinheiro.</small></p>';
  if (!r.configurado) {
    corpo.innerHTML = cabecalho(TIPOS[tipo][0], TIPOS[tipo][1]) + selo +
      `<section class="card"><h3>Relatório ainda não ativado na conta</h3><p>Para ler ${tipo === 'liberacoes' ? 'o saldo' : 'o extrato'}, o Mercado Pago precisa ter este relatório configurado. ` +
      'Ao ativar, a loja cria a configuração com as colunas que o painel usa (fuso de Brasília). Não agenda envios nem muda nada nos pagamentos.</p>' +
      `<button class="btn btn--primary mt-2" data-mp-configurar>${icon('check', 16)} Ativar relatório no Mercado Pago</button></section>` + ajuda;
    corpo.querySelector('[data-mp-configurar]').onclick = async (ev) => {
      ev.currentTarget.disabled = true;
      try { const x = await chamar(ctx, 'configurar'); ctx.aviso(x.mensagem); ctx.recarregar(); } catch (e) { ev.currentTarget.disabled = false; ctx.falha(e); }
    };
    return;
  }
  corpo.innerHTML = cabecalho(TIPOS[tipo][0], TIPOS[tipo][1]) + selo +
    `<section class="card"><form class="toolbar" data-mp-gerar><label class="field field--inline"><span class="field-label">De</span><input type="date" name="inicio" value="${diasAtras(29)}" max="${hoje()}" required></label>` +
    `<label class="field field--inline"><span class="field-label">Até</span><input type="date" name="fim" value="${hoje()}" max="${hoje()}" required></label>` +
    `<button class="btn btn--primary">${icon('plus', 16)} Gerar relatório</button><button type="button" class="btn btn--secondary" data-mp-atualizar>${icon('refresh', 16)} Atualizar lista</button></form></section>` +
    `<section class="card mt-2"><h3>Relatórios gerados</h3><div data-mp-lista></div></section>` + ajuda;
  corpo.querySelector('[data-mp-atualizar]').onclick = () => ctx.recarregar();
  corpo.querySelector('[data-mp-gerar]').onsubmit = async (ev) => {
    ev.preventDefault();
    const f = new FormData(ev.currentTarget), botao = ev.currentTarget.querySelector('button');
    botao.disabled = true;
    try { const x = await chamar(ctx, 'gerar', { inicio: f.get('inicio'), fim: f.get('fim') }); ctx.aviso(x.mensagem); ctx.recarregar(); }
    catch (e) { ctx.falha(e); } finally { botao.disabled = false; }
  };
  tabelaViva(corpo.querySelector('[data-mp-lista]'), [
    { chave: 'periodo', titulo: 'Período', valor: (x) => x.inicio || '', html: (x) => esc(`${dia(x.inicio)} a ${dia(x.fim)}`) },
    { chave: 'criado', titulo: 'Gerado em', classe: 'nowrap', valor: (x) => x.criado || '', html: (x) => esc(x.criado ? dataHora(x.criado) : '—') },
    { chave: 'origem', titulo: 'Origem', html: (x) => esc(x.origem === 'schedule' ? 'Agendado' : x.origem === 'manual' ? 'Gerado aqui ou no site' : x.origem || '—') },
    { chave: 'situacao', titulo: 'Situação', html: (x) => { const [s, t] = SITUACAO[x.situacao] || [x.situacao || '—', 'neutral']; return badge(s, t); } },
    { chave: 'abrir', titulo: '', html: (x) => (x.arquivo && /\.csv$/i.test(x.arquivo) && (SITUACAO[x.situacao]?.[1] ?? 'success') === 'success'
      ? `<button class="btn btn--secondary btn--sm" data-mp-abrir="${esc(x.arquivo)}">${icon('eye', 14)} Abrir</button>` : '<span class="muted">—</span>') },
  ], r.relatorios, { vazio: 'Nenhum relatório ainda. Escolha o período e clique em "Gerar relatório".' });
  corpo.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-mp-abrir]');
    if (b) { aberto = b.dataset.mpAbrir; ctx.recarregar(); }
  });
}

async function relatorio(corpo, ctx) {
  let r;
  try { r = await chamar(ctx, 'ler', { arquivo: aberto }); }
  catch (e) {
    if (!ctx.ativo()) return;
    corpo.innerHTML = `<button class="btn btn--secondary" data-mp-voltar>${icon('chevron', 16).replace('<svg', '<svg class="gira"')} Voltar</button>` + empty({ icone: 'alert', titulo: 'Não foi possível abrir o relatório', texto: esc(e.message) });
    corpo.querySelector('[data-mp-voltar]').onclick = () => { aberto = null; ctx.recarregar(); };
    return;
  }
  if (!ctx.ativo()) return;
  const s = r.resumo, selo = r.exemplo ? ' ' + badge('Exemplo local: não é a sua conta', 'warning') : '';
  const voltar = `<button class="btn btn--secondary" data-mp-voltar>${icon('chevron', 16).replace('<svg', '<svg class="gira"')} Voltar à lista</button>`;
  const ligado = (x) => (x.pedido ? `<a href="#/pedidos?busca=${encodeURIComponent(x.pedido)}" class="mono">#${esc(x.pedido)}</a>`
    : x.avulso ? `<span title="Pix avulso">Pix avulso · ${esc(x.avulso)}</span>` : x.referencia ? '<span class="muted">Fora da loja</span>' : '<span class="muted">—</span>');
  let html = `<div class="toolbar">${voltar}<span class="muted mono">${esc(r.arquivo)}</span>${selo}</div>`;
  if (r.tipo === 'liberacoes') {
    const confere = s.total_relatorio == null || s.total_relatorio === s.saldo_calculado;
    html += '<div class="kpis mt-2">' +
      kpi('Saldo no início', brl(s.saldo_inicial), 'Saldo disponível no primeiro dia do relatório') +
      kpi('Liberado', brl(s.liberado), `${num(s.quantidade)} movimentos liberados no período`) +
      kpi('Saídas', brl(s.saidas), 'Saques, estornos e débitos do período') +
      kpi('Tarifas do Mercado Pago', brl(s.tarifas), 'Já descontadas do que foi liberado') +
      kpi('Saldo no fim', brl(s.saldo_disponivel ?? s.saldo_calculado), s.saldo_disponivel != null ? 'Informado pelo Mercado Pago no relatório' : 'Início + liberado − saídas') +
      '</div>' +
      (confere ? '' : `<div class="notice notice--warning mt-2">${icon('alert', 18)}<div>A linha "total" do relatório (${esc(brl(s.total_relatorio))}) não bate com a conta início + liberado − saídas (${esc(brl(s.saldo_calculado))}). Confira o arquivo no site do Mercado Pago.</div></div>`);
  } else {
    const tipos = Object.entries(s.por_tipo).sort((a, b) => b[1].quantidade - a[1].quantidade);
    html += '<div class="kpis mt-2">' +
      kpi('Bruto', brl(s.bruto), `${num(s.quantidade)} movimentos no período`) +
      kpi('Tarifas', brl(s.tarifa), 'Tarifa do Mercado Pago, parcelamento, frete e impostos') +
      kpi('Líquido', brl(s.liquido), 'O que efetivamente entrou ou saiu do saldo') +
      '</div>' +
      `<section class="card mt-2"><h3>Por tipo de movimento</h3><div class="mp-tipos">${tipos.map(([k, t]) =>
        `<div><b>${esc(MOVIMENTO[k] || k)}</b><span>${num(t.quantidade)} · bruto ${esc(brl(t.bruto))} · líquido ${esc(brl(t.liquido))}</span></div>`).join('')}</div></section>`;
  }
  const daLoja = r.itens.filter((x) => x.da_loja).length;
  html += `<section class="card mt-2"><h3>Movimentos</h3><p class="muted"><small>${num(daLoja)} de ${num(r.itens.length)} ligados a um pedido ou Pix avulso da loja pela referência enviada na cobrança.` +
    `${r.cortado ? ' A lista mostra os primeiros 1.500; os totais acima consideram o arquivo inteiro.' : ''}</small></p><div data-mp-itens></div></section>`;
  corpo.innerHTML = html;
  corpo.querySelector('[data-mp-voltar]').onclick = () => { aberto = null; ctx.recarregar(); };
  const colunas = r.tipo === 'liberacoes' ? [
    { chave: 'data', titulo: 'Liberado em', classe: 'nowrap', valor: (x) => x.data || '', html: (x) => esc(x.data ? dataHora(x.data) : '—') },
    { chave: 'descricao', titulo: 'Descrição', html: (x) => esc(x.descricao || '—') },
    { chave: 'bruto', titulo: 'Bruto', classe: 'num', valor: (x) => x.bruto, html: (x) => (x.bruto ? esc(brl(x.bruto)) : '<span class="muted">—</span>') },
    { chave: 'tarifa', titulo: 'Tarifa', classe: 'num', valor: (x) => x.tarifa, html: (x) => (x.tarifa ? esc(brl(x.tarifa)) : '<span class="muted">—</span>') },
    { chave: 'liquido', titulo: 'Entrou / saiu', classe: 'num', valor: (x) => x.credito - x.debito, html: (x) => `<b class="${x.debito > x.credito ? 'neg' : ''}">${esc(brl(x.credito - x.debito))}</b>` },
    { chave: 'pedido', titulo: 'Na loja', html: ligado },
  ] : [
    { chave: 'data', titulo: 'Data', classe: 'nowrap', valor: (x) => x.data || '', html: (x) => esc(x.data ? dataHora(x.data) : '—') },
    { chave: 'tipo', titulo: 'Movimento', html: (x) => esc(MOVIMENTO[x.tipo] || x.tipo) },
    { chave: 'forma', titulo: 'Forma', html: (x) => esc(x.forma || '—') },
    { chave: 'bruto', titulo: 'Bruto', classe: 'num', valor: (x) => x.bruto, html: (x) => esc(brl(x.bruto)) },
    { chave: 'tarifa', titulo: 'Tarifa', classe: 'num', valor: (x) => x.tarifa, html: (x) => (x.tarifa ? esc(brl(x.tarifa)) : '<span class="muted">—</span>') },
    { chave: 'liquido', titulo: 'Líquido', classe: 'num', valor: (x) => x.liquido, html: (x) => `<b class="${x.liquido < 0 ? 'neg' : ''}">${esc(brl(x.liquido))}</b>` },
    { chave: 'liberacao', titulo: 'Liberação', classe: 'nowrap', valor: (x) => x.liberacao || '', html: (x) => esc(x.liberacao ? dia(x.liberacao) : '—') },
    { chave: 'pedido', titulo: 'Na loja', html: ligado },
  ];
  tabelaViva(corpo.querySelector('[data-mp-itens]'), colunas, r.itens, { vazio: 'O relatório não tem movimentos neste período.' });
}
