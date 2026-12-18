// Financeiro → Sócios e repasses (migração 060): acerto por sócio, fechamento mensal, lançamentos e divisão do lucro.
// Todo cálculo e toda regra ficam no banco (sc_socios). Nada aqui move dinheiro: o painel só registra o que já foi pago.
import { esc, icon, brl, num, badge, dataHora, cabecalho, campo, empty, painelLateral, carregando, skeleton } from './ui.js';
import { exportar } from './relatorios.js';
import { TIPOS, CATEGORIAS, COLUNAS_CSV, centavos, percentual, decimal, pct, dividir, nomeMes, somarMes, diaBr, linhasCsv } from './socios-calc.mjs';

const ABAS = [['acerto', 'Acerto'], ['mes', 'Fechamento'], ['lancamentos', 'Lançamentos'], ['divisao', 'Sócios']];
const TOM = { aporte: 'info', despesa_socio: 'warning', reembolso: 'neutral', devolucao_aporte: 'neutral', repasse: 'success', despesa_empresa: 'warning', estorno: 'danger', ajuste: 'info', lucro: 'success' };
const SITUACAO = { fechado: ['Fechado', 'success'], em_andamento: ['Em andamento', 'info'], a_fechar: ['Pronto para conferir e fechar', 'warning'], aguarda_anterior: ['Feche o mês anterior primeiro', 'neutral'], antes_do_inicio: ['Antes do primeiro fechamento', 'neutral'] };
const LIMITE_ARQUIVO = 3 * 1024 * 1024;
let aba = 'acerto', mes = null, quem = '', limite = 50;

const api = (ctx, acao, dados = {}) => ctx.request('/rest/v1/rpc/sc_socios', { acao, dados });
const valor = (c, extra = '') => `<span class="soc-valor${c < 0 ? ' is-negativo' : ''}${extra}">${esc(brl(c))}</span>`;
const nomeTipo = (x) => TIPOS[x.tipo]?.[0] ?? x.tipo;

export async function socios(box, ctx) {
  let r;
  try { r = await api(ctx, 'resumo', mes ? { mes } : {}); }
  catch (e) {
    if (!ctx.ativo()) return;
    const falta = e.status === 404 || ['PGRST202', '42883'].includes(e.code);
    box.innerHTML = cabecalho('Sócios e repasses') + (falta
      ? empty({ icone: 'db', titulo: 'Falta rodar a migração 060', texto: 'Rode <span class="mono">db/migrations/060_socios_repasses.sql</span> no SQL Editor do Supabase.' })
      : empty({ icone: 'alert', titulo: 'Não foi possível carregar', texto: esc(e.message), acao: '<button type="button" class="btn btn--secondary" data-tentar>Tentar de novo</button>' }));
    const b = box.querySelector('[data-tentar]');
    if (b) b.onclick = () => ctx.recarregar();
    return;
  }
  if (!ctx.ativo()) return;
  mes = r.mes;
  box.innerHTML = cabecalho('Sócios e repasses', 'Quanto cada sócio investiu, quanto tem a receber e o que falta pagar.',
    r.acerto.length ? `<button type="button" class="btn btn--primary" data-novo>${icon('plus', 16)} Novo lançamento</button>` : '') +
    `<div class="tabs soc-abas" role="tablist">${ABAS.map(([k, t]) => `<button type="button" role="tab" data-aba="${k}" aria-selected="${aba === k}">${esc(t)}</button>`).join('')}</div><div data-corpo class="mt-2 soc"></div>`;
  for (const b of box.querySelectorAll('[data-aba]')) b.onclick = () => { aba = b.dataset.aba; ctx.recarregar(); };
  const novo = box.querySelector('[data-novo]');
  if (novo) novo.onclick = () => lancar(ctx, r);
  const corpo = box.querySelector('[data-corpo]');
  if (!r.acerto.length && aba !== 'divisao' && aba !== 'mes') {
    corpo.innerHTML = empty({ icone: 'users', titulo: 'Nenhum sócio cadastrado', texto: r.gestor ? 'Cadastre os sócios e o percentual de cada um para começar.' : 'Peça a um administrador para cadastrar os sócios.',
      acao: r.gestor ? '<button type="button" class="btn btn--primary" data-ir="divisao">Cadastrar sócios</button>' : '' });
    ligarIr(corpo, ctx);
    return;
  }
  return { acerto: telaAcerto, mes: telaMes, lancamentos: telaLancamentos, divisao: telaDivisao }[aba](corpo, ctx, r);
}

function ligarIr(corpo, ctx) {
  for (const b of corpo.querySelectorAll('[data-ir]')) b.onclick = () => { aba = b.dataset.ir; if (b.dataset.mes) mes = b.dataset.mes; if (b.dataset.socio !== undefined) quem = b.dataset.socio; ctx.recarregar(); };
}

// ---------------------------------------------------------------- Acerto por sócio
function telaAcerto(corpo, ctx, r) {
  const linha = (t, v, ajuda = '') => `<div><dt>${t}${ajuda ? `<small>${ajuda}</small>` : ''}</dt><dd>${valor(v)}</dd></div>`;
  const total = r.acerto.reduce((s, x) => s + x.a_pagar, 0);
  const proximo = r.ultimo_fechado ? somarMes(r.ultimo_fechado, 1) : null;
  const pendente = proximo ? proximo < r.mes_atual : true;
  corpo.innerHTML = `<div class="soc-total card"><div><span>Total a pagar aos sócios</span><strong>${esc(brl(total))}</strong></div>` +
    `<div><span>Reserva guardada na empresa</span><strong>${esc(brl(r.reserva_total))}</strong></div>` +
    `<div><span>Último mês fechado</span><strong>${esc(r.ultimo_fechado ? nomeMes(r.ultimo_fechado) : 'Nenhum')}</strong></div></div>` +
    (pendente ? `<div class="notice mt-2">${icon('info', 18)}<div>${proximo ? `${esc(nomeMes(proximo)[0].toUpperCase() + nomeMes(proximo).slice(1))} ainda não foi fechado.` : 'Nenhum mês foi fechado ainda.'} O lucro só entra no acerto depois do fechamento. ` +
      `<button type="button" class="link-btn" data-ir="mes" data-mes="${esc(proximo || somarMes(r.mes_atual, -1))}">Conferir o mês</button></div></div>` : '') +
    `<div class="soc-cartoes mt-2">${r.acerto.map((x) => `<section class="card soc-socio"><div class="card-head"><h2>${esc(x.nome)}</h2>${x.ativo ? '' : badge('Inativo', 'neutral')}</div><div class="card-body">` +
      `<div class="soc-saldo"><span>Falta pagar</span><strong>${esc(brl(x.a_pagar))}</strong></div><dl class="soc-linhas">` +
      linha('Lucro apurado', x.lucro, 'Soma dos meses fechados') + linha('Lucro já repassado', x.repassado) +
      (x.saldo_lucro < 0 ? linha('Lucro adiantado', -x.saldo_lucro, 'Será abatido dos próximos meses') : linha('Lucro a receber', x.saldo_lucro)) +
      linha('Reembolso pendente', x.reembolso_pendente, `${esc(brl(x.reembolsos))} de ${esc(brl(x.despesas))} já devolvidos`) +
      linha('Investido na empresa', x.investido, x.devolucoes ? `${esc(brl(x.aportes))} em aportes, ${esc(brl(x.devolucoes))} devolvidos` : 'Não entra no saldo a pagar') +
      `</dl><div class="soc-acoes"><button type="button" class="btn btn--primary btn--sm" data-pagar="${esc(x.id)}">Registrar repasse</button>` +
      (x.reembolso_pendente > 0 ? `<button type="button" class="btn btn--secondary btn--sm" data-reembolsar="${esc(x.id)}">Registrar reembolso</button>` : '') +
      `<button type="button" class="btn btn--ghost btn--sm" data-ir="lancamentos" data-socio="${esc(x.id)}">Ver extrato</button></div></div></section>`).join('')}</div>` +
    `<p class="muted mt-2"><small>Registrar um repasse não transfere dinheiro. Faça o Pix no banco e anote aqui.</small></p>`;
  ligarIr(corpo, ctx);
  for (const b of corpo.querySelectorAll('[data-pagar]')) b.onclick = () => lancar(ctx, r, { tipo: 'repasse', socio: b.dataset.pagar });
  for (const b of corpo.querySelectorAll('[data-reembolsar]')) b.onclick = () => lancar(ctx, r, { tipo: 'reembolso', socio: b.dataset.reembolsar });
}

// ---------------------------------------------------------------- Fechamento do mês
function telaMes(corpo, ctx, r) {
  const a = r.apuracao, fechado = r.situacao === 'fechado', [st, tom] = SITUACAO[r.situacao] || [r.situacao, 'neutral'];
  const soma = (t, v, ajuda = '') => `<div class="${v < 0 ? 'is-menos' : ''}"><dt>${t}${ajuda ? `<small>${ajuda}</small>` : ''}</dt><dd>${valor(v)}</dd></div>`;
  const resultado = (t, v, c = '') => `<div class="is-total ${c}"><dt>${t}</dt><dd>${valor(v)}</dd></div>`;
  const fator = (n) => (n ? -n : 0);
  const reserva = fechado ? r.fechamento.reserva_cents : 0;
  const partes = (lista) => (lista.length ? `<dl class="soc-linhas">${lista.map((p) => `<div><dt>${esc(p.nome)}<small>${esc(pct(p.percentual_bp))}</small></dt><dd>${valor(p.valor)}</dd></div>`).join('')}</dl>`
    : `<p class="muted">Sem divisão cadastrada para este mês. ${r.gestor ? '<button type="button" class="link-btn" data-ir="divisao">Cadastrar percentuais</button>' : ''}</p>`);
  const IR = { trafego: ['#/trafego', 'Abrir Tráfego pago'] };

  corpo.innerHTML = `<div class="soc-mes"><button type="button" class="btn btn--icon btn--secondary soc-volta" data-passo="-1" aria-label="Mês anterior">${icon('chevron', 18)}</button>` +
    `<label class="field"><input type="month" aria-label="Mês" data-mes value="${esc(r.mes)}" max="${esc(r.mes_atual)}" min="2020-01"></label>` +
    `<button type="button" class="btn btn--icon btn--secondary" data-passo="1" aria-label="Próximo mês"${r.mes >= r.mes_atual ? ' disabled' : ''}>${icon('chevron', 18)}</button>` +
    `${badge(st, tom)}${(fechado ? r.fechamento.provisorio : a.provisorio) ? badge('Provisório', 'warning') : ''}</div>` +
    (a.pendencias.length ? `<div class="notice notice--warning mt-2">${icon('alert', 18)}<div><b>${fechado ? 'Este mês foi fechado com pendências:' : 'O resultado ainda é provisório:'}</b><ul class="soc-lista">` +
      a.pendencias.map((p) => `<li>${esc(p.texto)}${!fechado && IR[p.ir] ? ` <a class="link-btn" href="${IR[p.ir][0]}">${IR[p.ir][1]}</a>` : ''}</li>`).join('') + '</ul></div></div>' : '') +
    (a.avisos.length ? `<div class="notice mt-2">${icon('info', 18)}<div>${a.avisos.map(esc).join('<br>')}</div></div>` : '') +
    `<div class="grid-2 mt-2"><section class="card"><div class="card-head"><h2>Resultado de ${esc(nomeMes(r.mes))}</h2></div><div class="card-body"><dl class="soc-linhas soc-conta">` +
    soma('Vendas da loja', a.vendas_loja, `${num(a.pedidos)} pagamento(s), pela data em que foram pagos`) +
    (a.vendas_avulsas || a.avulsas_qtd ? soma('Pix avulsos', a.vendas_avulsas, `${num(a.avulsas_qtd)} fora de pedidos`) : '') +
    soma('Estornos', fator(a.estornos), a.estornos_qtd ? `${num(a.estornos_qtd)} no mês em que o dinheiro voltou` : '') + resultado('Receita', a.receita) +
    soma('Custo dos produtos', fator(a.custo_produtos)) + soma('Taxas de pagamento', fator(a.taxas), a.taxas_reais ? 'Valor real informado' : 'Pelas taxas configuradas') +
    (a.impostos ? soma('Impostos', fator(a.impostos), 'Pelo percentual configurado') : '') + soma('Frete e envio', fator(a.frete), a.frete_real ? 'Valor real informado' : 'Estimado') +
    soma('Anúncios', fator(a.anuncios)) + (a.custo_fixo ? soma('Custo fixo mensal', fator(a.custo_fixo), 'Valor mensal de Tráfego pago') : '') +
    soma('Despesas da empresa', fator(a.despesas_empresa)) + soma('Despesas pagas por sócios', fator(a.despesas_socios), 'O reembolso não desconta de novo') +
    (a.ajustes ? soma('Ajustes', a.ajustes) : '') + resultado(a.lucro < 0 ? 'Prejuízo' : 'Lucro', a.lucro, 'is-final') + '</dl>' +
    (!fechado ? `<button type="button" class="btn btn--ghost btn--sm mt-1" data-reais>${icon('edit', 15)} Informar taxas e frete reais</button>` : '') +
    (r.relatorios !== null && r.relatorios !== a.receita ? `<p class="muted mt-1"><small>A tela Relatórios mostra ${esc(brl(r.relatorios))} no mesmo mês. Ela tira a venda estornada do mês em que foi feita e soma todo Pix avulso como venda.</small></p>` : '') +
    `</div></section><section class="card"><div class="card-head"><h2>${fechado ? 'Divisão do lucro' : 'Como ficaria a divisão'}</h2></div><div class="card-body"><dl class="soc-linhas">` +
    soma(a.lucro < 0 ? 'Prejuízo do mês' : 'Lucro do mês', a.lucro) + (r.prejuizo_anterior ? soma('Prejuízo de meses anteriores', -r.prejuizo_anterior, 'Abatido antes de dividir') : '') +
    (fechado ? soma('Reserva para o caixa', fator(reserva)) : '') + resultado('Para dividir', fechado ? r.fechamento.distribuido_cents : r.disponivel) + '</dl>' +
    (!fechado && r.disponivel > 0 && r.gestor && r.situacao === 'a_fechar' ? `<div class="mt-2">${campo('Reserva para o caixa (R$)', '<input data-reserva inputmode="decimal" value="0,00" autocomplete="off">', 'Sai do lucro antes da divisão e fica na empresa.')}</div>` : '') +
    `<div data-partes class="mt-2">${partes(r.partes)}</div>` + acoesMes(r, fechado) + '</div></section></div>' + blocoPix(r, fechado) +
    (r.versoes.length ? `<section class="card mt-2"><div class="card-head"><h2>Versões anteriores deste mês</h2></div><div class="card-body"><ul class="soc-lista">${r.versoes.map((v) =>
      `<li>Fechado em ${esc(dataHora(v.fechado_em))} com ${esc(brl(v.lucro))}. Reaberto em ${esc(dataHora(v.reaberto_em))}: ${esc(v.motivo)}</li>`).join('')}</ul></div></section>` : '') +
    (r.meses.length ? `<section class="card mt-2"><div class="card-head"><h2>Meses fechados</h2></div><div class="card-body"><div class="table-wrap"><table class="table table--cards"><thead><tr><th>Mês</th><th class="num">Resultado</th><th class="num">Reserva</th><th class="num">Dividido</th><th class="num">Prejuízo a abater</th></tr></thead><tbody>` +
      r.meses.map((m) => `<tr><td data-label="Mês"><button type="button" class="link-btn" data-ir="mes" data-mes="${esc(m.mes)}">${esc(nomeMes(m.mes))}</button>${m.provisorio ? ' ' + badge('Provisório', 'warning') : ''}</td><td class="num" data-label="Resultado">${valor(m.lucro)}</td><td class="num" data-label="Reserva">${valor(m.reserva)}</td><td class="num" data-label="Dividido">${valor(m.distribuido)}</td><td class="num" data-label="Prejuízo a abater">${valor(m.prejuizo_final)}</td></tr>`).join('') + '</tbody></table></div></div></section>' : '') +
    regras();

  ligarIr(corpo, ctx);
  const ir = (m) => { if (m && m <= r.mes_atual && m >= '2020-01') { mes = m; ctx.recarregar(); } };
  corpo.querySelector('[data-mes]:is(input)').onchange = (e) => ir(e.target.value);
  for (const b of corpo.querySelectorAll('[data-passo]')) b.onclick = () => ir(somarMes(r.mes, Number(b.dataset.passo)));
  const campoReserva = corpo.querySelector('[data-reserva]');
  if (campoReserva) campoReserva.oninput = () => {
    const c = centavos(campoReserva.value || '0');
    const invalida = c === null || c > r.disponivel;
    campoReserva.setCustomValidity(invalida ? 'A reserva precisa ser um valor até ' + brl(r.disponivel) + '.' : '');
    if (!invalida) { corpo.querySelector('[data-partes]').innerHTML = partes(dividir(r.disponivel - c, r.partes)); ligarIr(corpo.querySelector('[data-partes]'), ctx); }
  };
  const reais = corpo.querySelector('[data-reais]');
  if (reais) reais.onclick = () => formulario(ctx, {
    titulo: 'Taxas e frete reais de ' + nomeMes(r.mes), subtitulo: 'Total do mês, conforme o extrato. Em branco, vale a estimativa.',
    corpo: campo('Taxas de pagamento (R$)', `<input name="taxas" inputmode="decimal" autocomplete="off" value="${r.valores_reais?.taxas != null ? decimal(r.valores_reais.taxas) : ''}">`, 'Estimado: ' + esc(brl(a.taxas_estimadas))) +
      campo('Frete e envio (R$)', `<input name="frete" inputmode="decimal" autocomplete="off" value="${r.valores_reais?.frete != null ? decimal(r.valores_reais.frete) : ''}">`, 'Estimado: ' + esc(brl(a.frete_estimado))),
    ok: 'Salvar', pronto: 'Valores salvos.',
    enviar: (f) => {
      const ler = (n, t) => { const s = f.get(n).trim(); if (!s) return ''; const c = centavos(s); if (c === null) throw Error(t + ': valor inválido. Use 1.234,56.'); return String(c); };
      return api(ctx, 'salvar_mes', { mes: r.mes, taxas_cents: ler('taxas', 'Taxas'), frete_cents: ler('frete', 'Frete') });
    } });
  const fechar = corpo.querySelector('[data-fechar-mes]');
  if (fechar) fechar.onclick = () => {
    if (campoReserva && !campoReserva.reportValidity()) return;
    const res = campoReserva ? centavos(campoReserva.value || '0') : 0;
    formulario(ctx, {
      titulo: 'Fechar ' + nomeMes(r.mes) + '?', subtitulo: 'Os números e os percentuais ficam guardados e não mudam mais.',
      corpo: `<dl class="soc-linhas">${soma(a.lucro < 0 ? 'Prejuízo do mês' : 'Lucro do mês', a.lucro)}${r.prejuizo_anterior ? soma('Prejuízo anterior', -r.prejuizo_anterior) : ''}${soma('Reserva para o caixa', fator(res))}</dl>${partes(dividir(r.disponivel - res, r.partes))}` +
        (a.provisorio ? `<label class="check soc-check"><input type="checkbox" name="provisorio" required> <span>O resultado é provisório e tem ${num(a.pendencias.length)} pendência(s). Quero fechar assim mesmo.</span></label>` : ''),
      ok: 'Fechar mês', pronto: 'Mês fechado.',
      enviar: (f) => api(ctx, 'fechar', { mes: r.mes, lucro_visto: String(a.lucro), aceitar_provisorio: f.get('provisorio') === 'on', reserva_cents: res }) });
  };
  const reabrir = corpo.querySelector('[data-reabrir]');
  if (reabrir) reabrir.onclick = () => formulario(ctx, {
    titulo: 'Reabrir ' + nomeMes(r.mes) + '?', subtitulo: 'A versão atual fica guardada no histórico. Repasses já registrados continuam valendo.',
    corpo: campo('Motivo', '<textarea name="motivo" required minlength="5" maxlength="300"></textarea>'), ok: 'Reabrir mês', pronto: 'Mês reaberto.',
    enviar: (f) => api(ctx, 'reabrir', { mes: r.mes, motivo: f.get('motivo') }) });
  for (const b of corpo.querySelectorAll('[data-pix]')) b.onclick = () => classificar(ctx, r.pix.find((p) => p.id === b.dataset.pix));
}

function acoesMes(r, fechado) {
  if (fechado) return `<p class="muted mt-2"><small>Fechado em ${esc(dataHora(r.fechamento.fechado_em))}${r.fechamento.fechado_por ? ' por ' + esc(r.fechamento.fechado_por) : ''}.</small></p>` +
    (r.gestor && r.mes === r.ultimo_fechado ? '<button type="button" class="btn btn--secondary btn--sm mt-1" data-reabrir>Reabrir para corrigir</button>' : '');
  if (r.situacao === 'em_andamento') return '<p class="muted mt-2"><small>O mês pode ser fechado a partir do dia 1º do mês seguinte.</small></p>';
  if (r.situacao === 'aguarda_anterior') return `<p class="muted mt-2"><small>Os meses são fechados em ordem. <button type="button" class="link-btn" data-ir="mes" data-mes="${esc(somarMes(r.ultimo_fechado, 1))}">Ir para ${esc(nomeMes(somarMes(r.ultimo_fechado, 1)))}</button></small></p>`;
  if (r.situacao === 'antes_do_inicio') return '<p class="muted mt-2"><small>Este mês é anterior ao primeiro fechamento e não entra no acerto.</small></p>';
  if (!r.gestor) return '<p class="muted mt-2"><small>O fechamento é feito por um administrador.</small></p>';
  return `<button type="button" class="btn btn--primary mt-2" data-fechar-mes>Fechar ${esc(nomeMes(r.mes))}</button>`;
}

const PIX = { venda: ['Venda', 'success'], pedido: ['De um pedido', 'info'], nao_venda: ['Não é venda', 'neutral'] };
function blocoPix(r, fechado) {
  if (!r.pix.length) return '';
  return `<section class="card mt-2"><div class="card-head"><div><h2>Pix avulsos do mês</h2><p>Um Pix avulso que paga um pedido já registrado não pode contar duas vezes. Diga o que é cada um.</p></div></div><div class="card-body"><ul class="soc-itens">` +
    r.pix.map((p) => {
      const [t, tom] = PIX[p.situacao] || ['Conferir', 'warning'];
      return `<li><div><b>${esc(brl(p.valor))}</b> ${badge(t, tom)}${p.estornado ? ' ' + badge('Estornado', 'danger') : ''}<small>${esc(dataHora(p.pago))} · ${esc(p.descricao || 'Sem descrição')}${p.pedido ? ' · pedido #' + esc(p.pedido) : ''}${p.situacao === 'venda' ? ' · custo ' + (p.custo === null ? 'não informado' : esc(brl(p.custo))) : ''}</small>` +
        (p.sugestao ? `<small class="soc-sugestao">O pedido #${esc(p.sugestao)} tem o mesmo valor e data próxima.</small>` : '') + '</div>' +
        (!fechado && !p.travado ? `<button type="button" class="btn btn--secondary btn--sm" data-pix="${esc(p.id)}">${p.situacao ? 'Alterar' : 'Classificar'}</button>` : '') + '</li>';
    }).join('') + '</ul></div></section>';
}

function classificar(ctx, p) {
  const atual = p.situacao || (p.sugestao ? 'pedido' : 'venda');
  const d = formulario(ctx, {
    titulo: 'O que é este Pix de ' + brl(p.valor) + '?', subtitulo: esc(p.descricao || ''),
    corpo: `<fieldset class="soc-opcoes" aria-label="Tipo do Pix">${[['venda', 'Uma venda que não está em Pedidos'], ['pedido', 'O pagamento de um pedido já registrado'], ['nao_venda', 'Não é venda (teste, transferência, acerto)']].map(([v, t]) =>
      `<label class="check"><input type="radio" name="situacao" value="${v}"${v === atual ? ' checked' : ''}> <span>${t}</span></label>`).join('')}</fieldset>` +
      `<div data-se="pedido">${campo('Número do pedido', `<input name="pedido" inputmode="numeric" autocomplete="off" value="${esc(p.pedido || p.sugestao || '')}">`)}</div>` +
      `<div data-se="venda">${campo('Custo do produto (R$)', `<input name="custo" inputmode="decimal" autocomplete="off" value="${p.custo !== null ? decimal(p.custo) : ''}">`, 'Sem o custo, o resultado do mês fica provisório.')}</div>`,
    ok: 'Salvar', pronto: 'Pix classificado.',
    enviar: (f) => {
      const custo = (f.get('custo') || '').trim(), c = custo ? centavos(custo) : null;
      if (f.get('situacao') === 'venda' && custo && c === null) throw Error('Custo inválido. Use 1.234,56.');
      return api(ctx, 'classificar_pix', { id: p.id, situacao: f.get('situacao'), pedido: f.get('pedido'), custo_cents: c === null ? '' : String(c) });
    } });
  mostrarSe(d, () => d.corpo.querySelector('[name=situacao]:checked').value);
}

const regras = () => `<details class="card soc-regras mt-2"><summary>Regras usadas nesta tela</summary><ul class="soc-lista">
  <li>O mês segue o horário de Brasília. A venda conta no dia do pagamento e o estorno no dia em que aconteceu.</li>
  <li>O estorno não devolve o custo do produto, a taxa nem o frete. Se o produto voltou ao estoque, lance um ajuste.</li>
  <li>Prejuízo não é cobrado dos sócios: é abatido do lucro dos meses seguintes antes da reserva e da divisão.</li>
  <li>O centavo que sobra na divisão vai para quem teve a maior fração. No empate, para o maior percentual e depois para o sócio mais antigo.</li>
  <li>Aporte não é receita. Devolução de aporte e reembolso não são despesa.</li>
  <li>Compra de produtos, frete, anúncios, taxas e impostos já entram pelo cálculo automático. Pagos por um sócio, geram só o reembolso.</li>
  <li>Venda ou estorno que chega depois do fechamento entra no mês aberto, uma única vez.</li>
  <li>A reserva fica na empresa e não cobre prejuízo automaticamente.</li>
  <li>Só administradores mudam percentuais, fecham e reabrem. O perfil Financeiro vê tudo e lança.</li></ul></details>`;

// ---------------------------------------------------------------- Lançamentos
async function telaLancamentos(corpo, ctx, r) {
  corpo.innerHTML = skeleton('linhas');
  let todos;
  try { todos = await api(ctx, 'extrato', quem ? { socio: quem } : {}); }
  catch (e) { if (ctx.ativo()) corpo.innerHTML = empty({ icone: 'alert', titulo: 'Não foi possível carregar os lançamentos', texto: esc(e.message) }); return; }
  if (!ctx.ativo()) return;
  const nome = r.acerto.find((s) => s.id === quem)?.nome;
  const item = (x) => `<li class="${x.anulado_em ? 'is-anulado' : ''}"><div><b>${esc(brl(x.valor))}</b> ${badge(nomeTipo(x), TOM[x.tipo] || 'neutral')}${x.anulado_em ? ' ' + badge('Anulado', 'neutral') : ''}` +
    `<small>${esc(diaBr(x.dia))} · ${esc(x.socio || 'Empresa')}${x.categoria ? ' · ' + esc(CATEGORIAS[x.categoria]?.[0] || x.categoria) : ''}${x.pedido ? ' · pedido #' + esc(x.pedido) : ''}${x.sentido ? (x.sentido === 'credito' ? ' · aumenta o resultado' : ' · diminui o resultado') : ''}</small>` +
    (x.observacao ? `<small>${esc(x.observacao)}</small>` : '') +
    (x.tipo === 'despesa_socio' && !x.anulado_em ? `<small>${x.pendente > 0 ? 'Falta reembolsar ' + esc(brl(x.pendente)) : 'Reembolsada'}${x.entra_no_resultado ? '' : ' · não entra de novo no resultado'}</small>` : '') +
    (x.anulado_em ? `<small>Motivo: ${esc(x.anulado_motivo)}</small>` : '') +
    (x.comprovantes.length ? `<div class="soc-anexos">${x.comprovantes.map((k) => `<button type="button" class="link" data-ver="${esc(k.id)}">${icon('file', 14)} ${esc(k.nome)}</button>`).join('')}</div>` : '') + '</div>' +
    (x.tipo !== 'lucro' && !x.anulado_em ? `<div class="soc-item-acoes"><button type="button" class="btn btn--ghost btn--sm" data-anexar="${esc(x.id)}">${icon('upload', 15)} Comprovante</button>${x.travado ? '' : `<button type="button" class="btn btn--ghost btn--sm" data-anular="${esc(x.id)}">Anular</button>`}</div>` : '') + '</li>';
  corpo.innerHTML = `<section class="card"><div class="toolbar"><select class="select" data-quem aria-label="Filtrar por sócio"><option value="">Todos os sócios</option>${r.acerto.map((s) => `<option value="${esc(s.id)}"${s.id === quem ? ' selected' : ''}>${esc(s.nome)}</option>`).join('')}</select>` +
    `<button type="button" class="btn btn--secondary" data-csv${todos.length ? '' : ' disabled'}>${icon('download', 16)} Baixar CSV</button></div><div class="card-body">` +
    (todos.length ? `<ul class="soc-itens">${todos.slice(0, limite).map(item).join('')}</ul>${todos.length > limite ? `<button type="button" class="btn btn--secondary mt-2" data-mais>Mostrar mais (${num(todos.length - limite)})</button>` : ''}`
      : empty({ icone: 'list', titulo: 'Nenhum lançamento', texto: 'Aportes, despesas adiantadas, reembolsos e repasses aparecem aqui.' })) + '</div></section>';
  corpo.querySelector('[data-quem]').onchange = (e) => { quem = e.target.value; limite = 50; ctx.recarregar(); };
  corpo.querySelector('[data-csv]').onclick = () => exportar('extrato-socios' + (nome ? '-' + nome.normalize('NFD').replace(/[^\w ]/g, '').trim().replace(/\s+/g, '-').toLowerCase() : '') + '-' + r.hoje, COLUNAS_CSV, linhasCsv(todos));
  const mais = corpo.querySelector('[data-mais]');
  if (mais) mais.onclick = () => { limite += 100; ctx.recarregar(); };
  for (const b of corpo.querySelectorAll('[data-ver]')) b.onclick = () => carregando(b, async () => { try { await baixarComprovante(ctx, b.dataset.ver); } catch (e) { ctx.falha(e); } });
  for (const b of corpo.querySelectorAll('[data-anexar]')) b.onclick = () => formulario(ctx, {
    titulo: 'Anexar comprovante', corpo: campoArquivo(true), ok: 'Anexar', pronto: 'Comprovante anexado.', enviar: (f) => anexar(ctx, b.dataset.anexar, f.get('arquivo')) });
  for (const b of corpo.querySelectorAll('[data-anular]')) b.onclick = () => formulario(ctx, {
    titulo: 'Anular este lançamento?', subtitulo: 'Ele sai das contas e continua no extrato, com o motivo.', corpo: campo('Motivo', '<textarea name="motivo" required minlength="5" maxlength="300"></textarea>'),
    ok: 'Anular', perigo: true, pronto: 'Lançamento anulado.', enviar: (f) => api(ctx, 'anular', { id: b.dataset.anular, motivo: f.get('motivo') }) });
}

// ---------------------------------------------------------------- Novo lançamento
async function lancar(ctx, r, inicial = {}) {
  let despesas = [];
  try { despesas = (await api(ctx, 'extrato')).filter((x) => x.tipo === 'despesa_socio' && !x.anulado_em && x.pendente > 0); } catch (e) { ctx.falha(e); return; }
  if (!ctx.ativo()) return;
  const id = crypto.randomUUID(); // mesmo número em um novo clique: o banco não grava duas vezes
  const tipos = Object.entries(TIPOS).filter(([k]) => k !== 'lucro');
  const s0 = inicial.socio || (r.acerto.length === 1 ? r.acerto[0].id : '');
  const opcoes = (lista, sel, vazio) => `<option value="">${vazio}</option>` + lista.map(([v, t]) => `<option value="${esc(v)}"${v === sel ? ' selected' : ''}>${esc(t)}</option>`).join('');
  const d = formulario(ctx, {
    titulo: 'Novo lançamento', subtitulo: 'Só registra o que já aconteceu. Não transfere dinheiro.',
    corpo: campo('Tipo', `<select name="tipo" required>${opcoes(tipos.map(([k, v]) => [k, v[0]]), inicial.tipo, 'Escolha')}</select>`, '<span data-explica></span>') +
      `<div data-se="aporte despesa_socio devolucao_aporte repasse">${campo('Sócio', `<select name="socio" required>${opcoes(r.acerto.map((s) => [s.id, s.nome + (s.ativo ? '' : ' (inativo)')]), s0, 'Escolha')}</select>`, '<span data-saldo></span>')}</div>` +
      `<div data-se="reembolso">${despesas.length ? campo('Despesa reembolsada', `<select name="despesa" required>${opcoes(despesas.map((x) => [x.id, `${x.socio} · ${diaBr(x.dia)} · ${x.observacao || ''} · falta ${brl(x.pendente)}`]), despesas.find((x) => x.socio_id === inicial.socio)?.id, 'Escolha')}</select>`) : '<p class="muted">Nenhuma despesa de sócio aguardando reembolso.</p>'}</div>` +
      `<div data-se="estorno">${campo('Número do pedido', '<input name="pedido" inputmode="numeric" required autocomplete="off">', 'Estornos feitos pelo gateway entram sozinhos. Lance só o que foi devolvido por fora.')}</div>` +
      `<div data-se="ajuste">${campo('Efeito no resultado', '<select name="sentido" required><option value="">Escolha</option><option value="credito">Aumenta o lucro</option><option value="debito">Diminui o lucro</option></select>')}</div>` +
      `<div class="soc-duas">${campo('Valor (R$)', '<input name="valor" inputmode="decimal" placeholder="0,00" required autocomplete="off">')}${campo('Data', `<input type="date" name="dia" value="${esc(r.hoje)}" max="${esc(r.hoje)}" required>`)}</div>` +
      `<div data-se="despesa_socio despesa_empresa">${campo('Categoria', `<select name="categoria" required>${opcoes(Object.entries(CATEGORIAS).map(([k, v]) => [k, v[0]]), '', 'Escolha')}</select>`, '<span data-cat></span>')}</div>` +
      `<div data-se="despesa_socio"><label class="check soc-check"><input type="checkbox" name="entra"> <span>Descontar esta despesa do resultado do mês</span></label></div>` +
      `<div data-se="repasse"><label class="check soc-check"><input type="checkbox" name="antecipacao"> <span>É adiantamento de lucro (passa do que há a receber)</span></label></div>` +
      campo('Observação', '<textarea name="observacao" maxlength="500"></textarea>') + campoArquivo(false),
    ok: 'Registrar', pronto: 'Lançamento registrado.',
    enviar: async (f) => {
      const c = centavos(f.get('valor'));
      if (!c) throw Error('Valor inválido. Use 1.234,56.');
      const arquivo = f.get('arquivo');
      const pronto = arquivo?.size ? await prepararArquivo(arquivo) : null; // recusa o arquivo antes de gravar o lançamento
      const t = f.get('tipo');
      await api(ctx, 'lancar', { id, tipo: t, valor_cents: c, dia: f.get('dia'), observacao: f.get('observacao'), socio: f.get('socio') || '', despesa: f.get('despesa') || '', pedido: f.get('pedido') || '',
        sentido: f.get('sentido') || '', categoria: f.get('categoria') || '', antecipacao: f.get('antecipacao') === 'on', ...(t === 'despesa_socio' ? { entra_no_resultado: f.get('entra') === 'on' } : {}) });
      if (pronto) { try { await api(ctx, 'anexar', { id, ...pronto }); } catch (e) { throw Object.assign(Error('O lançamento foi gravado, mas o comprovante não subiu: ' + e.message + ' Tente de novo em Lançamentos.'), { gravado: true }); } }
    } });
  const q = (n) => d.corpo.querySelector(n);
  const atualizar = () => {
    const t = q('[name=tipo]').value, s = r.acerto.find((x) => x.id === q('[name=socio]').value), cat = CATEGORIAS[q('[name=categoria]').value];
    q('[data-explica]').textContent = TIPOS[t]?.[2] || '';
    q('[data-saldo]').textContent = !s ? '' : t === 'repasse' ? `Lucro a receber: ${brl(Math.max(s.saldo_lucro, 0))}` : t === 'devolucao_aporte' ? `Investido: ${brl(s.investido)}` : '';
    q('[data-cat]').textContent = !cat ? '' : cat[1] ? (t === 'despesa_empresa' ? 'Este custo já entra sozinho no resultado: não precisa lançar.' : 'Este custo já entra sozinho no resultado. Fica só o reembolso ao sócio.') : '';
  };
  mostrarSe(d, () => q('[name=tipo]').value);
  q('[name=categoria]').addEventListener('change', (e) => { q('[name=entra]').checked = CATEGORIAS[e.target.value] ? !CATEGORIAS[e.target.value][1] : false; });
  d.corpo.addEventListener('change', atualizar);
  atualizar();
}

/** Mostra só os blocos data-se do tipo escolhido; os escondidos ficam desativados (não validam nem são enviados). */
function mostrarSe(d, tipo) {
  const aplicar = () => {
    const t = tipo();
    for (const el of d.corpo.querySelectorAll('[data-se]')) {
      el.hidden = !el.dataset.se.split(' ').includes(t);
      for (const i of el.querySelectorAll('input, select, textarea')) i.disabled = el.hidden;
    }
  };
  d.corpo.addEventListener('change', aplicar);
  aplicar();
}

// ---------------------------------------------------------------- Comprovante (privado: só sai pela consulta autenticada)
const campoArquivo = (obrigatorio) => campo(obrigatorio ? 'Arquivo' : 'Comprovante (opcional)', `<input type="file" name="arquivo" accept="application/pdf,image/jpeg,image/png,image/webp"${obrigatorio ? ' required' : ''}>`, 'PDF ou foto, até 3 MB. Só quem tem acesso ao Financeiro vê.');

async function prepararArquivo(arquivo) {
  let blob = arquivo;
  if (/^image\//.test(arquivo.type) && arquivo.size > 1.5 * 1024 * 1024) {
    try { // foto de celular: reduz antes de enviar
      const img = await createImageBitmap(arquivo), k = Math.min(1, 2000 / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      blob = await new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.85)) || arquivo;
    } catch { /* segue com o original; o limite abaixo decide */ }
  }
  if (blob.size > LIMITE_ARQUIVO) throw Error('O comprovante precisa ter até 3 MB.');
  const url = await new Promise((ok, erro) => { const l = new FileReader(); l.onload = () => ok(l.result); l.onerror = () => erro(Error('Não foi possível ler o arquivo.')); l.readAsDataURL(blob); });
  return { nome: arquivo.name, conteudo: url.slice(url.indexOf(',') + 1) };
}
const anexar = async (ctx, id, arquivo) => api(ctx, 'anexar', { id, ...(await prepararArquivo(arquivo)) });

async function baixarComprovante(ctx, id) {
  const k = await api(ctx, 'comprovante', { id });
  const bytes = Uint8Array.from(atob(k.conteudo.replace(/\s/g, '')), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: k.tipo }));
  const a = document.createElement('a');
  a.href = url; a.download = k.nome; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

// ---------------------------------------------------------------- Sócios e divisão
function telaDivisao(corpo, ctx, r) {
  const vigente = r.divisoes.find((d) => d.vigencia <= r.mes_atual);
  const primeiroAberto = r.ultimo_fechado ? somarMes(r.ultimo_fechado, 1) : null;
  corpo.innerHTML = `<div class="grid-2"><section class="card"><div class="card-head"><h2>Sócios</h2>${r.gestor ? `<button type="button" class="btn btn--secondary btn--sm" data-socio-novo>${icon('plus', 15)} Novo sócio</button>` : ''}</div><div class="card-body">` +
    (r.acerto.length ? `<ul class="soc-itens">${r.acerto.map((s) => `<li><div><b>${esc(s.nome)}</b>${s.ativo ? '' : ' ' + badge('Inativo', 'neutral')}<small>${esc(vigente?.itens.find((i) => i.id === s.id) ? pct(vigente.itens.find((i) => i.id === s.id).percentual_bp) + ' do lucro hoje' : 'Fora da divisão atual')}</small></div>${r.gestor ? `<button type="button" class="btn btn--ghost btn--sm" data-socio-editar="${esc(s.id)}">Editar</button>` : ''}</li>`).join('')}</ul>`
      : empty({ icone: 'users', titulo: 'Nenhum sócio cadastrado' })) +
    `</div></section><section class="card"><div class="card-head"><h2>Divisão do lucro por período</h2>${r.gestor && r.acerto.some((s) => s.ativo) ? `<button type="button" class="btn btn--secondary btn--sm" data-divisao="">${icon('plus', 15)} Nova divisão</button>` : ''}</div><div class="card-body">` +
    (r.divisoes.length ? `<ul class="soc-itens">${r.divisoes.map((d) => `<li><div><b>A partir de ${esc(nomeMes(d.vigencia))}</b>${d === vigente ? ' ' + badge('Em vigor', 'success') : ''}<small>${d.itens.map((i) => `${esc(i.nome)} ${esc(pct(i.percentual_bp))}`).join(' · ')}</small></div>` +
      (r.gestor && d.editavel ? `<div class="soc-item-acoes"><button type="button" class="btn btn--ghost btn--sm" data-divisao="${esc(d.vigencia)}">Editar</button><button type="button" class="btn btn--ghost btn--sm" data-divisao-apagar="${esc(d.vigencia)}">Apagar</button></div>` : '') + '</li>').join('')}</ul>`
      : empty({ icone: 'percent', titulo: 'Nenhuma divisão cadastrada', texto: 'Sem percentuais, o mês com lucro não pode ser fechado.' })) +
    '<p class="muted mt-2"><small>Meses fechados guardam os próprios percentuais. Uma nova divisão só vale para meses abertos.</small></p></div></section></div>' + regras();
  const editarSocio = (s) => formulario(ctx, {
    titulo: s ? 'Editar sócio' : 'Novo sócio', corpo: campo('Nome', `<input name="nome" required minlength="2" maxlength="120" autocomplete="off" value="${esc(s?.nome || '')}">`) +
      (s ? `<label class="check soc-check"><input type="checkbox" name="ativo"${s.ativo ? ' checked' : ''}> <span>Ativo</span></label>` : ''),
    ok: 'Salvar', pronto: 'Sócio salvo.', enviar: (f) => api(ctx, 'salvar_socio', { id: s?.id || '', nome: f.get('nome'), ativo: s ? f.get('ativo') === 'on' : true }) });
  const novo = corpo.querySelector('[data-socio-novo]');
  if (novo) novo.onclick = () => editarSocio(null);
  for (const b of corpo.querySelectorAll('[data-socio-editar]')) b.onclick = () => editarSocio(r.acerto.find((s) => s.id === b.dataset.socioEditar));
  for (const b of corpo.querySelectorAll('[data-divisao]')) b.onclick = () => editarDivisao(ctx, r, r.divisoes.find((d) => d.vigencia === b.dataset.divisao), primeiroAberto);
  for (const b of corpo.querySelectorAll('[data-divisao-apagar]')) b.onclick = () => formulario(ctx, {
    titulo: 'Apagar esta divisão?', subtitulo: 'Os meses abertos voltam a usar a divisão anterior, se houver.', corpo: '', ok: 'Apagar', perigo: true, pronto: 'Divisão apagada.',
    enviar: () => api(ctx, 'apagar_divisao', { mes: b.dataset.divisaoApagar }) });
}

function editarDivisao(ctx, r, atual, primeiroAberto) {
  const base = atual || r.divisoes[0];
  const d = formulario(ctx, {
    titulo: atual ? 'Editar divisão' : 'Nova divisão do lucro', subtitulo: 'A soma precisa dar 100%. Deixe em branco quem não participa.',
    corpo: campo('Vale a partir de', `<input type="month" name="mes" required${primeiroAberto ? ` min="${esc(primeiroAberto)}"` : ''} value="${esc(atual?.vigencia || primeiroAberto || r.mes_atual)}"${atual ? ' readonly' : ''}>`, atual ? '' : 'Vale até a próxima divisão cadastrada.') +
      r.acerto.filter((s) => s.ativo).map((s) => { const i = base?.itens.find((x) => x.id === s.id); return campo(esc(s.nome) + ' (%)', `<input data-pct="${esc(s.id)}" inputmode="decimal" autocomplete="off" value="${i ? decimal(i.percentual_bp).replace(/,00$/, '') : ''}">`); }).join('') +
      '<p class="soc-soma" data-soma role="status"></p>',
    ok: 'Salvar divisão', pronto: 'Divisão salva.',
    enviar: (f) => api(ctx, 'salvar_divisao', { mes: f.get('mes'), itens: ler().filter((x) => x.percentual_bp) }) });
  const ler = () => [...d.corpo.querySelectorAll('[data-pct]')].map((i) => ({ id: i.dataset.pct, percentual_bp: i.value.trim() ? percentual(i.value) : 0 }));
  const somar = () => {
    const itens = ler(), invalido = itens.some((x) => x.percentual_bp === null), total = itens.reduce((s, x) => s + (x.percentual_bp || 0), 0);
    const p = d.corpo.querySelector('[data-soma]');
    p.textContent = invalido ? 'Use números de 0 a 100, com até duas casas.' : `Soma: ${pct(total)}${total === 10000 ? '' : total < 10000 ? ` (faltam ${pct(10000 - total)})` : ` (passou ${pct(total - 10000)})`}`;
    p.classList.toggle('is-ok', !invalido && total === 10000);
    d.corpo.querySelector('button[type=submit]').disabled = invalido || total !== 10000;
  };
  d.corpo.addEventListener('input', somar);
  somar();
}

// ---------------------------------------------------------------- Formulário em painel lateral
function formulario(ctx, { titulo, subtitulo = '', corpo, ok, pronto, enviar, perigo = false }) {
  const d = painelLateral({ titulo, subtitulo, corpo: `<form class="soc-form">${corpo}<p class="soc-erro" data-erro role="alert" hidden></p><div class="soc-acoes"><button type="submit" class="btn ${perigo ? 'btn--danger' : 'btn--primary'}">${esc(ok)}</button><button type="button" class="btn btn--secondary" data-fechar>Cancelar</button></div></form>` });
  const form = d.corpo.querySelector('form'), erro = d.corpo.querySelector('[data-erro]');
  let mexeu = false, enviando = false;
  form.addEventListener('input', () => { mexeu = true; });
  d.proteger(() => mexeu && !enviando);
  form.onsubmit = async (ev) => {
    ev.preventDefault();
    if (enviando) return;
    const dados = new FormData(form);
    enviando = true; erro.hidden = true;
    await carregando(form.querySelector('button[type=submit]'), async () => {
      try { await enviar(dados); d.fechar(); ctx.aviso(pronto); ctx.recarregar(); }
      catch (e) {
        if (e.gravado) { d.fechar(); ctx.falha(e); ctx.recarregar(); return; }
        erro.textContent = e.message || 'Não foi possível salvar.'; erro.hidden = false; erro.scrollIntoView({ block: 'nearest' });
      }
    });
    enviando = false;
  };
  return d;
}
