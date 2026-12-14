// Brindes e descontos no carrinho (migração 020, sc_campanha).
// Regras como "compre uma chuteira e ganhe uma garrafa", "Premium ganha bolsa", "acima de R$ X ganha brinde"
// ou desconto em produtos escolhidos. A loja e o banco recalculam tudo no carrinho e no pedido:
// brinde só com estoque, reservado junto do pedido; se a condição deixa de valer, o benefício sai.
import { esc, icon, brl, num, badge, cabecalho, tabelaViva, painelLateral, carregando, campo, dataHora, confirmar } from './ui.js';
import { ligarCampoProdutos } from './seletor-produtos.js';
import { textoRegra } from './regra-promocao.mjs';

const BENEFICIO = { gift: 'Brinde', percent: 'Desconto %', fixed: 'Desconto em R$' };
const DEPARTAMENTOS = [['chuteiras', 'Chuteiras'], ['bolas', 'Bolas'], ['bolsas', 'Bolsas e mochilas'], ['garrafas', 'Garrafas e hidratação'], ['acessorios', 'Acessórios'], ['camisas', 'Camisas']];
const TOM = { 'Em andamento': 'success', Agendada: 'info', Encerrada: 'neutral', Desativada: 'neutral' };
const centavos = (v) => (v === '' || v == null ? '' : String(Math.round(Number(String(v).replace(',', '.')) * 100)));

const alvoTexto = (c, cats, cols) => {
  if (c.escopo === 'all') return 'Qualquer produto';
  if (c.escopo === 'department') return 'Departamento ' + (DEPARTAMENTOS.find(([k]) => k === c.alvo)?.[1] || c.alvo);
  if (c.escopo === 'category') return 'Categoria ' + (cats.find((x) => x.slug === c.alvo)?.nome || c.alvo);
  if (c.escopo === 'collection') return 'Coleção ' + (cols.find((x) => x.slug === c.alvo)?.nome || c.alvo);
  return (c.produtos || []).length + ' produto(s) escolhido(s)';
};
const regraTexto = (c) => {
  const cond = [c.qtd_minima > 1 ? c.qtd_minima + ' itens' : '', c.minimo ? 'a partir de ' + brl(c.minimo) : ''].filter(Boolean).join(' e ');
  const ben = c.beneficio === 'gift' ? 'ganha ' + (c.brinde_nome || 'brinde') + (c.brinde_tamanho ? ' (' + c.brinde_tamanho + ')' : '')
    : c.beneficio === 'percent' ? c.valor + '% de desconto' : brl(c.valor) + ' de desconto';
  return (cond ? 'Comprando ' + cond + ': ' : 'Na compra: ') + ben;
};

/** A regra como a loja escreve (mesmo arquivo usado na home, na página do produto e no carrinho). */
const naLoja = (c) => textoRegra({ benefit: c.beneficio, value: Number(c.valor) || 0, scope: c.escopo, scope_value: c.alvo, min_quantity: Number(c.qtd_minima) || 1,
  min_subtotal_cents: Number(c.minimo) || 0, gift: c.brinde_rotulo || c.brinde_nome || '', combo_label: c.combo_nome || '' }, brl) + '.';

export async function brindes(box, ctx) {
  const call = (acao, dados = {}) => ctx.request('/rest/v1/rpc/sc_campanha', { acao, dados });
  const vitrine = (acao, dados = {}) => ctx.request('/rest/v1/rpc/sc_catalogo_vitrine', { acao, dados });
  let lista, cats, cols;
  try { [lista, cats, cols] = await Promise.all([call('listar'), vitrine('categorias'), vitrine('colecoes')]); }
  catch (e) { box.innerHTML = cabecalho('Brindes e descontos no carrinho') + `<div class="notice notice--warning">${icon('alert', 18)}<div>Não foi possível abrir as campanhas. Se a migração 020 ainda não foi aplicada no banco, aplique-a primeiro. (${esc(e.message)})</div></div>`; return; }
  if (!ctx.ativo()) return;
  const manuais = cols.filter((c) => c.modo === 'manual');
  const andamento = lista.filter((c) => c.situacao === 'Em andamento');
  const semEstoque = andamento.filter((c) => c.beneficio === 'gift' && c.brinde_disponivel === 0);

  box.innerHTML = cabecalho('Brindes e descontos no carrinho', 'Regras aplicadas automaticamente no carrinho e conferidas de novo no banco ao criar o pedido. Brinde só é oferecido com estoque e é reservado junto do pedido; se o cliente deixar de cumprir a condição, o benefício sai. Só o maior desconto vale por compra; cupom soma por cima.',
    `<button type="button" class="btn btn--primary" data-nova>${icon('plus', 16)} Nova regra</button>`) +
    (semEstoque.length ? `<div class="notice notice--warning">${icon('alert', 18)}<div><b>Brinde sem estoque:</b> ${esc(semEstoque.map((c) => c.nome).join(', '))}. A loja deixou de oferecer esse brinde até o estoque voltar.</div></div>` : '') +
    `<section class="kpis">${[['Em andamento', andamento.length, 'sparkle'], ['Pedidos pagos com benefício', lista.reduce((s, c) => s + Number(c.pedidos_pagos || 0), 0), 'bag'], ['Desconto concedido (pagos)', brl(lista.reduce((s, c) => s + Number(c.desconto_concedido || 0), 0)), 'money']]
      .map(([t, v, ic]) => `<article class="kpi"><span class="kpi-top">${t}<span class="kpi-ico">${icon(ic, 18)}</span></span><strong>${esc(typeof v === 'number' ? num(v) : v)}</strong></article>`).join('')}</section>` +
    `<section class="card mt-3"><div data-tabela></div></section>`;

  tabelaViva(box.querySelector('[data-tabela]'), [
    { chave: 'nome', titulo: 'Regra', classe: 'cell-first', html: (c) => `<b>${esc(c.nome)}</b> ${badge(BENEFICIO[c.beneficio], c.beneficio === 'gift' ? 'success' : 'info')}${c.principal ? ' ' + badge('Principal', 'warning') : ''}<br><small class="campaign-rule">${esc(regraTexto(c))}</small><br><small class="muted">Na loja: “${esc(naLoja(c))}”</small>` },
    { chave: 'alvo', titulo: 'Vale para', sort: false, html: (c) => esc(alvoTexto(c, cats, cols)) + (c.combo_nome ? `<br><small class="muted">+ combo: ${esc(c.combo_nome)}</small>` : '') },
    { chave: 'inicio', titulo: 'Período', html: (c) => esc(dataHora(c.inicio)) + '<br><small class="muted">até ' + esc(dataHora(c.fim)) + '</small>' },
    { chave: 'estoque', titulo: 'Brinde', sort: false, html: (c) => (c.beneficio !== 'gift' ? '<span class="muted">—</span>' : c.brinde_disponivel === -1 ? 'Estoque livre' : c.brinde_disponivel > 0 ? esc(num(c.brinde_disponivel)) + ' disponível(is)' : badge('Sem estoque', 'danger')) + (c.brinde_sku ? `<br><small class="muted mono">${esc(c.brinde_sku)}</small>` : '') },
    { chave: 'res', titulo: 'Resultados', classe: 'num', valor: (c) => Number(c.pedidos_pagos || 0), html: (c) => `${esc(num(c.pedidos_pagos))} pedido(s)` + (c.desconto_concedido ? `<br><small class="muted">${esc(brl(c.desconto_concedido))} em desconto</small>` : '') },
    { chave: 'situacao', titulo: 'Situação', html: (c) => badge(c.situacao, TOM[c.situacao] || 'neutral') },
    { chave: 'acao', titulo: '', sort: false, classe: 'actions-col', html: (c) => `<button type="button" class="btn ${c.ativa ? 'btn--secondary' : 'btn--success'} btn--sm" data-id="${esc(c.id)}">${c.ativa ? 'Desativar' : 'Ativar'}</button>` +
      (c.situacao === 'Encerrada' ? '' : ` <button type="button" class="btn btn--ghost btn--sm" data-principal="${esc(c.id)}">${c.principal ? 'Editar principal' : 'Tornar principal'}</button>`) },
  ], lista, { vazio: 'Nenhuma regra criada. Exemplo: “Compre uma chuteira e ganhe uma garrafa”.' });
  box.querySelector('[data-tabela] table')?.classList.add('table--cards');
  // Promoção principal: a regra que a home, a página do produto e o carrinho mostram em destaque (uma por vez).
  const abrirPrincipal = (c) => {
    const d = painelLateral({ titulo: c.principal ? 'Promoção principal' : 'Tornar promoção principal', subtitulo: c.nome });
    d.corpo.innerHTML = '<form class="form">' +
      '<p class="muted">A promoção principal aparece em destaque na home (logo abaixo do banner e no primeiro aviso da barra do topo), na página dos produtos participantes e no topo do carrinho, com quanto falta para ganhar. Só uma regra é a principal; a anterior deixa de ser. Avisos de brinde escritos à mão na barra do topo saem enquanto houver promoção principal, para a loja não anunciar duas regras.</p>' +
      (c.beneficio === 'gift' ? campo('Nome do brinde na loja', `<input name="rotulo" maxlength="40" value="${esc(c.brinde_rotulo || '')}" placeholder="a Society">`, `Como o brinde aparece nas frases (“ganhe <b>a Society</b>”, “Falta 1 item para ganhar <b>a Society</b>”). Vazio: ${esc(c.brinde_nome || 'nome do produto')}.`) : '') +
      `<p class="notice notice--info">Como aparece na loja: <b data-previa>${esc(naLoja(c))}</b></p>` +
      `<div class="drawer-foot">${c.principal ? '<button type="button" class="btn btn--secondary" data-remover>Deixar de ser principal</button>' : '<button type="button" class="btn btn--secondary" data-fechar>Cancelar</button>'}<button class="btn btn--primary">${icon('check', 16)} ${c.principal ? 'Salvar' : 'Tornar principal'}</button></div></form>`;
    const f = d.corpo.querySelector('form');
    if (f.rotulo) f.rotulo.oninput = () => { d.corpo.querySelector('[data-previa]').textContent = naLoja({ ...c, brinde_rotulo: f.rotulo.value.trim() }); };
    d.corpo.querySelector('[data-remover]')?.addEventListener('click', (e) => carregando(e.currentTarget, async () => {
      try { await call('principal_remover', { id: c.id }); d.fechar(); ctx.aviso(c.nome + ' deixou de ser a promoção principal.'); ctx.recarregar(); } catch (err) { ctx.falha(err); }
    }));
    f.onsubmit = (e) => { e.preventDefault(); carregando(f.querySelector('.btn--primary'), async () => {
      try { await call('principal', { id: c.id, brinde_rotulo: f.rotulo ? f.rotulo.value.trim() : '' }); d.fechar(); ctx.aviso(c.nome + ' é a promoção principal da loja.'); ctx.recarregar(); }
      catch (err) { ctx.falha(err); }
    }); };
  };
  box.querySelector('[data-tabela]').addEventListener('click', async (e) => {
    const p = e.target.closest('[data-principal]');
    if (p) return abrirPrincipal(lista.find((x) => String(x.id) === p.dataset.principal));
    const b = e.target.closest('[data-id]'); if (!b) return;
    const c = lista.find((x) => String(x.id) === b.dataset.id);
    if (c.ativa && !(await confirmar({ titulo: 'Desativar regra?', texto: 'Carrinhos deixam de receber o benefício na hora. Pedidos já criados não mudam.', ok: 'Desativar', perigo: true }))) return;
    carregando(b, async () => { try { await call(c.ativa ? 'desativar' : 'ativar', { id: c.id }); ctx.aviso('Regra ' + c.nome + (c.ativa ? ' desativada.' : ' ativada.')); ctx.recarregar(); } catch (err) { ctx.falha(err); } });
  });

  box.querySelector('[data-nova]').onclick = () => {
    const d = painelLateral({ titulo: 'Nova regra de brinde ou desconto', subtitulo: 'Vale no carrinho e no pedido, conferida no servidor.', largura: 'lg' });
    const opt = (pares, sel = '') => pares.map(([v, n]) => `<option value="${esc(v)}"${v === sel ? ' selected' : ''}>${esc(n)}</option>`).join('');
    d.corpo.innerHTML = '<form class="form">' +
      '<div class="chips" role="group" aria-label="Modelos prontos"><span class="muted">Começar de um modelo:</span> ' +
      '<button type="button" class="chip" data-modelo="garrafa">Chuteira ganha garrafa</button><button type="button" class="chip" data-modelo="bolsa">Premium ganha bolsa</button><button type="button" class="chip" data-modelo="valor">Acima de um valor ganha brinde</button><button type="button" class="chip" data-modelo="desconto">Desconto em produtos escolhidos</button>' +
      '<button type="button" class="chip" data-modelo="combo-garrafa">Combo chuteira + garrafa</button><button type="button" class="chip" data-modelo="combo-meia">Combo chuteira + meia</button><button type="button" class="chip" data-modelo="combo-bolsa">Combo chuteira + bolsa</button><button type="button" class="chip" data-modelo="combo-bola">Combo chuteira + bola</button><button type="button" class="chip" data-modelo="progressivo">Desconto progressivo (2 pares)</button></div>' +
      campo('Nome interno', '<input name="nome" required minlength="3" maxlength="80" placeholder="Chuteira + garrafa">') +
      campo('Texto curto para a loja (opcional)', '<input name="chamada" maxlength="140" placeholder="Compre uma chuteira e ganhe uma garrafa">', 'Aparece em “Promoções especiais”. Sem texto, a loja descreve a regra automaticamente.') +
      '<div class="form-grid">' + campo('Benefício', `<select name="beneficio">${opt([['gift', 'Brinde (produto do estoque)'], ['percent', 'Desconto percentual'], ['fixed', 'Desconto em reais']])}</select>`) +
      campo('Valor do desconto', '<input name="valor" inputmode="decimal" placeholder="10">', '<span data-ajuda-valor>% de 1 a 90.</span>') + '</div>' +
      `<div class="suggest" data-bloco-brinde>${campo('Brinde (item com estoque)', '<input name="brinde_busca" placeholder="Toque para ver os itens ou filtre: garrafa, bolsa, meião…" autocomplete="off"><input type="hidden" name="brinde_sku">', '<span data-brinde-escolhido>Nenhum escolhido.</span>')}<div class="suggest-list" data-sug hidden></div></div>` +
      '<div class="form-grid">' + campo('Vale para', `<select name="escopo">${opt([['department', 'Um departamento'], ['category', 'Uma categoria'], ['collection', 'Uma coleção (ex.: Premium)'], ['products', 'Produtos escolhidos'], ['all', 'Qualquer produto da loja']])}</select>`) +
      `<label class="field" data-alvo-dep><span class="field-label">Departamento</span><select name="alvo_dep">${opt(DEPARTAMENTOS)}</select></label>` +
      `<label class="field" data-alvo-cat hidden><span class="field-label">Categoria</span><select name="alvo_cat">${opt(cats.map((c) => [c.slug, c.nome]))}</select></label>` +
      `<label class="field" data-alvo-col hidden><span class="field-label">Coleção</span><select name="alvo_col">${opt(manuais.map((c) => [c.slug, c.nome]))}</select></label></div>` +
      '<div class="field" data-alvo-prod hidden><span class="field-label">Produtos escolhidos</span><div data-produtos></div></div>' +
      '<div class="form-grid">' + campo('Quantidade mínima desses produtos', '<input name="qtd_minima" type="number" min="1" max="99" value="1">') +
      campo('Valor mínimo desses produtos (R$)', '<input name="minimo" inputmode="decimal" placeholder="0,00">', 'Opcional. Obrigatório e maior que o desconto quando o desconto é em reais.') + '</div>' +
      `<fieldset class="fieldset"><legend class="field-label">Combo (opcional)</legend><p class="muted small">Exige também um item de outro grupo no carrinho (ex.: chuteira + garrafa). O desconto vale sobre os itens das duas partes.</p>` +
      '<div class="form-grid">' + campo('Levando também', `<select name="combo_escopo">${opt([['', 'Sem combo'], ['department', 'Um departamento'], ['category', 'Uma categoria'], ['collection', 'Uma coleção']])}</select>`) +
      `<label class="field" data-combo-dep hidden><span class="field-label">Departamento do combo</span><select name="combo_dep">${opt(DEPARTAMENTOS)}</select></label>` +
      `<label class="field" data-combo-cat hidden><span class="field-label">Categoria do combo</span><select name="combo_cat">${opt(cats.map((c) => [c.slug, c.nome]))}</select></label>` +
      `<label class="field" data-combo-col hidden><span class="field-label">Coleção do combo</span><select name="combo_col">${opt(manuais.map((c) => [c.slug, c.nome]))}</select></label></div>` +
      `<div data-combo-nome hidden>${campo('Como o item aparece para o cliente', '<input name="combo_nome" maxlength="40" placeholder="uma garrafa">', 'Ex.: “uma garrafa”, “um par de meias”. Aparece em “levando também uma garrafa”.')}</div></fieldset>` +
      '<div class="form-grid">' + campo('Começa em', '<input name="inicio" type="datetime-local" required>') + campo('Termina em', '<input name="fim" type="datetime-local" required>') + '</div>' +
      `<div data-rotulo-brinde>${campo('Nome do brinde na loja (opcional)', '<input name="brinde_rotulo" maxlength="40" placeholder="a Society">', 'Como o brinde aparece nas frases: “ganhe a Society”, “Falta 1 item para ganhar a Society”. Vazio: nome do produto do brinde.')}</div>` +
      '<label class="check"><input type="checkbox" name="principal"> <span><b>Promoção principal</b>: destaque na home, na página dos produtos participantes e no topo do carrinho (só uma por vez).</span></label>' +
      '<p class="notice notice--info">Como aparece na loja: <b data-previa>—</b></p>' +
      `<div class="drawer-foot"><button type="button" class="btn btn--secondary" data-fechar>Cancelar</button><button class="btn btn--primary">${icon('check', 16)} Criar regra</button></div></form>`;
    const f = d.corpo.querySelector('form');
    const escolha = ligarCampoProdutos(ctx, d.corpo.querySelector('[data-produtos]'), { titulo: 'Produtos da regra' });
    const ajustar = () => {
      const b = f.beneficio.value;
      f.valor.closest('.field').hidden = b === 'gift';
      d.corpo.querySelector('[data-bloco-brinde]').hidden = b !== 'gift';
      d.corpo.querySelector('[data-ajuda-valor]').textContent = b === 'percent' ? '% de 1 a 90.' : 'Valor em reais, ex.: 30,00.';
      const e = f.escopo.value;
      d.corpo.querySelector('[data-alvo-dep]').hidden = e !== 'department';
      d.corpo.querySelector('[data-alvo-cat]').hidden = e !== 'category';
      d.corpo.querySelector('[data-alvo-col]').hidden = e !== 'collection';
      d.corpo.querySelector('[data-alvo-prod]').hidden = e !== 'products';
      const c = f.combo_escopo.value;
      d.corpo.querySelector('[data-combo-dep]').hidden = c !== 'department';
      d.corpo.querySelector('[data-combo-cat]').hidden = c !== 'category';
      d.corpo.querySelector('[data-combo-col]').hidden = c !== 'collection';
      d.corpo.querySelector('[data-combo-nome]').hidden = !c;
      d.corpo.querySelector('[data-rotulo-brinde]').hidden = b !== 'gift';
      previa();
    };
    // Prévia com o mesmo texto da loja (admin-web/regra-promocao.mjs).
    let brindeNome = '';
    const previa = () => {
      const v = Object.fromEntries(new FormData(f));
      const valor = v.beneficio === 'fixed' ? Number(centavos(v.valor)) || 0 : Number(String(v.valor).replace(',', '.')) || 0;
      d.corpo.querySelector('[data-previa]').textContent = naLoja({ beneficio: v.beneficio, valor, escopo: v.escopo,
        alvo: { department: v.alvo_dep, category: v.alvo_cat, collection: v.alvo_col }[v.escopo] || '', qtd_minima: v.qtd_minima, minimo: Number(centavos(v.minimo)) || 0,
        brinde_rotulo: (v.brinde_rotulo || '').trim(), brinde_nome: brindeNome, combo_nome: v.combo_escopo ? v.combo_nome : '' });
    };
    f.addEventListener('input', previa);
    f.beneficio.onchange = f.escopo.onchange = f.combo_escopo.onchange = ajustar;
    const agora = new Date(), mes = new Date(Date.now() + 30 * 864e5);
    const local = (x) => new Date(x - x.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    f.inicio.value = local(agora); f.fim.value = local(mes);
    const MODELOS = {
      garrafa: { nome: 'Chuteira + garrafa', chamada: 'Compre uma chuteira e ganhe uma garrafa', beneficio: 'gift', escopo: 'department', alvo_dep: 'chuteiras', busca: 'garrafa' },
      bolsa: { nome: 'Premium + bolsa', chamada: 'Comprando uma chuteira Premium, ganhe uma bolsa', beneficio: 'gift', escopo: 'collection', alvo_col: 'premium', busca: 'bolsa' },
      valor: { nome: 'Brinde acima de um valor', chamada: '', beneficio: 'gift', escopo: 'all', minimo: '', busca: '' },
      desconto: { nome: 'Desconto em produtos escolhidos', chamada: '', beneficio: 'percent', escopo: 'products', valor: '10' },
      'combo-garrafa': { nome: 'Combo chuteira + garrafa', chamada: 'Chuteira + garrafa com 10% off', beneficio: 'percent', valor: '10', escopo: 'department', alvo_dep: 'chuteiras', combo_escopo: 'department', combo_dep: 'garrafas', combo_nome: 'uma garrafa' },
      'combo-meia': { nome: 'Combo chuteira + meia', chamada: 'Chuteira + meia com 10% off', beneficio: 'percent', valor: '10', escopo: 'department', alvo_dep: 'chuteiras', combo_escopo: 'category', combo_cat: 'meias', combo_nome: 'um par de meias' },
      'combo-bolsa': { nome: 'Combo chuteira + bolsa', chamada: 'Chuteira + bolsa com 10% off', beneficio: 'percent', valor: '10', escopo: 'department', alvo_dep: 'chuteiras', combo_escopo: 'department', combo_dep: 'bolsas', combo_nome: 'uma bolsa ou mochila' },
      'combo-bola': { nome: 'Combo chuteira + bola', chamada: 'Chuteira + bola com 10% off', beneficio: 'percent', valor: '10', escopo: 'department', alvo_dep: 'chuteiras', combo_escopo: 'department', combo_dep: 'bolas', combo_nome: 'uma bola' },
      progressivo: { nome: 'Leve 2 pares: 10% off', chamada: 'Na compra de 2 chuteiras, 10% off', beneficio: 'percent', valor: '10', escopo: 'department', alvo_dep: 'chuteiras', qtd_minima: '2', combo_escopo: '' },
    };
    for (const b of d.corpo.querySelectorAll('[data-modelo]')) b.onclick = () => {
      const m = MODELOS[b.dataset.modelo];
      f.combo_escopo.value = '';
      for (const k of ['nome', 'chamada', 'beneficio', 'escopo', 'alvo_dep', 'alvo_col', 'valor', 'minimo', 'qtd_minima', 'combo_escopo', 'combo_dep', 'combo_cat', 'combo_nome']) if (k in m && f[k]) f[k].value = m[k];
      if (m.busca != null) { f.brinde_busca.value = m.busca; f.brinde_busca.dispatchEvent(new Event('input')); }
      if (b.dataset.modelo === 'valor') f.minimo.focus();
      ajustar();
    };
    const sug = d.corpo.querySelector('[data-sug]');
    let timer;
    // Lista os itens de brinde ao tocar no campo (sem precisar digitar); digitar só filtra.
    f.brinde_busca.onfocus = () => f.brinde_busca.oninput();
    f.brinde_busca.oninput = () => {
      clearTimeout(timer);
      const q = f.brinde_busca.value.trim();
      if (q.length === 1) return;
      timer = setTimeout(async () => {
        let res = [];
        try { res = await call('brindes', { busca: q }); } catch (err) { return ctx.falha(err); }
        sug.innerHTML = res.length ? res.slice(0, 15).map((v) => `<button type="button" data-sku="${esc(v.sku)}" data-nome="${esc(v.nome + (v.tamanho ? ' · ' + v.tamanho : '') + (v.cor ? ' · ' + v.cor : ''))}"${v.disponivel === 0 ? ' disabled' : ''}><span><b>${esc(v.nome)}</b><small>${esc([v.categoria, v.tamanho, v.cor, v.sku].filter(Boolean).join(' · '))} · ${v.disponivel === -1 ? 'estoque livre' : v.disponivel > 0 ? esc(num(v.disponivel)) + ' em estoque' : 'sem estoque'}</small></span></button>`).join('') : '<p class="muted">Nenhum SKU encontrado. Cadastre o brinde em Produtos (pode ficar como rascunho, fora da vitrine).</p>';
        sug.hidden = false;
      }, 250);
    };
    sug.addEventListener('click', (e) => {
      const b = e.target.closest('[data-sku]'); if (!b) return;
      f.brinde_sku.value = b.dataset.sku;
      brindeNome = b.dataset.nome.split(' · ')[0]; previa();
      d.corpo.querySelector('[data-brinde-escolhido]').innerHTML = `Escolhido: <b>${esc(b.dataset.nome)}</b> <span class="mono">(${esc(b.dataset.sku)})</span>`;
      sug.hidden = true;
    });
    ajustar();
    d.proteger(() => Boolean(f.nome.value));
    f.onsubmit = (e) => { e.preventDefault(); carregando(f.querySelector('.btn--primary'), async () => {
      const v = Object.fromEntries(new FormData(f));
      if (v.fim <= v.inicio) return ctx.falha(Error('O término precisa ser depois do início.'));
      if (v.beneficio === 'gift' && !v.brinde_sku) return ctx.falha(Error('Escolha o SKU do brinde na busca.'));
      const alvo = { department: v.alvo_dep, category: v.alvo_cat, collection: v.alvo_col }[v.escopo] || '';
      const produtos = v.escopo === 'products' ? escolha.slugs() : [];
      if (v.escopo === 'products' && !produtos.length) return ctx.falha(Error('Escolha os produtos da regra.'));
      try {
        await call('criar', {
          nome: v.nome, chamada: v.chamada, beneficio: v.beneficio,
          valor: v.beneficio === 'fixed' ? centavos(v.valor) : v.beneficio === 'percent' ? String(Math.round(Number(String(v.valor).replace(',', '.')))) : '',
          brinde_sku: v.brinde_sku, escopo: v.escopo, alvo, produtos, qtd_minima: v.qtd_minima, minimo: centavos(v.minimo) || '0',
          inicio: new Date(v.inicio).toISOString(), fim: new Date(v.fim).toISOString(),
          principal: Boolean(v.principal), brinde_rotulo: v.beneficio === 'gift' ? (v.brinde_rotulo || '').trim() : '',
          combo_escopo: v.combo_escopo, combo_alvo: { department: v.combo_dep, category: v.combo_cat, collection: v.combo_col }[v.combo_escopo] || '', combo_nome: v.combo_escopo ? v.combo_nome : '',
        });
        d.proteger(null); d.fechar(); ctx.aviso('Regra ' + v.nome + ' criada.'); ctx.recarregar();
      } catch (err) { ctx.falha(err); }
    }); };
  };
}
