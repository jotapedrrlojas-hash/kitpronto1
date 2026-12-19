// Gerar Pix (Mercado Pago): cobrança Pix avulsa com o valor escolhido, para vender pelo WhatsApp, cobrar diferença
// de troca, frete extra etc. O access token fica só no servidor da loja; esta tela chama /api/painel/pix-avulso.
import { esc, icon, brl, badge, dataHora, dataCurta, cabecalho, campo, tabelaViva, painelLateral, confirmar, carregando, empty, toast } from './ui.js';
import { nome } from './conexao.js';

const API = '/api/painel/pix-avulso';
const SITUACOES = {
  creating: ['Gerando', 'info'], pending: ['Aguardando pagamento', 'warning'], paid: ['Pago', 'success'], expired: ['Expirado', 'neutral'],
  cancelled: ['Cancelado', 'neutral'], refunded: ['Devolvido', 'neutral'], failed: ['Não gerado', 'danger'],
};
const badgeSituacao = (s) => { const [t, tom] = SITUACOES[s] || [s, 'neutral']; return badge(t, tom); };
const VALIDADES = [['30m', '30 minutos'], ['1h', '1 hora'], ['24h', '24 horas'], ['3d', '3 dias'], ['7d', '7 dias']];
const CHAVES = [['email', 'E-mail'], ['cpf', 'CPF'], ['cnpj', 'CNPJ'], ['celular', 'Celular'], ['aleatoria', 'Aleatória'], ['outra', 'Outra']];
const nomeChave = (c) => (CHAVES.find(([v]) => v === c) || [c, c])[1];
const hojeBrasilia = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
const diaDe = (v) => new Date(v).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
let ultimaValidade = '24h', ultimaChave = '', modo = 'gerar';

/** Máscara do valor: digita só números e vira 1.234,56. */
const mascaraValor = (input) => {
  input.addEventListener('input', () => {
    const d = input.value.replace(/\D/g, '').replace(/^0+/, '').slice(0, 7);
    input.value = d ? (Number(d) / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '';
  });
};

export async function pixAvulso(box, ctx) {
  let estado, lista = [], erroLista = null;
  try { estado = await ctx.servidor(API + '/estado'); }
  catch (e) {
    if (!ctx.ativo()) return;
    box.innerHTML = cabecalho('Gerar Pix') + empty({ icone: 'alert', titulo: 'Não foi possível falar com o servidor da loja', texto: esc(e.message) +
      (e.status ? '' : ' Confira se ADMIN_PANEL_ORIGIN está configurada no servidor da loja com o endereço deste painel.') });
    return;
  }
  const pronto = estado.migracao;
  if (pronto) { try { lista = await ctx.servidor(API + '/cobrancas'); } catch (e) { erroLista = e; } }
  if (!ctx.ativo()) return;
  const pagosHoje = lista.filter((c) => c.situacao === 'paid' && diaDe(c.pago) === hojeBrasilia());

  box.innerHTML = cabecalho('Gerar Pix', 'Crie uma cobrança pelo Mercado Pago ou registre um Pix que o cliente pagou direto numa chave da loja.') +
    (!estado.configurado ? `<div class="notice notice--warning">${icon('alert', 18)}<div>Cadastre <span class="mono">MERCADOPAGO_PUBLIC_KEY</span> e <span class="mono">MERCADOPAGO_ACCESS_TOKEN</span> nas variáveis de ambiente do servidor da loja (Vercel) e faça um novo deploy.</div></div>` : '') +
    (!estado.migracao ? `<div class="notice notice--warning">${icon('alert', 18)}<div>Rode <span class="mono">db/migrations/038_pix_avulso.sql</span> no SQL Editor do Supabase para liberar as cobranças.</div></div>` : '') +
    (pronto ? '<div class="pixav-grid"><section class="card"><div class="card-body">' +
      '<div class="chips pixav-modos" role="group" aria-label="O que você quer fazer">' +
      `<button type="button" class="chip" data-modo="gerar">Gerar cobrança</button><button type="button" class="chip" data-modo="recebido">Registrar Pix recebido</button></div>` +
      '<form class="form" data-nova novalidate>' +
      campo('Valor (R$)', '<input class="input pixav-valor" name="valor" required inputmode="numeric" autocomplete="off" placeholder="0,00" aria-describedby="pixav-valor-ajuda">', 'Entre R$ 1,00 e R$ 50.000,00.') +
      campo('Descrição', '<input class="input" name="descricao" required minlength="3" maxlength="150" placeholder="Ex.: Chuteira Nike Phantom nº 41 + frete">', 'Aparece para o cliente no app do banco.') +
      '<div class="form-grid">' + campo('Nome do cliente (opcional)', '<input class="input" name="nome" maxlength="120" autocomplete="off">') +
      campo('E-mail do cliente', '<input class="input" name="email" type="email" required maxlength="160" autocomplete="off">', 'O Mercado Pago exige um e-mail do pagador.') + '</div>' +
      '<div class="form-grid">' + campo('CPF ou CNPJ (opcional)', '<input class="input" name="cpf" inputmode="numeric" maxlength="18" autocomplete="off">') +
      campo('Validade do Pix', `<select class="select" name="validade">${VALIDADES.map(([v, t]) => `<option value="${v}"${v === ultimaValidade ? ' selected' : ''}>${t}</option>`).join('')}</select>`) + '</div>' +
      '<div data-erros></div>' +
      `<div class="row"><button class="btn btn--primary">${icon('sparkle', 16)} Gerar Pix</button></div></form>` +
      formRecebido(estado) + '</div></section>' +
      `<section class="card pixav-resumo"><div class="card-head"><h3>${icon('chart', 18)} Hoje</h3></div><div class="card-body"><p class="pixav-kpi"><b>${esc(brl(pagosHoje.reduce((s, c) => s + c.valor, 0)))}</b><span>${pagosHoje.length} Pix pago${pagosHoje.length === 1 ? '' : 's'} hoje</span></p>` +
      `<p class="muted"><small>Soma as cobranças pagas e os Pix registrados à mão. Nas cobranças, o pagamento é confirmado pelo aviso do Mercado Pago (webhook "Order"). Se demorar, abra a cobrança e clique em Atualizar.</small></p></div></section></div>` +
      '<section class="card"><div class="card-head"><h3>' + icon('history', 18) + ' Últimos Pix</h3></div>' +
      (erroLista ? empty({ icone: 'alert', titulo: 'Não foi possível carregar as cobranças', texto: esc(erroLista.message) }) : '<div data-tabela></div>') + '</section>' : '');
  if (!pronto) return;

  const form = box.querySelector('[data-nova]'), formRec = box.querySelector('[data-recebido]');
  const trocarModo = (m) => {
    modo = m;
    form.hidden = m !== 'gerar'; formRec.hidden = m !== 'recebido';
    for (const b of box.querySelectorAll('[data-modo]')) b.setAttribute('aria-pressed', String(b.dataset.modo === m));
  };
  for (const b of box.querySelectorAll('[data-modo]')) b.onclick = () => trocarModo(b.dataset.modo);
  trocarModo(modo);
  if (!estado.configurado) form.querySelector('button').disabled = true;
  if (estado.manual) ligarRecebido(formRec, ctx);
  mascaraValor(form.valor);
  form.onsubmit = (e) => {
    e.preventDefault();
    const btn = form.querySelector('button');
    carregando(btn, async () => {
      const dados = Object.fromEntries(new FormData(form));
      const alvo = form.querySelector('[data-erros]');
      alvo.innerHTML = '';
      try {
        const c = await ctx.servidor(API + '/cobrancas', dados);
        ultimaValidade = dados.validade;
        toast('Pix gerado. Envie ao cliente.', 'success');
        form.reset();
        detalhe(c, ctx);
        ctx.recarregar();
      } catch (err) {
        const erros = err.dados?.erros ?? [err.message];
        alvo.innerHTML = `<div class="notice notice--danger">${icon('alert', 18)}<div>${erros.map(esc).join('<br>')}</div></div>`;
      }
    });
  };

  const tab = box.querySelector('[data-tabela]');
  if (tab) {
    tabelaViva(tab, [
      { chave: 'criado', titulo: 'Data', classe: 'nowrap cell-first', valor: (r) => r.criado, html: (r) => esc(r.manual ? dataCurta(r.pago) : dataHora(r.criado)) },
      { chave: 'descricao', titulo: 'Descrição', html: (r) => { const sub = [r.nome || r.email, r.manual && 'Recebido por fora · chave ' + nomeChave(r.chave)].filter(Boolean).join(' · '); return `${esc(r.descricao)}${sub ? `<br><small class="muted">${esc(sub)}</small>` : ''}`; } },
      { chave: 'valor', titulo: 'Valor', classe: 'num', valor: (r) => r.valor, html: (r) => `<b>${esc(brl(r.valor))}</b>` },
      { chave: 'situacao', titulo: 'Situação', valor: (r) => (SITUACOES[r.situacao] || [r.situacao])[0], html: (r) => badgeSituacao(r.situacao) },
      { chave: 'abrir', titulo: '', sort: false, classe: 'actions-col', html: (r) => `<span class="btn btn--ghost btn--sm">${r.situacao === 'pending' ? 'QR Code' : 'Detalhes'} ${icon('chevron', 14)}</span>` },
    ], lista, { vazio: 'Nenhum Pix gerado ou registrado ainda.', aoClicar: async (r) => {
      if (r.manual) return detalheRecebido(r, ctx);
      try { detalhe(await ctx.servidor(API + '/cobrancas/' + r.id), ctx); } catch (e) { ctx.falha(e); }
    } });
    tab.querySelector('table')?.classList.add('table--cards');
  }
}

/** Pix que caiu direto numa chave da loja, sem cobrança do painel. Ninguém confirma no gateway: quem registra já viu o dinheiro na conta. */
function formRecebido(estado) {
  const inicio = '<form class="form" data-recebido novalidate hidden>';
  if (!estado.manual) return inicio + `<div class="notice notice--warning">${icon('alert', 18)}<div>Rode <span class="mono">db/migrations/061_pix_recebido_manual.sql</span> no SQL Editor do Supabase para registrar Pix recebidos por fora.</div></div></form>`;
  return inicio +
    `<div class="notice">${icon('info', 18)}<div>Use só para Pix que já caiu na conta. Pedido do site ou venda lançada em <b>Pedido manual</b> já entra no faturamento: não registre de novo aqui.</div></div>` +
    '<div class="form-grid">' + campo('Valor recebido (R$)', '<input class="input pixav-valor" name="valor" required inputmode="numeric" autocomplete="off" placeholder="0,00">') +
    campo('Dia em que caiu', `<input class="input" name="data" type="date" required max="${hojeBrasilia()}" value="${hojeBrasilia()}">`) + '</div>' +
    campo('Descrição', '<input class="input" name="descricao" required minlength="3" maxlength="150" placeholder="Ex.: Chuteira Nike Phantom nº 41">', 'Só a equipe vê.') +
    '<div class="form-grid">' + campo('Chave que recebeu', `<select class="select" name="chave" required><option value="">Escolha</option>${CHAVES.map(([v, t]) => `<option value="${v}"${v === ultimaChave ? ' selected' : ''}>${t}</option>`).join('')}</select>`) +
    campo('Nome do cliente (opcional)', '<input class="input" name="nome" maxlength="120" autocomplete="off">') + '</div>' +
    `<div data-erros></div><div class="row"><button class="btn btn--primary">${icon('check', 16)} Registrar recebimento</button></div></form>`;
}

function ligarRecebido(form, ctx) {
  mascaraValor(form.valor);
  form.onsubmit = (e) => {
    e.preventDefault();
    carregando(form.querySelector('button'), async () => {
      const dados = Object.fromEntries(new FormData(form));
      const alvo = form.querySelector('[data-erros]');
      alvo.innerHTML = '';
      const enviar = (extra) => ctx.servidor(API + '/recebidos', { ...dados, ...extra });
      try {
        try { await enviar(); } catch (err) {
          if (err.dados?.codigo !== 'POSSIVEL_DUPLICADO') throw err;
          const lista = err.dados.parecidos.map((p) => `${p.tipo === 'pedido' ? 'Pedido #' + p.ref : 'Pix "' + p.ref + '"'} (${dataCurta(p.pago)})`).join(', ');
          if (!(await confirmar({ titulo: 'Esse Pix já pode estar contado', texto: `Há pagamento de R$ ${dados.valor} em data próxima: ${lista}. Registre só se for outro recebimento.`, ok: 'É outro, registrar' }))) return;
          await enviar({ confirmarDuplicado: true });
        }
        ultimaChave = dados.chave;
        toast('Pix registrado no faturamento.', 'success');
        ctx.recarregar();
      } catch (err) {
        alvo.innerHTML = `<div class="notice notice--danger">${icon('alert', 18)}<div>${(err.dados?.erros ?? [err.message]).map(esc).join('<br>')}</div></div>`;
      }
    });
  };
}

function detalheRecebido(c, ctx) {
  const d = painelLateral({ titulo: 'Pix ' + brl(c.valor), subtitulo: 'Recebido por fora', largura: 'md' });
  const pode = c.situacao === 'paid' && ['superadmin', 'store_admin', 'gerente'].includes(ctx.role);
  d.corpo.innerHTML = `<section class="card"><div class="card-body pixav-detalhe">${badgeSituacao(c.situacao)}<p class="pixav-total">${esc(brl(c.valor))}</p><p>${esc(c.descricao)}</p>` +
    `<div class="notice">${icon('info', 18)}<div>${c.situacao === 'paid' ? 'Registrado pela equipe. O Mercado Pago não confirma este pagamento.' : 'Registro cancelado: não conta no faturamento.'}</div></div>` +
    `<dl class="dl mt-1">${c.nome ? `<dt>Cliente</dt><dd>${esc(c.nome)}</dd>` : ''}<dt>Recebido em</dt><dd>${esc(dataCurta(c.pago))}</dd><dt>Chave</dt><dd>${esc(nomeChave(c.chave))}</dd></dl>` +
    (pode ? `<div class="row"><button type="button" class="btn btn--danger btn--sm" data-cancelar>Cancelar registro</button></div>` : '') + '</div></section>';
  const btn = d.corpo.querySelector('[data-cancelar]');
  if (btn) btn.onclick = async () => {
    if (!(await confirmar({ titulo: 'Cancelar este registro?', texto: `${brl(c.valor)} sai do faturamento. O registro continua na lista como cancelado.`, ok: 'Cancelar registro', perigo: true }))) return;
    carregando(btn, async () => {
      try { await ctx.servidor(API + '/recebidos/' + c.id + '/cancelar', {}); toast('Registro cancelado.', 'success'); d.fechar?.(); ctx.recarregar(); } catch (e) { ctx.falha(e); }
    });
  };
}

function detalhe(c, ctx) {
  let timer = null, mudou = false;
  const d = painelLateral({ titulo: 'Pix ' + brl(c.valor), subtitulo: esc(dataHora(c.criado)), largura: 'md', aoFechar: () => { clearInterval(timer); if (mudou) ctx.recarregar(); } });
  const pintar = (c) => {
    const pendente = c.situacao === 'pending' && c.copiaECola;
    const zap = `https://wa.me/?text=${encodeURIComponent(`Olá${c.nome ? ', ' + c.nome.split(' ')[0] : ''}! Segue o Pix de ${brl(c.valor)} da ${nome} (${c.descricao}).\n\nPix copia e cola:\n${c.copiaECola}`)}`;
    d.corpo.innerHTML =
      `<section class="card"><div class="card-body pixav-detalhe">${badgeSituacao(c.situacao)}<p class="pixav-total">${esc(brl(c.valor))}</p><p>${esc(c.descricao)}</p>` +
      (c.situacao === 'paid' ? `<div class="notice notice--success">${icon('check', 18)}<div><b>Pago</b>${c.pago ? ' em ' + esc(dataHora(c.pago)) : ''}. Confirmado pelo Mercado Pago.</div></div>` : '') +
      (pendente ? `<img class="pixav-qr" src="${esc(c.qr)}" alt="QR Code do Pix de ${esc(brl(c.valor))}" width="240" height="240">` +
        `<label class="field"><span class="field-label">Pix copia e cola</span><textarea class="input mono pixav-codigo" rows="4" readonly>${esc(c.copiaECola)}</textarea></label>` +
        `<div class="row"><button type="button" class="btn btn--primary" data-copiar>${icon('copy', 16)} Copiar código</button>` +
        `<a class="btn btn--secondary" href="${esc(zap)}" target="_blank" rel="noopener">${icon('whatsapp', 16)} Enviar no WhatsApp</a></div>` +
        (c.expira ? `<p class="muted"><small>Válido até ${esc(dataHora(c.expira))}. Esta tela confere o pagamento a cada 10 segundos.</small></p>` : '') : '') +
      `<dl class="dl mt-1">${c.nome ? `<dt>Cliente</dt><dd>${esc(c.nome)}</dd>` : ''}<dt>E-mail</dt><dd>${esc(c.email)}</dd>` +
      (c.mercadopago ? `<dt>Mercado Pago</dt><dd class="mono">${esc(c.mercadopago)}</dd>` : '') + '</dl>' +
      `<div class="row"><button type="button" class="btn btn--ghost btn--sm" data-atualizar>${icon('refresh', 15)} Atualizar situação</button></div></div></section>`;
    d.corpo.querySelector('[data-copiar]')?.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(c.copiaECola); toast('Código Pix copiado.', 'success'); }
      catch { d.corpo.querySelector('.pixav-codigo').select(); toast('Selecione e copie o código.', 'info'); }
    });
    const btn = d.corpo.querySelector('[data-atualizar]');
    btn.onclick = () => carregando(btn, atualizar);
  };
  const atualizar = async () => {
    try {
      const novo = await ctx.servidor(API + '/cobrancas/' + c.id + '/atualizar', {});
      if (novo.situacao !== c.situacao) { mudou = true; if (novo.situacao === 'paid') toast('Pix pago!', 'success'); }
      c = novo; pintar(c);
      if (c.situacao !== 'pending') clearInterval(timer);
    } catch (e) { clearInterval(timer); ctx.falha(e); }
  };
  pintar(c);
  if (c.situacao === 'pending') timer = setInterval(() => { if (document.visibilityState === 'visible') atualizar(); }, 10_000);
}
