// Avaliações de produtos: indicadores, filtros (produto, nota, situação), moderação, edição, exclusão e cadastro
// manual com origem/autorização registradas. Só avaliações APROVADAS aparecem na loja. Nada é gerado sozinho.
import { esc, icon, num, badge, cabecalho, painelLateral, carregando, confirmar, empty, campo, paginacao } from './ui.js';
import { botoesCabecalho, completarAvaliacoes } from './avaliacoes-extra.js';

const SITUACOES = { pending: ['Pendente', 'warning'], approved: ['Aprovada', 'success'], rejected: ['Rejeitada', 'danger'], hidden: ['Oculta', 'neutral'] };
const ORIGENS = { admin: 'Cadastro no painel', site: 'Enviada pelo cliente', importacao: 'Importação' };
const estrelas = (n) => `<span class="stars" aria-label="${n} de 5 estrelas">${'★'.repeat(n)}<span class="off">${'★'.repeat(5 - n)}</span></span>`;
const dia = (v) => (v ? new Date(v + (String(v).length === 10 ? 'T12:00:00' : '')).toLocaleDateString('pt-BR') : '');
let filtro = { status: '', produto: '', nota: '' }, pagina = 0;

export async function avaliacoes(box, ctx) {
  if (ctx.params.status !== undefined && ctx.params.status !== filtro._de) { filtro = { status: ctx.params.status, produto: '', nota: '', _de: ctx.params.status }; pagina = 0; }
  const call = (acao, dados = {}) => ctx.request('/rest/v1/rpc/sc_avaliacao', { acao, dados });
  let resumo, lista;
  try { [resumo, lista] = await Promise.all([call('painel'), call('listar', { status: filtro.status, produto: filtro.produto, nota: filtro.nota, pagina })]); }
  catch (e) { box.innerHTML = cabecalho('Avaliações') + `<div class="notice notice--warning">${icon('alert', 18)}<div>Não foi possível abrir as avaliações. Se a migração 017 ainda não foi aplicada no banco, aplique-a primeiro. (${esc(e.message)})</div></div>`; return; }
  if (!ctx.ativo()) return;
  ctx.contador('avaliacoes', resumo.pendentes, true);
  const media = resumo.media == null ? '—' : Number(resumo.media).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const chip = (v, t, n) => `<button type="button" class="chip" data-status="${v}" aria-pressed="${filtro.status === v}">${t}${n != null ? `<span class="n">${num(n)}</span>` : ''}</button>`;
  box.innerHTML = cabecalho('Avaliações', 'Somente avaliações <b>aprovadas</b> aparecem na loja. As enviadas pelo site chegam como pendentes para moderação.',
    botoesCabecalho() + `<button type="button" class="btn btn--primary" data-nova>${icon('plus', 16)} Criar avaliação</button>`) +
    `<div class="notice notice--warning" data-aviso-052 hidden>${icon('alert', 18)}<div>Canal, destaque, resposta da loja, importação por CSV e pedidos de avaliação dependem da migração 052 (db/migrations/052_avaliacoes_reais.sql).</div></div>` +
    `<section class="kpis">${[
      ['Pendentes', resumo.pendentes, 'clock', resumo.pendentes ? 'amber' : '', 'pending'],
      ['Aprovadas', resumo.aprovadas, 'check', 'green', 'approved'],
      ['Total', resumo.total, 'star', '', ''],
      ['Nota média', media, 'star', '', null],
      ['Produtos sem avaliação', resumo.produtos_sem_avaliacao, 'box', '', null],
    ].map(([t, v, ic, tom, st]) => `<${st != null ? `button type="button" data-status="${st}"` : 'article'} class="kpi${tom ? ' kpi--' + tom : ''}${st != null ? ' kpi--link' : ''}${t === 'Pendentes' && resumo.pendentes ? ' kpi--alert' : ''}"><span class="kpi-top">${t}<span class="kpi-ico">${icon(ic, 18)}</span></span><strong>${esc(typeof v === 'number' ? num(v) : v)}</strong></${st != null ? 'button' : 'article'}>`).join('')}</section>` +
    '<div class="grid-3-1 mt-3"><section class="card">' +
    `<div class="toolbar"><div class="chips">${chip('', 'Todas')}${chip('pending', 'Pendentes', resumo.pendentes)}${chip('approved', 'Aprovadas', resumo.aprovadas)}${chip('rejected', 'Rejeitadas')}${chip('hidden', 'Ocultas')}</div></div>` +
    `<form class="toolbar" data-filtro><label class="search">${icon('search', 18)}<input name="produto" maxlength="100" placeholder="Filtrar por produto (nome ou identificador)" value="${esc(filtro.produto)}" aria-label="Produto"></label>` +
    `<select class="select" name="nota" aria-label="Nota"><option value="">Todas as notas</option>${[5, 4, 3, 2, 1].map((n) => `<option value="${n}"${String(filtro.nota) === String(n) ? ' selected' : ''}>${n} estrela${n > 1 ? 's' : ''}</option>`).join('')}</select>` +
    `<button class="btn btn--primary">${icon('filter', 16)} Filtrar</button>${filtro.produto || filtro.nota ? '<button type="button" class="btn btn--ghost" data-limpar>Limpar</button>' : ''}</form>` +
    (lista.length ? lista.map((r, i) => {
      const [st, tom] = SITUACOES[r.status] || [r.status, 'neutral'];
      return `<article class="review-card" data-i="${i}"><div class="review-top"><div><b>${esc(r.produto_nome)}</b><div>${estrelas(Number(r.nota))} ${r.titulo ? `<b>${esc(r.titulo)}</b>` : ''}</div></div>${badge(st, tom)}</div>` +
        `<p>${esc(r.comentario)}</p><div class="meta"><span><b>${esc(r.nome)}</b></span><span>${esc(dia(r.data))}</span>${r.verificada ? `<span class="text-success">${icon('check', 14)} Compra verificada${r.pedido ? ' · pedido Nº ' + esc(r.pedido) : ''}</span>` : ''}<span>${esc(ORIGENS[r.origem] || r.origem)}</span>${r.fotos?.length ? `<span>${r.fotos.length} foto(s)</span>` : ''}${r.autorizacao ? `<span title="${esc(r.autorizacao)}">Autorização registrada</span>` : ''}${r.moderado_em ? `<span>Moderada em ${esc(new Date(r.moderado_em).toLocaleString('pt-BR'))}</span>` : ''}</div>` +
        '<div class="row">' + (r.status !== 'approved' ? `<button type="button" class="btn btn--success btn--sm" data-mod="approved">${icon('check', 15)} Aprovar</button>` : '') +
        (r.status !== 'rejected' && r.status !== 'hidden' ? `<button type="button" class="btn btn--secondary btn--sm" data-mod="rejected">Rejeitar</button>` : '') +
        (r.status === 'approved' ? `<button type="button" class="btn btn--secondary btn--sm" data-mod="hidden">${icon('eyeoff', 15)} Ocultar da loja</button>` : '') +
        `<span class="spacer"></span><button type="button" class="btn btn--ghost btn--sm" data-editar>${icon('edit', 15)} Editar</button><button type="button" class="btn btn--ghost btn--icon btn--sm" data-remover aria-label="Excluir avaliação" title="Excluir">${icon('trash', 16)}</button></div></article>`;
    }).join('') : empty({ icone: 'star', titulo: 'Nenhuma avaliação com estes filtros', texto: filtro.status === 'pending' ? 'Nenhuma avaliação aguardando moderação. 🎉' : '' })) +
    paginacao(pagina, lista.length) + '</section>' +
    `<aside class="card"><div class="card-head"><h2>Mais avaliados</h2></div><div class="card-body">${resumo.mais_avaliados?.length ? '<ol class="rank">' + resumo.mais_avaliados.map((p) => `<li><b title="${esc(p.nome)}">${esc(p.nome)}</b><span class="muted">${esc(p.avaliacoes)} · ${esc(String(p.media).replace('.', ','))}★</span></li>`).join('') + '</ol>' : empty({ icone: 'star', titulo: 'Ainda sem avaliações aprovadas' })}</div></aside></div>`;

  for (const b of box.querySelectorAll('[data-status]')) b.onclick = () => { filtro = { ...filtro, status: b.dataset.status }; pagina = 0; ctx.recarregar(); };
  const f = box.querySelector('[data-filtro]');
  f.onsubmit = (e) => { e.preventDefault(); const d = Object.fromEntries(new FormData(f)); filtro = { ...filtro, produto: d.produto.trim(), nota: d.nota }; pagina = 0; ctx.recarregar(); };
  f.nota.onchange = () => f.requestSubmit();
  const lp = box.querySelector('[data-limpar]'); if (lp) lp.onclick = () => { filtro = { ...filtro, produto: '', nota: '' }; ctx.recarregar(); };
  for (const b of box.querySelectorAll('[data-page]')) b.onclick = () => { pagina = Math.max(0, pagina + Number(b.dataset.page)); ctx.recarregar(); };
  box.querySelector('[data-nova]').onclick = () => formulario(ctx, call, null);
  for (const card of box.querySelectorAll('.review-card')) {
    const r = lista[Number(card.dataset.i)];
    for (const b of card.querySelectorAll('[data-mod]')) b.onclick = () => carregando(b, async () => {
      try { await call('moderar', { id: r.id, status: b.dataset.mod }); ctx.aviso('Avaliação ' + SITUACOES[b.dataset.mod][0].toLowerCase() + '.' + (b.dataset.mod === 'approved' ? ' Já aparece na loja.' : '')); ctx.recarregar(); } catch (e) { ctx.falha(e); }
    });
    card.querySelector('[data-editar]').onclick = () => formulario(ctx, call, r);
    card.querySelector('[data-remover]').onclick = async (e) => {
      if (!(await confirmar({ titulo: 'Excluir definitivamente?', texto: 'A avaliação de ' + r.nome + ' será apagada e não poderá ser recuperada. Para só tirar da loja, use “Ocultar”.', ok: 'Excluir', perigo: true }))) return;
      carregando(e.target.closest('button'), async () => { try { await call('remover', { id: r.id }); ctx.aviso('Avaliação excluída.'); ctx.recarregar(); } catch (err) { ctx.falha(err); } });
    };
  }
  await completarAvaliacoes(box, ctx, lista, filtro).catch((e) => ctx.falha(e));
}

function formulario(ctx, call, r) {
  const novo = !r;
  r = r || { data: new Date().toISOString().slice(0, 10), nota: 5, fotos: [] };
  const d = painelLateral({ titulo: novo ? 'Criar avaliação' : 'Editar avaliação', subtitulo: novo ? 'Cadastre um depoimento real recebido de um cliente (WhatsApp, e-mail, redes), com autorização para publicar.' : esc(r.produto_nome || ''), largura: 'md' });
  let fotos = [...(r.fotos || [])];
  d.corpo.innerHTML = '<form class="form">' +
    `<div class="suggest">${campo('Produto', `<input name="produto" required maxlength="100" value="${esc(r.produto || '')}" autocomplete="off" placeholder="Digite para buscar" class="mono">`, 'Identificador do produto. Digite parte do nome e escolha na lista.')}<div class="suggest-list" data-sug hidden></div></div>` +
    '<div class="form-grid">' + campo('Nome público', `<input name="nome" required minlength="2" maxlength="60" value="${esc(r.nome || '')}" placeholder="Ex.: Carlos M.">`) +
    campo('Nota', `<select name="nota" required>${[5, 4, 3, 2, 1].map((n) => `<option value="${n}"${Number(r.nota) === n ? ' selected' : ''}>${'★'.repeat(n)}${'☆'.repeat(5 - n)} (${n})</option>`).join('')}</select>`) + '</div>' +
    campo('Título (opcional)', `<input name="titulo" maxlength="80" value="${esc(r.titulo || '')}">`) +
    campo('Comentário', `<textarea name="comentario" required minlength="10" maxlength="2000" rows="5">${esc(r.comentario || '')}</textarea>`) +
    '<div class="form-grid">' + campo('Data da avaliação', `<input name="data" type="date" value="${esc(r.data || '')}">`) + (novo ? campo('Situação inicial', '<select name="status"><option value="pending">Pendente</option><option value="approved">Aprovada (publicar)</option></select>') : '<span></span>') + '</div>' +
    campo('Nº do pedido (opcional)', `<input name="pedido" inputmode="numeric" maxlength="12" value="${esc(r.pedido || '')}" placeholder="Ex.: 1042">`, 'Com o número de um pedido pago que tem este produto, a avaliação recebe o selo "Compra verificada" automaticamente.') +
    (novo ? campo('Origem e autorização', '<input name="autorizacao" required minlength="5" maxlength="300" placeholder="Ex.: WhatsApp em 02/12, cliente autorizou publicar">', 'Obrigatório: de onde veio o depoimento e como o cliente autorizou a publicação.') : '') +
    `<div class="upload"><span class="field-label">Fotos (até 4)</span><div class="gallery" data-fotos></div><label class="btn btn--secondary btn--sm">${icon('upload', 15)} Enviar fotos<input type="file" accept="image/jpeg,image/png,image/webp" multiple class="visually-hidden" data-upload></label></div>` +
    `<div class="drawer-foot"><button type="button" class="btn btn--secondary" data-fechar>Cancelar</button><button class="btn btn--primary">${icon('check', 16)} ${novo ? 'Salvar avaliação' : 'Salvar alterações'}</button></div></form>`;
  const f = d.corpo.querySelector('form');
  const original = new URLSearchParams(new FormData(f)).toString();
  d.proteger(() => new URLSearchParams(new FormData(f)).toString() !== original || fotos.length !== (r.fotos || []).length);
  const desenharFotos = () => {
    const g = f.querySelector('[data-fotos]');
    g.innerHTML = fotos.map((k, i) => `<figure><img src="${esc(ctx.imagem(k, 240))}" alt=""><figcaption><button type="button" class="btn btn--danger btn--icon btn--sm" data-tirar="${i}" aria-label="Remover foto">${icon('close', 14)}</button></figcaption></figure>`).join('') || '<p class="muted">Nenhuma foto.</p>';
    for (const b of g.querySelectorAll('[data-tirar]')) b.onclick = () => { fotos.splice(Number(b.dataset.tirar), 1); desenharFotos(); };
  };
  desenharFotos();
  f.querySelector('[data-upload]').onchange = async (e) => {
    const arqs = [...e.target.files].slice(0, 4 - fotos.length);
    if (!arqs.length) return ctx.falha(Error('Limite de 4 fotos por avaliação.'));
    try { for (const a of arqs) fotos.push(await ctx.enviarFoto('avaliacoes', a)); ctx.aviso(arqs.length + ' foto(s) enviada(s).'); } catch (err) { ctx.falha(err); }
    e.target.value = ''; desenharFotos();
  };
  // Busca de produto
  const inp = f.produto, sug = f.querySelector('[data-sug]');
  let timer;
  inp.oninput = () => {
    clearTimeout(timer);
    const q = inp.value.trim();
    if (q.length < 2) { sug.hidden = true; return; }
    timer = setTimeout(async () => {
      try {
        const ps = await call('produtos', { busca: q });
        sug.innerHTML = ps.length ? ps.slice(0, 10).map((p) => `<button type="button" data-slug="${esc(p.slug)}"><span><b>${esc(p.nome)}</b><small class="mono">${esc(p.slug)}</small></span></button>`).join('') : '<p class="muted">Nenhum produto encontrado.</p>';
        sug.hidden = false;
        for (const b of sug.querySelectorAll('[data-slug]')) b.onclick = () => { inp.value = b.dataset.slug; sug.hidden = true; };
      } catch {}
    }, 250);
  };
  f.onsubmit = (e) => { e.preventDefault(); carregando(f.querySelector('.btn--primary'), async () => {
    const dados = { ...Object.fromEntries(new FormData(f)), fotos };
    try { await call(novo ? 'criar' : 'editar', novo ? dados : { ...dados, id: r.id }); d.proteger(null); d.fechar(); ctx.aviso(novo ? 'Avaliação criada.' : 'Avaliação salva.'); ctx.recarregar(); }
    catch (err) { ctx.falha(err); }
  }); };
}
