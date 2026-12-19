// Produtos: listagem com foto, preço e estoque (migração 018), filtros, cadastro em rascunho, edição por seções
// (dados, variações/SKUs com preço e saldo, imagens, publicação). Sem a 018, cai na listagem antiga.
import { esc, icon, brl, num, badge, cabecalho, tabelaViva, paginacao, painelLateral, carregando, confirmar, empty, campo, skeleton } from './ui.js';
import { escolherProdutos } from './seletor-produtos.js';
import { podeImportarPastas, podeEditarLote } from './permissoes.mjs';
import { opcoesCategoria } from './pastas-plano.js';
import { avisosPublicacao } from './conferencia.mjs';

// Conferência da importação (migração 054). Sem a 054, devolve null e as telas seguem como antes.
const conferencia = (ctx, acao, dados) => ctx.request('/rest/v1/rpc/sc_importar_conferencia', { acao, dados });
async function infoConferencia(ctx, slug) { try { return (await conferencia(ctx, 'checar', { slugs: [slug] }))[0] ?? null; } catch { return null; } }
const PODE_CONFERIR = ['superadmin', 'store_admin', 'gerente', 'estoque'];

/** Variações criadas pela importação (tamanhos padrão e estoque ilimitado) ainda não conferidas. */
async function avisoConferencia(alvo, p, ctx, aoConferir) {
  const info = await infoConferencia(ctx, p.slug);
  if (!info || info.estoque_conferido !== false || !alvo.isConnected) return;
  const pode = PODE_CONFERIR.includes(ctx.role);
  alvo.innerHTML = `<div class="notice notice--warning">${icon('alert', 18)}<div><b>Variações e estoque ainda não conferidos</b><br>A importação criou os tamanhos padrão do tipo (${num(info.numeracoes)}) com estoque ilimitado. Desative ou passe para "Controlado" o que você não tem e depois marque como conferido.` +
    (pode ? `<div class="row mt-1"><button type="button" class="btn btn--secondary btn--sm" data-conferir>${icon('check', 14)} Conferi: tamanhos e estoque estão certos</button></div>` : '') + '</div></div>';
  const b = alvo.querySelector('[data-conferir]');
  if (b) b.onclick = () => carregando(b, async () => {
    try { await conferencia(ctx, 'conferir', { slug: p.slug }); alvo.innerHTML = ''; ctx.aviso('Variações e estoque marcados como conferidos.'); aoConferir?.(); }
    catch (e) { ctx.falha(e); }
  });
}

export const CATEGORIAS = [['kits-escolares', 'Kits escolares'], ['complementos', 'Complementos']];
/** Séries escolares dos kits (as mesmas de server/series.mjs e da migração 063). */
export const SERIES = ['Educação Infantil', '1º ao 5º ano', '6º ao 9º ano'];
const TAMANHOS = Array.from({ length: 15 }, (_, i) => String(32 + i));
const TAMANHOS_LUVA = Array.from({ length: 8 }, (_, i) => String(5 + i));
const TAMANHOS_CAMISA = ['P', 'M', 'G', 'GG', 'XGG'];
/** Variações por tipo: kit → séries; complemento → "Único". Os demais tipos são herdados da base antiga. */
const tamanhosDe = (p) => {
  const cat = String(p?.categoria ?? '').toLowerCase(), nome = String(p?.nome ?? '').trim();
  if (/kit/.test(cat) || /^kit(\s|$)/i.test(nome)) return SERIES;
  if (/complement|etiqueta/.test(cat) || /^etiquetas?(\s|$)/i.test(nome)) return ['Único'];
  if (/^luvas?(\s|$)/i.test(nome) || /luva/.test(cat)) return TAMANHOS_LUVA;
  if (/camis/.test(cat) || /^(camisa|camiseta)(\s|$)/i.test(nome)) return TAMANHOS_CAMISA;
  if (/bola|bolsa|mochila|garrafa|hidrata|acess/.test(cat)) return ['Único'];
  return TAMANHOS;
};
let filtro = { busca: '', categoria: '', situacao: '', estoque: '', ordem: '' }, pagina = 0;
const slugify = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 150);
const reais = (v) => { const n = Number(String(v).replace(/\./g, '').replace(',', '.')); return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : null; };
const emReais = (c) => (c / 100).toFixed(2).replace('.', ',');

function estoqueBadge(p) {
  if (p.ilimitado) return badge('Estoque ilimitado', 'info');
  if (p.disponivel == null) return '<span class="muted">—</span>';
  if (Number(p.disponivel) <= 0) return badge('Esgotado', 'danger');
  if (Number(p.skus_baixos) > 0) return badge(num(p.disponivel) + ' un. · baixo', 'warning');
  return badge(num(p.disponivel) + ' un.', 'success');
}

export async function produtos(box, ctx) {
  if (ctx.params.estoque && ctx.params.estoque !== filtro._de) { filtro = { ...filtro, estoque: ctx.params.estoque, _de: ctx.params.estoque }; pagina = 0; }
  let dados, v2 = true;
  try { dados = await ctx.v2('produtos', { ...filtro, pagina }); }
  catch { v2 = false; dados = { itens: await ctx.operacao('produtos', { busca: filtro.busca, pagina }), total: null }; }
  if (!ctx.ativo()) return;
  const podeCriar = ctx.pode('criar_produto');
  const sel = (nome, rotulo, opcoes) => `<select class="select" name="${nome}" aria-label="${rotulo}">${opcoes.map(([v, t]) => `<option value="${v}"${filtro[nome] === v ? ' selected' : ''}>${t}</option>`).join('')}</select>`;
  box.innerHTML = cabecalho('Produtos', 'Catálogo do banco da loja: o que está publicado aparece na vitrine. Clique em um produto para editar dados, variações, preços e estoque.',
    (podeEditarLote(ctx) ? `<a class="btn btn--secondary" href="#/editar-lote">${icon('edit', 16)} Editar vários</a>` : '') + (podeImportarPastas(ctx) ? `<a class="btn btn--secondary" href="#/importar-pastas">${icon('upload', 16)} Importar por pastas</a>` : '') + (ctx.pode('catalogo') ? `<a class="btn btn--secondary" href="#/importacao">${icon('upload', 16)} Importar CSV</a>` : '') + (podeCriar ? `<button type="button" class="btn btn--primary" data-novo>${icon('plus', 16)} Cadastrar produto</button>` : '')) +
    (v2 ? '' : `<div class="notice notice--warning">${icon('alert', 18)}<div><b>Listagem simplificada.</b> Aplique a migração <span class="mono">018_painel_v2.sql</span> no Supabase para ver fotos, preços, estoque e filtros.</div></div>`) +
    '<section class="card mt-2">' +
    `<form class="toolbar" data-filtro><label class="search">${icon('search', 18)}<input name="busca" type="search" maxlength="100" placeholder="Nome, identificador, marca ou SKU" value="${esc(filtro.busca)}" aria-label="Buscar produtos"></label>` +
    (v2 ? sel('categoria', 'Categoria', [['', 'Todas as categorias'], ...CATEGORIAS]) + sel('situacao', 'Situação', [['', 'Todas as situações'], ['publicado', 'Publicados'], ['rascunho', 'Rascunhos']]) +
      sel('estoque', 'Estoque', [['', 'Qualquer estoque'], ['disponivel', 'Com estoque'], ['baixo', 'Estoque baixo'], ['esgotado', 'Esgotados']]) + sel('ordem', 'Ordenar', [['', 'Nome (A–Z)'], ['recentes', 'Mais recentes'], ['preco', 'Menor preço'], ['estoque', 'Menor estoque']]) : '') +
    `<button class="btn btn--primary">${icon('filter', 16)} Filtrar</button></form><div data-tabela></div>${paginacao(pagina, dados.itens.length, dados.total)}</section>`;

  const colunas = [
    { chave: 'nome', titulo: 'Produto', classe: 'cell-first', html: (p) => `<div class="cell-main"><span class="thumb">${p.capa ? `<img src="${esc(ctx.imagem(p.capa, 240))}" alt="" loading="lazy">` : icon('image', 20)}</span><span><b>${esc(p.nome)}</b><small>${esc([p.marca, p.slug].filter(Boolean).join(' · '))}</small></span></div>` },
    { chave: 'categoria', titulo: 'Categoria' },
    ...(v2 ? [
      { chave: 'preco', titulo: 'Preço', classe: 'num', valor: (p) => Number(p.preco ?? 0), html: (p) => (p.preco == null ? '<span class="muted">Sem preço</span>' : (p.preco_original ? `<span class="price-old">${esc(brl(p.preco_original))}</span>` : '') + `<b>${esc(brl(p.preco))}</b>`) },
      { chave: 'disponivel', titulo: 'Estoque', valor: (p) => (p.ilimitado ? 1e9 : Number(p.disponivel ?? 0)), html: estoqueBadge },
    ] : []),
    { chave: 'variantes', titulo: 'SKUs', classe: 'num', valor: (p) => Number(p.variantes) },
    { chave: 'publicacao', titulo: 'Situação', valor: (p) => (p.publicacao ? 1 : 0), html: (p) => (p.publicacao ? badge(new Date(p.publicacao) > new Date() ? 'Agendado' : 'Publicado', 'success') : badge('Rascunho', 'neutral')) },
    { chave: 'acoes', titulo: '', sort: false, classe: 'actions-col', html: (p) => (p.publicacao ? `<a class="btn btn--ghost btn--icon btn--sm" href="${esc(ctx.loja + '/produto/' + p.slug)}" target="_blank" rel="noopener" title="Ver na loja" aria-label="Ver ${esc(p.nome)} na loja">${icon('external', 16)}</a>` : '') + `<button type="button" class="btn btn--secondary btn--sm" data-editar="${esc(p.slug)}">${icon('edit', 14)} Editar</button>` },
  ];
  tabelaViva(box.querySelector('[data-tabela]'), colunas, dados.itens, {
    vazio: Object.values(filtro).some(Boolean) ? 'Nenhum produto com esses filtros.' : 'Nenhum produto cadastrado.',
    aoClicar: (p) => editor(p, ctx),
  });
  box.querySelector('[data-tabela] table')?.classList.add('table--cards');
  box.querySelector('[data-tabela]').addEventListener('click', (e) => { const b = e.target.closest('[data-editar]'); if (b) editor(dados.itens.find((p) => p.slug === b.dataset.editar), ctx); });
  const f = box.querySelector('[data-filtro]');
  f.onsubmit = (e) => { e.preventDefault(); filtro = { ...Object.fromEntries(new FormData(f)), _de: filtro._de }; filtro.busca = filtro.busca.trim(); pagina = 0; ctx.recarregar(); };
  for (const s of f.querySelectorAll('select')) s.onchange = () => f.requestSubmit();
  for (const b of box.querySelectorAll('[data-page]')) b.onclick = () => { pagina = Math.max(0, pagina + Number(b.dataset.page)); ctx.recarregar(); };
  const novo = box.querySelector('[data-novo]');
  if (novo) novo.onclick = () => cadastrar(ctx);
}

async function cadastrar(ctx) {
  const d = painelLateral({ titulo: 'Cadastrar produto', subtitulo: 'O produto nasce como rascunho. Depois adicione as variações e publique.' });
  const cats = await ctx.rpc('categorias').catch(() => []);
  d.corpo.innerHTML = '<form class="form" data-form>' +
    campo('Nome do produto', '<input name="nome" required maxlength="150" autocomplete="off">') +
    campo('Identificador na URL', '<input name="slug" required maxlength="150" pattern="[a-z0-9]+(-[a-z0-9]+)*">', 'Gerado a partir do nome. Só letras minúsculas, números e hífens. Ex.: chuteira-campo-modelo-x') +
    campo('Categoria', `<select name="categoria" required>${cats.map((c) => `<option value="${esc(c.id)}">${esc(c.nome)}</option>`).join('')}</select>`) +
    campo('Descrição', '<textarea name="descricao" maxlength="4000" rows="6"></textarea>', 'Materiais, indicação de piso, ajuste. Até 4.000 caracteres.') +
    `<div class="drawer-foot"><button type="button" class="btn btn--secondary" data-fechar>Cancelar</button><button class="btn btn--primary">${icon('check', 16)} Salvar rascunho</button></div></form>`;
  const f = d.corpo.querySelector('form');
  let slugManual = false;
  f.slug.oninput = () => { slugManual = true; };
  f.nome.oninput = () => { if (!slugManual) f.slug.value = slugify(f.nome.value); };
  d.proteger(() => Boolean(f.nome.value || f.descricao.value));
  f.onsubmit = (e) => { e.preventDefault(); carregando(f.querySelector('.btn--primary'), async () => {
    const dados = Object.fromEntries(new FormData(f));
    try {
      await ctx.rpc('criar_produto', dados);
      d.proteger(null); d.fechar(); ctx.aviso('Produto "' + dados.nome + '" criado como rascunho. Agora adicione as variações.');
      ctx.recarregar();
      editor({ slug: dados.slug, nome: dados.nome, descricao: dados.descricao, publicacao: null, variantes: 0 }, ctx, 'skus');
    } catch (err) { ctx.falha(/duplicate|unique/i.test(err.message) ? Error('Já existe um produto com esse identificador.') : err); }
  }); };
}

async function editor(p, ctx, abaInicial = 'dados') {
  const d = painelLateral({ titulo: p.nome, subtitulo: `<span class="mono">${esc(p.slug)}</span> · ${p.publicacao ? 'Publicado' : 'Rascunho'}`, largura: 'lg', aoFechar: () => { if (mudou) ctx.recarregar(); } });
  let mudou = false, aba = abaInicial;
  const abas = [['dados', 'Dados'], ['skus', 'Séries e preços'], ['imagens', 'Imagens'], ['cores', 'Cores'], ['publicacao', 'Publicação']];
  const desenhar = async () => {
    d.corpo.innerHTML = `<div class="tabs" role="tablist">${abas.map(([k, t]) => `<button type="button" role="tab" data-aba="${k}" aria-selected="${aba === k}">${t}</button>`).join('')}</div><div data-painel>${skeleton('detalhe')}</div>`;
    for (const b of d.corpo.querySelectorAll('[data-aba]')) b.onclick = async () => {
      if (d.sujo?.() && !(await confirmar({ titulo: 'Descartar alterações?', texto: 'Há alterações não salvas nesta aba.', ok: 'Descartar', perigo: true }))) return;
      aba = b.dataset.aba; desenhar();
    };
    const painel = d.corpo.querySelector('[data-painel]');
    d.sujo = null; d.proteger(null);
    try { await ({ dados: abaDados, skus: abaSkus, imagens: abaImagens, cores: abaCores, publicacao: abaPublicacao })[aba](painel, p, ctx, d, () => { mudou = true; }); }
    catch (e) { painel.innerHTML = empty({ icone: 'alert', titulo: 'Não foi possível carregar', texto: esc(e.message) }); }
  };
  desenhar();
}

async function abaDados(painel, p, ctx, d, marcar) {
  if (p.descricao === undefined) {
    const r = await ctx.operacao('produtos', { busca: p.slug, pagina: 0 });
    Object.assign(p, r.find((x) => x.slug === p.slug) || {});
  }
  painel.innerHTML = '<form class="form mt-2">' + campo('Nome', `<input name="nome" required maxlength="150" value="${esc(p.nome)}">`) +
    campo('Descrição', `<textarea name="descricao" maxlength="4000" rows="10">${esc(p.descricao || '')}</textarea>`, '<span data-cont></span>') +
    `<dl class="dl"><dt>Identificador</dt><dd class="mono">${esc(p.slug)}</dd><dt>Categoria</dt><dd data-cat-atual>${esc(p.categoria || '—')}</dd>${p.marca ? `<dt>Marca</dt><dd>${esc(p.marca)}</dd>` : ''}</dl>` +
    `<div class="drawer-foot"><button class="btn btn--primary" disabled>${icon('check', 16)} Salvar alterações</button></div></form>` +
    (ctx.pode('criar_variante') ? `<form class="form mt-3 fieldset" data-cat-form><b>Trocar categoria</b>` +
      campo('Nova categoria', `<select class="select" name="categoria" required><option value="">Escolha…</option>${opcoesCategoria('', esc)}</select>`,
        'As variações seguem o tipo: kit escolar por série (Educação Infantil, 1º ao 5º ano, 6º ao 9º ano) e complemento em tamanho único (preço e estoque são mantidos).') +
      `<div class="row"><button class="btn btn--secondary" disabled>${icon('swap', 16)} Trocar categoria</button></div></form>` : '');
  const f = painel.querySelector('form'), salvar = f.querySelector('.btn--primary'), cont = f.querySelector('[data-cont]');
  const sujo = () => f.nome.value !== p.nome || f.descricao.value !== (p.descricao || '');
  const upd = () => { salvar.disabled = !sujo(); cont.textContent = f.descricao.value.length + ' / 4.000 caracteres'; };
  f.oninput = upd; upd();
  d.sujo = sujo; d.proteger(sujo);
  const fc = painel.querySelector('[data-cat-form]');
  if (fc) {
    const ok = fc.querySelector('.btn');
    fc.categoria.onchange = () => { ok.disabled = !fc.categoria.value; };
    fc.onsubmit = (e) => { e.preventDefault(); const nome = fc.categoria.selectedOptions[0]?.textContent || fc.categoria.value; carregando(ok, async () => {
      if (!(await confirmar({ titulo: 'Trocar categoria?', texto: `"${p.nome}" vai para ${nome}. Os tamanhos podem mudar conforme o tipo do produto.`, ok: 'Trocar' }))) return;
      try {
        const r = await ctx.request('/rest/v1/rpc/sc_produto_categoria', { produto: p.slug, categoria: fc.categoria.value });
        p.categoria = nome; painel.querySelector('[data-cat-atual]').textContent = nome; fc.reset(); ok.disabled = true; marcar();
        ctx.aviso(`Categoria trocada para ${nome}.` + (r?.cores_ajustadas ? ` Tamanhos agora: ${(r.tamanhos || []).join(', ')}.` : ''));
      } catch (err) { ctx.falha(/sc_produto_categoria|function|404/i.test(err.message) ? Error('Rode a migração 042_categorias_produtos.sql no SQL Editor do Supabase para trocar categorias.') : err); }
    }); };
  }
  f.onsubmit = (e) => { e.preventDefault(); carregando(salvar, async () => {
    try {
      await ctx.operacao('editar_produto', { slug: p.slug, nome_anterior: p.nome, descricao_anterior: p.descricao || '', nome: f.nome.value, descricao: f.descricao.value });
      p.nome = f.nome.value.trim(); p.descricao = f.descricao.value; marcar(); upd(); ctx.aviso('Produto salvo.');
      d.el.querySelector('.drawer-head h2').textContent = p.nome;
    } catch (err) { ctx.falha(err); }
  }); };
}

async function abaSkus(painel, p, ctx, d, marcar) {
  let lista;
  try { lista = await ctx.v2('variantes', { slug: p.slug }); }
  catch { painel.innerHTML = `<div class="notice notice--warning mt-2">${icon('alert', 18)}<div>Aplique a migração <span class="mono">018_painel_v2.sql</span> para editar variações aqui. Enquanto isso, use <a href="#/catalogo">Produtos e SKUs</a> ou a importação CSV.</div></div>`; return; }
  const podeCriar = ctx.pode('criar_variante');
  const modo = (v) => (v.ilimitado ? 'ilimitado' : 'controlado');
  painel.innerHTML = '<div class="mt-2" data-conferencia></div>' + (lista.length ?
    `<div class="card"><div class="toolbar sku-lote"><label>Preço de todas (R$) <input data-lote-preco inputmode="decimal" placeholder="149,90"></label><button type="button" class="btn btn--secondary btn--sm" data-aplicar-preco>Aplicar</button>` +
    `<span class="sku-sep"></span><label>Estoque de todas <select class="select" data-lote-modo><option value="ilimitado">Sob encomenda (ilimitado)</option><option value="controlado">Controlado</option></select></label><label data-lote-saldo-box>Saldo <input data-lote-saldo type="number" min="0" max="1000000" value="0"></label><button type="button" class="btn btn--secondary btn--sm" data-aplicar-estoque>Aplicar</button></div>` +
    '<div class="table-wrap"><table class="table variant-table"><thead><tr><th>Série / tamanho</th><th>Cor</th><th>SKU</th><th>Preço (R$)</th><th>Promocional</th><th>Estoque</th><th>Saldo</th><th>Reservado</th></tr></thead><tbody>' +
    lista.map((v, i) => `<tr${v.ativo ? '' : ' class="muted"'}><td><b>${esc(v.tamanho)}</b></td><td>${esc(v.cor)}</td><td class="mono">${esc(v.sku)}</td>` +
      `<td><input data-i="${i}" data-campo="preco" inputmode="decimal" value="${esc(emReais(v.preco))}" aria-label="Preço ${esc(v.tamanho)}"></td><td>${v.promocional ? esc(brl(v.promocional)) : '—'}</td>` +
      `<td><select class="select" data-i="${i}" data-campo="modo" aria-label="Estoque ${esc(v.tamanho)}"><option value="ilimitado"${v.ilimitado ? ' selected' : ''}>Ilimitado</option><option value="controlado"${v.ilimitado ? '' : ' selected'}>Controlado</option></select></td>` +
      `<td><input data-i="${i}" data-campo="saldo" type="number" min="${esc(v.reservado)}" max="1000000" value="${esc(v.saldo ?? 0)}" aria-label="Saldo ${esc(v.tamanho)}"${v.ilimitado ? ' disabled' : ''}></td><td class="num">${esc(v.reservado)}</td></tr>`).join('') +
    '</tbody></table></div></div><p class="muted"><small><b>Ilimitado</b> (sob encomenda): sempre disponível para compra. <b>Controlado</b>: vende até acabar o saldo e mostra "esgotado" quando zera. O preço promocional é aplicado pelas Promoções; o saldo não pode ficar abaixo do reservado (pedidos aguardando pagamento).</small></p>' +
    `<div class="row"><button type="button" class="btn btn--primary" data-salvar disabled>${icon('check', 16)} Salvar preços e estoque</button><span class="muted" data-resumo></span></div>`
    : empty({ icone: 'tag', titulo: 'Nenhuma variação cadastrada', texto: 'Adicione as variações abaixo para poder publicar o produto.' })) +
    (podeCriar ? `<section class="card mt-3"><div class="card-head"><div><h3>Adicionar variações</h3><p>Cria um SKU por variação marcada, com a mesma cor, preço e saldo inicial.</p></div></div><form class="card-body form" data-lote>` +
      '<div class="form-grid">' + campo('Cor', '<input name="cor" required maxlength="150" placeholder="Ex.: Preto/Azul">') + campo('Preço (R$)', '<input name="preco" required inputmode="decimal" placeholder="199,90">') +
      campo('Saldo inicial por variação', '<input name="saldo" type="number" min="0" max="1000000" value="0" required>') + campo('Prefixo do SKU', `<input name="prefixo" required maxlength="100" value="${esc(p.slug.toUpperCase().slice(0, 40))}">`, 'SKU final: PREFIXO-COR-NUMERAÇÃO') + '</div>' +
      `<fieldset class="fieldset"><legend>Séries / tamanhos</legend><div class="chips">${tamanhosDe(p).map((t) => `<label class="chip"><input type="checkbox" name="tam" value="${t}" class="visually-hidden"><span>${t}</span></label>`).join('')}</div></fieldset>` +
      `<div class="row"><button class="btn btn--primary">${icon('plus', 16)} Criar variações</button></div></form></section>` : '');
  avisoConferencia(painel.querySelector('[data-conferencia]'), p, ctx, marcar);
  const campoDe = (i, c) => painel.querySelector(`[data-i="${i}"][data-campo="${c}"]`), salvar = painel.querySelector('[data-salvar]');
  const valor = (i) => {
    const ilimitado = campoDe(i, 'modo').value === 'ilimitado';
    return { preco: reais(campoDe(i, 'preco').value), ilimitado, saldo: ilimitado ? null : Number(campoDe(i, 'saldo').value) };
  };
  const mudancas = () => lista.map((v, i) => {
    const n = valor(i);
    const mPreco = n.preco !== v.preco, mModo = n.ilimitado !== v.ilimitado, mSaldo = !n.ilimitado && n.saldo !== (v.saldo ?? 0);
    campoDe(i, 'preco').classList.toggle('is-changed', mPreco);
    campoDe(i, 'modo').classList.toggle('is-changed', mModo);
    campoDe(i, 'saldo').classList.toggle('is-changed', mSaldo || (mModo && !n.ilimitado));
    campoDe(i, 'saldo').disabled = n.ilimitado;
    return mPreco || mModo || mSaldo ? { v, n } : null;
  }).filter(Boolean);
  const upd = () => { const n = mudancas().length; if (salvar) { salvar.disabled = !n; painel.querySelector('[data-resumo]').textContent = n ? n + ' variação(ões) alterada(s)' : ''; } };
  for (const el of painel.querySelectorAll('[data-campo]')) { el.oninput = upd; el.onchange = upd; }
  const lotePreco = painel.querySelector('[data-aplicar-preco]');
  if (lotePreco) {
    lotePreco.onclick = () => {
      const v = reais(painel.querySelector('[data-lote-preco]').value);
      if (!v) return ctx.falha(Error('Informe um preço válido, ex.: 199,90.'));
      lista.forEach((_, i) => { campoDe(i, 'preco').value = emReais(v); }); upd();
    };
    const loteModo = painel.querySelector('[data-lote-modo]'), saldoBox = painel.querySelector('[data-lote-saldo-box]');
    loteModo.value = lista.every((v) => v.ilimitado) ? 'ilimitado' : 'controlado';
    const mostrarSaldo = () => { saldoBox.hidden = loteModo.value === 'ilimitado'; };
    loteModo.onchange = mostrarSaldo; mostrarSaldo();
    painel.querySelector('[data-aplicar-estoque]').onclick = () => {
      const q = Number(painel.querySelector('[data-lote-saldo]').value);
      if (loteModo.value === 'controlado' && (!Number.isInteger(q) || q < 0 || q > 1000000)) return ctx.falha(Error('Informe um saldo inteiro, ex.: 3.'));
      lista.forEach((v, i) => {
        campoDe(i, 'modo').value = loteModo.value;
        if (loteModo.value === 'controlado') campoDe(i, 'saldo').value = String(Math.max(q, Number(v.reservado) || 0));
      });
      upd();
    };
  }
  d.sujo = () => mudancas().length > 0; d.proteger(d.sujo);
  if (salvar) salvar.onclick = () => carregando(salvar, async () => {
    const m = mudancas();
    const ruim = m.find(({ v, n }) => !n.preco || (!n.ilimitado && (!Number.isInteger(n.saldo) || n.saldo < (Number(v.reservado) || 0) || n.saldo > 1000000)));
    if (ruim) return ctx.falha(Error(`Confira a variação ${ruim.v.tamanho}: preço (ex.: 199,90) e saldo inteiro, não abaixo do reservado.`));
    const itens = m.map(({ v, n }) => ({ sku: v.sku, preco_centavos: String(n.preco), ilimitado: n.ilimitado, saldo: n.ilimitado ? null : String(n.saldo), preco_anterior: v.preco, ilimitado_anterior: v.ilimitado, saldo_anterior: v.saldo ?? null }));
    try {
      const total = await ctx.request('/rest/v1/rpc/sc_estoque_produto', { acao: 'salvar', dados: { slug: p.slug, itens } });
      marcar(); ctx.aviso(total + ' variação(ões) atualizada(s).'); d.sujo = null; d.proteger(null); abaSkus(painel, p, ctx, d, marcar);
    } catch (e) {
      if (!/sc_estoque_produto|PGRST202|could not find the function/i.test(e.message)) return ctx.falha(e);
      // Sem a migração 027: só dá para salvar variações que já têm estoque controlado e continuam assim.
      if (m.some(({ v, n }) => v.ilimitado || n.ilimitado)) return ctx.falha(Error('Para mudar preço ou estoque de variações sob encomenda, rode a migração 027_preco_estoque_produto.sql no SQL Editor do Supabase.'));
      try {
        const n = await ctx.operacao('importar_saldos', { itens: m.map(({ v, n }) => ({ sku: v.sku, preco_centavos: n.preco, saldo: n.saldo, preco_anterior: v.preco, saldo_anterior: v.saldo ?? 0 })) });
        marcar(); ctx.aviso(n + ' variação(ões) atualizada(s).'); d.sujo = null; d.proteger(null); abaSkus(painel, p, ctx, d, marcar);
      } catch (e2) { ctx.falha(e2); }
    }
  });
  const lote = painel.querySelector('[data-lote]');
  if (lote) {
    for (const c of lote.querySelectorAll('.chip input')) c.onchange = () => c.parentElement.setAttribute('aria-pressed', String(c.checked));
    lote.onsubmit = (e) => { e.preventDefault(); carregando(lote.querySelector('.btn--primary'), async () => {
      const f = Object.fromEntries(new FormData(lote)), tams = [...lote.querySelectorAll('[name=tam]:checked')].map((c) => c.value), centavos = reais(f.preco);
      if (!tams.length) return ctx.falha(Error('Marque ao menos uma variação.'));
      if (!centavos) return ctx.falha(Error('Informe um preço válido, ex.: 199,90.'));
      const existentes = new Set(lista.map((v) => v.tamanho + '|' + v.cor.toLowerCase()));
      const novos = tams.filter((t) => !existentes.has(t + '|' + f.cor.trim().toLowerCase()));
      let feitos = 0;
      try {
        for (const t of novos) {
          await ctx.rpc('criar_variante', { slug: p.slug, sku: [f.prefixo, slugify(f.cor).toUpperCase(), t].join('-').replace(/-+/g, '-').slice(0, 128), tamanho: t, cor: f.cor.trim(), centavos: String(centavos), saldo: String(Number(f.saldo) || 0) });
          feitos++;
        }
        marcar(); ctx.aviso(feitos + ' variação(ões) criada(s).' + (novos.length < tams.length ? ' As que já existiam foram ignoradas.' : ''));
      } catch (err) { ctx.falha(Error((feitos ? feitos + ' criada(s); ' : '') + (/duplicate|unique/i.test(err.message) ? 'SKU já existe. Mude o prefixo.' : err.message))); }
      abaSkus(painel, p, ctx, d, marcar);
    }); };
  }
}

const MAX_FOTOS = 16;
const PERFIS_FOTOS = ['superadmin', 'store_admin', 'gerente', 'estoque', 'marketing'];

/**
 * Fotos do produto (migração 024): enviar várias de uma vez, arrastar para mudar a ordem, escolher a capa e tirar.
 * A primeira foto é a capa nos cards da loja; todas aparecem na galeria da página do produto.
 */
async function abaImagens(painel, p, ctx, _d, marcar) {
  const fotosRpc = (acao, dados = {}) => ctx.request('/rest/v1/rpc/sc_fotos_produto', { acao, dados: { slug: p.slug, ...dados } });
  const pode = PERFIS_FOTOS.includes(ctx.role);
  let fotos;
  try { fotos = await fotosRpc('listar'); }
  catch (e) {
    if (e.status === 404 || e.code === 'PGRST202') return fotosDoCatalogo(painel, p, ctx,
      `Para enviar e organizar fotos pelo painel, rode a migração <span class="mono">024_fotos_produtos.sql</span> no SQL Editor do Supabase.`);
    if (e.status === 403 || e.code === '42501') return fotosDoCatalogo(painel, p, ctx, 'Seu perfil pode ver as fotos, mas não alterá-las.');
    throw e;
  }
  let ocupado = false, arrastando = null;

  const atualizar = (lista, msg) => {
    fotos = lista;
    p.capa = fotos[0]?.chave ?? null;
    marcar();
    if (msg) ctx.aviso(msg);
    desenhar();
  };
  const agir = async (fn, msg) => {
    if (ocupado) return;
    ocupado = true; painel.classList.add('is-busy');
    try { atualizar(await fn(), msg); } catch (e) { ctx.falha(e); desenhar(); }
    finally { ocupado = false; painel.classList.remove('is-busy'); }
  };
  const ordenar = (ids, msg) => agir(() => fotosRpc('ordenar', { ids }), msg);

  const cartao = (f, i) => `<li class="foto-item" data-id="${esc(f.id)}"${pode ? ' draggable="true"' : ''}>` +
    `<figure><img src="${esc(ctx.imagem(f.chave, 360))}" alt="${esc(f.descricao || p.nome)}" loading="lazy">` +
    `<figcaption>${i === 0 ? badge('Capa', 'navy') : `<span class="foto-n">${i + 1}</span>`}</figcaption></figure>` +
    (pode ? `<div class="foto-acoes">` +
      (i > 0 ? `<button type="button" class="btn btn--ghost btn--sm" data-capa="${esc(f.id)}">${icon('star', 14)} Capa</button>` : '<span></span>') +
      `<span class="row">` +
      `<button type="button" class="btn btn--ghost btn--icon btn--sm foto-esq" data-mover="-1" data-ref="${esc(f.id)}" aria-label="Mover para a esquerda"${i === 0 ? ' disabled' : ''}>${icon('chevron', 16)}</button>` +
      `<button type="button" class="btn btn--ghost btn--icon btn--sm" data-mover="1" data-ref="${esc(f.id)}" aria-label="Mover para a direita"${i === fotos.length - 1 ? ' disabled' : ''}>${icon('chevron', 16)}</button>` +
      `<button type="button" class="btn btn--ghost btn--icon btn--sm" data-tirar="${esc(f.id)}" aria-label="Tirar foto ${i + 1}">${icon('trash', 16)}</button>` +
      `</span></div>` : '') + '</li>';

  function desenhar() {
    const cheio = fotos.length >= MAX_FOTOS;
    painel.innerHTML = '<div class="stack mt-2">' +
      (pode && !cheio ? `<div class="dropzone foto-drop" data-enviar>${icon('upload', 24)}<b>Arraste as fotos aqui ou clique para escolher</b>` +
        `<span>Várias de uma vez · JPG, PNG ou WebP até 5 MB · ${MAX_FOTOS - fotos.length} vaga(s)</span>` +
        `<input type="file" accept="image/jpeg,image/png,image/webp" multiple aria-label="Enviar fotos do produto"></div>` : '') +
      (pode && cheio ? `<div class="notice">${icon('info', 18)}<div>Limite de ${MAX_FOTOS} fotos atingido. Tire uma foto para enviar outra.</div></div>` : '') +
      (fotos.length ? `<ol class="fotos-grade" data-grade>${fotos.map(cartao).join('')}</ol>`
        : empty({ icone: 'image', titulo: 'Nenhuma foto ainda', texto: pode ? 'Envie as fotos acima. A primeira vira a capa do produto na loja.' : 'Este produto ainda não tem fotos.' })) +
      `<p class="muted small">${pode && fotos.length > 1 ? 'Arraste as fotos para mudar a ordem. ' : ''}A primeira é a capa nos cards da loja; todas aparecem na galeria da página do produto. ` +
      'Dica: fotos quadradas, a partir de 1000 px, com fundo limpo e ângulos diferentes (lateral, sola, de cima e calçada).</p>' +
      (p.publicacao && fotos.length ? `<a class="btn btn--secondary btn--sm" href="${esc(ctx.loja + '/produto/' + p.slug)}" target="_blank" rel="noopener">${icon('external', 16)} Ver na loja</a>` : '') +
      '</div>';
    const zona = painel.querySelector('[data-enviar]');
    if (zona) {
      const inp = zona.querySelector('input');
      inp.onchange = () => enviar([...inp.files]);
      zona.ondragover = (e) => { if (e.dataTransfer?.types?.includes('Files')) { e.preventDefault(); zona.classList.add('is-over'); } };
      zona.ondragleave = () => zona.classList.remove('is-over');
      zona.ondrop = (e) => { e.preventDefault(); zona.classList.remove('is-over'); enviar([...(e.dataTransfer?.files ?? [])]); };
    }
  }

  async function enviar(arquivos) {
    if (ocupado || !arquivos.length) return;
    const vagas = MAX_FOTOS - fotos.length;
    const validos = arquivos.filter((a) => ['image/jpeg', 'image/png', 'image/webp'].includes(a.type));
    if (!validos.length) return ctx.falha(Error('Use imagens JPG, PNG ou WebP.'));
    const lote = validos.slice(0, vagas);
    const zona = painel.querySelector('[data-enviar]');
    ocupado = true;
    const chaves = [], erros = [];
    let pequenas = 0;
    for (const [i, arq] of lote.entries()) {
      if (zona) zona.innerHTML = `<b>Enviando foto ${i + 1} de ${lote.length}…</b><span>Não feche esta janela.</span>`;
      try {
        const dims = await medir(arq);
        if (dims && Math.min(dims.w, dims.h) < 800) pequenas++;
        chaves.push(await ctx.enviarFoto('fotos', arq, p.slug));
      } catch (e) { erros.push(arq.name + ': ' + e.message); if (/permissão/i.test(e.message)) break; }
    }
    ocupado = false;
    const avisos = [];
    if (validos.length < arquivos.length) avisos.push((arquivos.length - validos.length) + ' arquivo(s) ignorado(s) por não serem JPG, PNG ou WebP');
    if (validos.length > lote.length) avisos.push((validos.length - lote.length) + ' foto(s) além do limite de ' + MAX_FOTOS);
    if (pequenas) avisos.push(pequenas + ' foto(s) com menos de 800 px podem ficar pouco nítidas');
    if (erros.length) ctx.falha(Error('Não enviadas: ' + erros.join(' · ')));
    if (!chaves.length) return desenhar();
    await agir(() => fotosRpc('adicionar', { chaves }), chaves.length + ' foto(s) adicionada(s).' + (avisos.length ? ' ' + avisos.join('; ') + '.' : ''));
  }

  painel.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b || ocupado || !pode) return;
    const ids = fotos.map((f) => f.id);
    if (b.dataset.capa) return ordenar([b.dataset.capa, ...ids.filter((x) => x !== b.dataset.capa)], 'Capa alterada.');
    if (b.dataset.mover) {
      const i = ids.indexOf(b.dataset.ref), j = i + Number(b.dataset.mover);
      if (i < 0 || j < 0 || j >= ids.length) return;
      [ids[i], ids[j]] = [ids[j], ids[i]];
      return ordenar(ids, j === 0 ? 'Capa alterada.' : 'Ordem atualizada.');
    }
    if (b.dataset.tirar) {
      const n = ids.indexOf(b.dataset.tirar);
      if (!(await confirmar({ titulo: 'Tirar esta foto?', texto: n === 0 && ids.length > 1 ? 'Ela é a capa: a próxima foto vira a capa do produto.' : 'A foto deixa de aparecer na loja. Você pode enviá-la de novo depois.', ok: 'Tirar foto', perigo: true }))) return;
      return agir(() => fotosRpc('remover', { id: b.dataset.tirar }), 'Foto retirada do produto.');
    }
  });

  // Arrastar e soltar para reordenar (no celular, use as setas).
  painel.addEventListener('dragstart', (e) => {
    const li = e.target.closest?.('.foto-item');
    if (!li || ocupado) return;
    arrastando = li.dataset.id; li.classList.add('is-dragging');
    e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', arrastando);
  });
  painel.addEventListener('dragover', (e) => {
    const li = e.target.closest?.('.foto-item');
    if (!arrastando || !li) return;
    e.preventDefault();
    for (const x of painel.querySelectorAll('.foto-item.is-alvo')) if (x !== li) x.classList.remove('is-alvo');
    if (li.dataset.id !== arrastando) li.classList.add('is-alvo');
  });
  painel.addEventListener('dragend', () => {
    arrastando = null;
    for (const x of painel.querySelectorAll('.is-dragging, .is-alvo')) x.classList.remove('is-dragging', 'is-alvo');
  });
  painel.addEventListener('drop', (e) => {
    const li = e.target.closest?.('.foto-item');
    if (!arrastando || !li) return;
    e.preventDefault();
    const de = arrastando, para = li.dataset.id;
    arrastando = null;
    if (de === para) return desenhar();
    const ids = fotos.map((f) => f.id).filter((x) => x !== de);
    ids.splice(ids.indexOf(para) + (fotos.findIndex((f) => f.id === de) < fotos.findIndex((f) => f.id === para) ? 1 : 0), 0, de);
    ordenar(ids, ids[0] === de ? 'Capa alterada.' : 'Ordem atualizada.');
  });

  desenhar();
}

const medir = (arquivo) => new Promise((ok) => {
  const u = URL.createObjectURL(arquivo), im = new Image();
  im.onload = () => { ok({ w: im.naturalWidth, h: im.naturalHeight }); URL.revokeObjectURL(u); };
  im.onerror = () => { ok(null); URL.revokeObjectURL(u); };
  im.src = u;
});

/** Sem a migração 024 (ou sem permissão): só mostra as fotos importadas do catálogo. */
async function fotosDoCatalogo(painel, p, ctx, aviso) {
  // Consulta paginada por nome; filtramos este produto.
  let fotos = [];
  if (ctx.pode('arquivos')) {
    for (let pg = 0; pg < 40; pg++) {
      const lote = await ctx.rpc('arquivos', { pagina: pg });
      fotos.push(...lote.filter((f) => f.produto === p.nome));
      if (lote.length < 25 || (fotos.length && !lote.some((f) => f.produto === p.nome)) || lote.some((f) => f.produto.localeCompare(p.nome, 'pt-BR') > 0)) break;
    }
  } else if (p.capa) fotos = [{ arquivo: p.capa, descricao: '', posicao: 0 }];
  painel.innerHTML = '<div class="mt-2"></div>' + (fotos.length ? `<div class="gallery">${fotos.map((f) => `<figure><img src="${esc(ctx.imagem(f.arquivo, 360))}" alt="${esc(f.descricao || '')}" loading="lazy"><figcaption>${f.posicao === 0 ? badge('Capa', 'navy') : ''}</figcaption></figure>`).join('')}</div>` : empty({ icone: 'image', titulo: 'Nenhuma foto cadastrada' })) +
    `<div class="notice notice--warning mt-2">${icon('info', 18)}<div>${aviso}</div></div>`;
}

/**
 * Cores do mesmo modelo (migração 025): cada cor é um produto, e o modelo liga as cores entre si.
 * Na loja: "Cores disponíveis" na página do produto e um card por modelo no catálogo.
 */
async function abaCores(painel, p, ctx) {
  const pode = ['superadmin', 'store_admin', 'gerente', 'estoque', 'marketing'].includes(ctx.role);
  const rpc = (acao, dados = {}) => ctx.request('/rest/v1/rpc/sc_modelos', { acao, dados: { slug: p.slug, ...dados } });
  let r;
  try { r = await rpc('ver'); }
  catch (e) {
    if (e.status === 404 || e.code === 'PGRST202') {
      painel.innerHTML = `<div class="notice notice--warning mt-2">${icon('alert', 18)}<div>Para ligar as cores do mesmo modelo, rode a migração <span class="mono">025_cores_por_modelo.sql</span> no SQL Editor do Supabase.</div></div>`;
      return;
    }
    throw e;
  }
  let ocupado = false;
  const agir = async (fn, msg) => {
    if (ocupado) return;
    ocupado = true; painel.classList.add('is-busy');
    try { r = await fn(); ctx.aviso(msg); } catch (e) { ctx.falha(e); }
    finally { ocupado = false; painel.classList.remove('is-busy'); desenhar(); }
  };

  function desenhar() {
    const outras = r.cores.filter((c) => !c.atual);
    painel.innerHTML = '<div class="stack mt-2">' +
      `<p class="muted">${outras.length
        ? `Este produto é uma das <b>${r.cores.length} cores</b> deste modelo. Na loja, a página de cada cor mostra as outras, e o catálogo mostra um card só para o modelo.`
        : 'Este produto ainda não está ligado a outras cores. Se ele é o mesmo modelo de outros produtos em outra cor, junte-os aqui.'}</p>` +
      (pode ? `<div class="row"><button type="button" class="btn btn--primary btn--sm" data-juntar>${icon('plus', 16)} Juntar outras cores</button>` +
        (outras.length ? `<button type="button" class="btn btn--secondary btn--sm" data-separar="${esc(p.slug)}">Tirar este produto do modelo</button>` : '') + '</div>' : '') +
      `<ul class="cores-grade">${r.cores.map((c) => `<li class="cor-item${c.atual ? ' is-atual' : ''}">` +
        `<span class="thumb">${c.capa ? `<img src="${esc(ctx.imagem(c.capa, 240))}" alt="" loading="lazy">` : icon('image', 20)}</span>` +
        `<span class="grow"><b>${esc(c.cor || c.nome)}</b><small>${esc(c.slug)}</small>` +
        `<span class="row">${c.atual ? badge('Este produto', 'navy') : ''}${c.publicado ? '' : badge('Rascunho', 'warning')}</span></span>` +
        (pode && !c.atual ? `<button type="button" class="btn btn--ghost btn--sm" data-separar="${esc(c.slug)}" aria-label="Tirar ${esc(c.cor || c.nome)} do modelo">Tirar</button>` : '') +
        '</li>').join('')}</ul>` +
      '<p class="muted small">Rascunhos não aparecem na loja. Nada é apagado ao juntar ou tirar: só muda a ligação entre as cores.</p></div>';
  }

  painel.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b || ocupado || !pode) return;
    if (b.matches('[data-juntar]')) {
      const escolhidos = await escolherProdutos(ctx, { titulo: 'Juntar cores ao modelo', subtitulo: 'Marque os produtos que são este mesmo modelo em outras cores.', ocultar: r.cores.map((c) => c.slug) });
      if (escolhidos?.length) await agir(() => rpc('juntar', { slugs: escolhidos.map((x) => x.slug) }), escolhidos.length + ' cor(es) juntada(s) ao modelo.');
      return;
    }
    if (b.dataset.separar) {
      const s = b.dataset.separar, eu = s === p.slug;
      if (!(await confirmar({ titulo: eu ? 'Tirar este produto do modelo?' : 'Tirar esta cor do modelo?', texto: 'Ela deixa de aparecer em "Cores disponíveis" e volta a ter um card próprio no catálogo. Você pode juntar de novo depois.', ok: 'Tirar do modelo' }))) return;
      await agir(async () => { await ctx.request('/rest/v1/rpc/sc_modelos', { acao: 'separar', dados: { slug: s } }); return rpc('ver'); }, 'Cor retirada do modelo.');
    }
  });
  desenhar();
}

async function abaPublicacao(painel, p, ctx, d, marcar) {
  const pode = ['superadmin', 'store_admin', 'gerente'].includes(ctx.role);
  // Antes de publicar: capa, categoria x nome, solado e estoque padrão não conferido (migração 054). Só avisa; quem decide é o lojista.
  const avisos = p.publicacao ? [] : avisosPublicacao(await infoConferencia(ctx, p.slug));
  if (!painel.isConnected) return;
  painel.innerHTML = '<div class="stack mt-2">' +
    (avisos.length ? `<div class="notice notice--warning">${icon('alert', 18)}<div><b>Confira antes de publicar</b><ul class="pub-avisos">${avisos.map((a) => `<li>${esc(a.texto)}</li>`).join('')}</ul></div></div>` : '') +
    `<div class="notice ${p.publicacao ? 'notice--success' : ''}">${icon(p.publicacao ? 'check' : 'info', 18)}<div><b>${p.publicacao ? 'Publicado na loja' : 'Rascunho: não aparece na loja'}</b><br>${p.publicacao ? 'Desde ' + esc(new Date(p.publicacao).toLocaleString('pt-BR')) + '.' : 'Para publicar, o produto precisa de ao menos uma variação ativa.'}</div></div>` +
    '<div class="row">' + (pode ? `<button type="button" class="btn ${p.publicacao ? 'btn--danger-ghost' : 'btn--success'}" data-pub>${icon(p.publicacao ? 'eyeoff' : 'eye', 16)} ${p.publicacao ? 'Retirar da loja' : 'Publicar na loja'}</button>` : '<p class="muted">Seu perfil não pode publicar ou retirar produtos.</p>') +
    (p.publicacao ? `<a class="btn btn--secondary" href="${esc(ctx.loja + '/produto/' + p.slug)}" target="_blank" rel="noopener">${icon('external', 16)} Ver na loja</a>` : '') + '</div>' +
    '<div data-bump></div></div>';
  caixaOrderBump(painel.querySelector('[data-bump]'), p, ctx, pode);
  const b = painel.querySelector('[data-pub]');
  if (b) b.onclick = async () => {
    if (p.publicacao && !(await confirmar({ titulo: 'Retirar da loja?', texto: 'O produto deixa de aparecer na vitrine e na busca. Pedidos existentes não mudam.', ok: 'Retirar', perigo: true }))) return;
    if (!p.publicacao && avisos.length && !(await confirmar({ titulo: `Publicar com ${avisos.length} aviso(s)?`, texto: avisos.map((a) => a.texto).join(' '), ok: 'Publicar mesmo assim' }))) return;
    carregando(b, async () => {
      try {
        await ctx.operacao('publicacao', { slug: p.slug, publicar: !p.publicacao, anterior: p.publicacao });
        p.publicacao = p.publicacao ? null : new Date().toISOString(); marcar();
        ctx.aviso(p.publicacao ? 'Produto publicado.' : 'Produto retirado da loja.');
        abaPublicacao(painel, p, ctx, d, marcar);
      } catch (e) { ctx.falha(e); }
    });
  };
}

/**
 * Order bump do checkout (migração 063): o produto oferecido na finalização com uma caixa de marcar
 * (as etiquetas com o nome da criança). Um por vez; só aparece na loja publicado e com preço.
 */
async function caixaOrderBump(alvo, p, ctx, pode) {
  const rpc = (acao) => ctx.request('/rest/v1/rpc/sc_order_bump', { acao, produto: p.slug });
  let atual;
  try { atual = await rpc('ver'); } catch { return; } // sem a migração 063: a caixa não aparece
  if (!alvo.isConnected) return;
  const este = atual?.produto === p.slug;
  const falta = este && (!atual.publicado ? 'publique o produto' : !atual.preco ? 'cadastre uma variação com preço' : '');
  alvo.innerHTML = `<section class="card"><div class="card-body"><b>${icon('tag', 16)} Oferta no checkout (order bump)</b>` +
    `<p class="muted">${este ? (falta ? `Ligado, mas ainda não aparece na loja: ${falta}.` : 'Ligado: aparece como caixa de marcar na finalização da compra.')
      : atual ? `Hoje a oferta é "${esc(atual.nome)}". Ligar aqui troca a oferta.` : 'Nenhum produto é oferecido no checkout.'}</p>` +
    (pode ? `<button type="button" class="btn btn--secondary" data-bump-go>${este ? 'Desligar oferta' : 'Oferecer no checkout'}</button>` : '') + '</div></section>';
  const go = alvo.querySelector('[data-bump-go]');
  if (go) go.onclick = () => carregando(go, async () => {
    try { await rpc(este ? 'desligar' : 'ligar'); ctx.aviso(este ? 'Oferta desligada.' : 'Produto oferecido no checkout.'); caixaOrderBump(alvo, p, ctx, pode); }
    catch (e) { ctx.falha(e); }
  });
}

/* ------------------------------------------------------------ Produtos e SKUs (lista por SKU, edição rápida) */
let skuBusca = '', skuPagina = 0;
export async function skus(box, ctx) {
  const data = await ctx.rpc('catalogo', { pagina: skuPagina, busca: skuBusca });
  if (!ctx.ativo()) return;
  box.innerHTML = cabecalho('Produtos e SKUs', 'Cada linha é uma variação vendável. Edite nome, cor e estoque de um SKU específico.') +
    `<section class="card"><form class="toolbar" data-busca><label class="search">${icon('search', 18)}<input name="busca" type="search" maxlength="100" placeholder="Buscar nome ou SKU" value="${esc(skuBusca)}" aria-label="Buscar SKU"></label><button class="btn btn--primary">Buscar</button></form>` +
    `<div data-tabela></div>${paginacao(skuPagina, data.length)}</section>`;
  tabelaViva(box.querySelector('[data-tabela]'), [
    { chave: 'sku', titulo: 'SKU', classe: 'cell-first', html: (r) => `<span class="mono">${esc(r.sku)}</span>` },
    { chave: 'nome', titulo: 'Produto', html: (r) => `<b>${esc(r.nome)}</b>` },
    { chave: 'tamanho', titulo: 'Série / tamanho', valor: (r) => Number(r.tamanho) || r.tamanho, html: (r) => esc(r.tamanho) },
    { chave: 'cor', titulo: 'Cor' },
    { chave: 'estoque', titulo: 'Estoque', classe: 'num', valor: (r) => (r.ilimitado ? 1e9 : Number(r.estoque ?? 0)), html: (r) => (r.ilimitado ? badge('Ilimitado', 'info') : `<b>${esc(num(r.estoque))}</b>${r.reservado ? `<small class="muted"> (${esc(r.reservado)} reservado)</small>` : ''}`) },
    { chave: 'acao', titulo: '', sort: false, classe: 'actions-col', html: () => `<span class="btn btn--secondary btn--sm">${icon('edit', 14)} Editar</span>` },
  ], data, { vazio: skuBusca ? 'Nenhum SKU encontrado.' : 'Nenhum SKU cadastrado.', aoClicar: (r) => editarSku(r, ctx) });
  box.querySelector('[data-tabela] table')?.classList.add('table--cards');
  const f = box.querySelector('[data-busca]');
  f.onsubmit = (e) => { e.preventDefault(); skuBusca = f.busca.value.trim(); skuPagina = 0; ctx.recarregar(); };
  for (const b of box.querySelectorAll('[data-page]')) b.onclick = () => { skuPagina = Math.max(0, skuPagina + Number(b.dataset.page)); ctx.recarregar(); };
}
function editarSku(r, ctx) {
  const d = painelLateral({ titulo: 'Editar SKU', subtitulo: `<span class="mono">${esc(r.sku)}</span> · ${esc(r.tamanho)}`, largura: 'md', modal: true });
  d.corpo.innerHTML = '<form class="form">' + campo('Nome do produto', `<input name="nome" required maxlength="150" value="${esc(r.nome)}">`, 'Altera o nome do produto inteiro.') +
    campo('Cor da variante', `<input name="cor" required maxlength="150" value="${esc(r.cor)}">`) +
    (r.ilimitado ? '<p class="muted">Estoque ilimitado.</p>' : campo('Estoque total', `<input name="estoque" type="number" required min="${esc(r.reservado ?? 0)}" max="1000000" value="${esc(r.estoque)}">`, (r.reservado ?? 0) + ' unidade(s) reservada(s) em pedidos aguardando pagamento.')) +
    `<div class="modal-actions"><button type="button" class="btn btn--secondary" data-fechar>Cancelar</button><button class="btn btn--primary">Salvar</button></div></form>`;
  const f = d.corpo.querySelector('form');
  f.onsubmit = (e) => { e.preventDefault(); carregando(f.querySelector('.btn--primary'), async () => {
    try { await ctx.rpc('salvar_sku', { sku: r.sku, nome_anterior: r.nome, cor_anterior: r.cor, estoque_anterior: r.estoque, ...Object.fromEntries(new FormData(f)) }); d.fechar(); ctx.aviso('SKU ' + r.sku + ' salvo.'); ctx.recarregar(); }
    catch (err) { ctx.falha(err); }
  }); };
}
