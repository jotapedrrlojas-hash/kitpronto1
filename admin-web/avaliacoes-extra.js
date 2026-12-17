// Avaliações reais (Fase 5, migração 052): canal de origem, destaque e ordem na loja, resposta da loja, vários produtos,
// importação por CSV, leitura de print e resumo com IA, e pedidos de avaliação após a entrega.
// Regra: a IA nunca escreve avaliação. Ela corrige ortografia (com o antes e o depois), transcreve prints e sugere a RESPOSTA da loja.
import { esc, icon, num, badge, cabecalho, painelLateral, carregando, empty, campo, tabela, relativo } from './ui.js';
import { CANAIS, avaliacoesDoCsv, MODELO_CSV } from './avaliacoes-csv.mjs';

const extra = (ctx, acao, dados = {}) => ctx.request('/rest/v1/rpc/sc_avaliacao_extra', { acao, dados });
const semMigracao = (e) => /sc_avaliacao_extra|could not find|PGRST202|does not exist/i.test(e?.message ?? '');
const AVISO_052 = 'Rode db/migrations/052_avaliacoes_reais.sql no SQL Editor do Supabase para liberar esta função.';
let iaEstado = null;

async function estadoIa(ctx) {
  if (!iaEstado) iaEstado = ctx.servidor('/api/painel/avaliacoes/ia').catch((e) => ({ configurada: false, motivo: e.message }));
  return iaEstado;
}
const ia = (ctx, dados) => ctx.servidor('/api/painel/avaliacoes/ia', dados);

/** Antes e depois da correção de ortografia (o que saiu riscado, o que entrou destacado). */
function diff(partes) {
  return partes.map((p) => p.tipo === 'igual' ? esc(p.texto) : p.tipo === 'removido' ? `<del class="diff-del">${esc(p.texto)}</del>` : `<ins class="diff-add">${esc(p.texto)}</ins>`).join('');
}

/** Botões extras do cabeçalho da tela de avaliações. */
export const botoesCabecalho = () =>
  `<button type="button" class="btn btn--secondary" data-csv>${icon('upload', 16)} Importar CSV</button>` +
  `<button type="button" class="btn btn--secondary" data-print>${icon('image', 16)} Ler print (IA)</button>` +
  `<button type="button" class="btn btn--secondary" data-resumo>${icon('chart', 16)} Resumo (IA)</button>`;

/** Liga os botões do cabeçalho e completa cada card com canal, destaque, resposta, correção e produtos extras. */
export async function completarAvaliacoes(box, ctx, lista, filtro) {
  box.querySelector('[data-csv]').onclick = () => importarCsv(ctx);
  box.querySelector('[data-print]').onclick = () => lerPrint(ctx);
  box.querySelector('[data-resumo]').onclick = () => resumo(ctx, filtro.produto);
  if (!lista.length) return;
  let extras;
  try { extras = await extra(ctx, 'extras', { ids: lista.map((r) => r.id) }); }
  catch (e) { if (semMigracao(e)) { box.querySelector('[data-aviso-052]')?.removeAttribute('hidden'); return; } throw e; }
  if (!ctx.ativo()) return;
  const temIa = (await estadoIa(ctx)).configurada;
  for (const card of box.querySelectorAll('.review-card')) {
    const r = lista[Number(card.dataset.i)], x = extras[r.id];
    if (!x) continue;
    const meta = card.querySelector('.meta');
    if (x.canal) meta.insertAdjacentHTML('beforeend', `<span>${icon('chat', 14)} ${esc(CANAIS[x.canal] || (x.canal === 'site' ? 'Site' : x.canal))}</span>`);
    if (x.incentivada) meta.insertAdjacentHTML('beforeend', '<span title="O cliente recebeu cupom depois de avaliar (qualquer nota). A loja mostra esse aviso.">Com cupom de agradecimento</span>');
    if (x.texto_original) meta.insertAdjacentHTML('beforeend', '<span class="text-info">Ortografia corrigida</span>');
    if (x.vinculos.length) meta.insertAdjacentHTML('beforeend', `<span title="${esc(x.vinculos.map((v) => v.nome).join(', '))}">Também em ${x.vinculos.length} produto(s)</span>`);
    if (x.destaque) card.querySelector('.review-top > div').insertAdjacentHTML('afterbegin', `<span class="badge badge--info">${icon('star', 12)} Destaque${x.posicao != null ? ' #' + esc(x.posicao) : ''}</span> `);
    if (x.resposta) card.querySelector('.meta').insertAdjacentHTML('afterend', `<div class="review-reply"><b>Resposta da loja</b><p>${esc(x.resposta)}</p></div>`);
    const linha = card.querySelector('.row .spacer');
    linha.insertAdjacentHTML('beforebegin',
      `<button type="button" class="btn btn--ghost btn--sm" data-destaque aria-pressed="${x.destaque}">${icon('star', 15)} ${x.destaque ? 'Tirar destaque' : 'Destacar'}</button>` +
      `<button type="button" class="btn btn--ghost btn--sm" data-mais>${icon('edit', 15)} Resposta e mais</button>`);
    card.querySelector('[data-destaque]').onclick = (e) => carregando(e.currentTarget, async () => {
      try {
        let posicao = x.posicao;
        if (!x.destaque) { const p = prompt('Posição entre as destacadas (1 = primeira). Deixe vazio para ordenar pela data.', ''); if (p === null) return; posicao = /^\d{1,4}$/.test(p.trim()) ? Number(p) : null; }
        await extra(ctx, 'destacar', { id: r.id, destaque: !x.destaque, posicao: x.destaque ? null : posicao });
        ctx.aviso(x.destaque ? 'Destaque removido.' : 'Avaliação destacada: aparece primeiro na página do produto.'); ctx.recarregar();
      } catch (err) { ctx.falha(err); }
    });
    card.querySelector('[data-mais]').onclick = () => detalhes(ctx, r, x, temIa);
  }
}

/** Painel lateral: canal, resposta da loja (com sugestão da IA), correção de ortografia e produtos extras. */
function detalhes(ctx, r, x, temIa) {
  const d = painelLateral({ titulo: 'Avaliação de ' + r.nome, subtitulo: esc(r.produto_nome || ''), largura: 'md' });
  d.corpo.innerHTML = '<div class="form">' +
    `<blockquote class="quote">${esc(r.comentario)}</blockquote>` +
    (x.texto_original ? `<details><summary>Texto original do cliente (antes da correção)</summary><p class="muted">${esc(x.texto_original)}</p><button type="button" class="btn btn--ghost btn--sm" data-desfazer>Voltar ao texto original</button></details>` : '') +
    (temIa ? `<button type="button" class="btn btn--secondary btn--sm" data-corrigir>${icon('check', 15)} Corrigir ortografia (IA)</button><div data-diff></div>` : '') +
    '<hr>' + campo('Canal de origem', `<select name="canal"><option value="">Não informado</option>${[['site', 'Site'], ...Object.entries(CANAIS)].map(([v, t]) => `<option value="${v}"${x.canal === v ? ' selected' : ''}>${t}</option>`).join('')}</select>`) +
    '<hr>' + campo('Resposta da loja (aparece abaixo da avaliação, na loja)', `<textarea name="resposta" rows="4" maxlength="1000">${esc(x.resposta || '')}</textarea>`, 'Deixe vazio para não mostrar resposta.') +
    `<div class="row">${temIa ? `<button type="button" class="btn btn--ghost btn--sm" data-sugerir>${icon('chat', 15)} Sugerir resposta (IA)</button>` : ''}<span class="spacer"></span><button type="button" class="btn btn--primary btn--sm" data-responder>Salvar resposta</button></div>` +
    '<hr>' + campo('Mostrar também em outros produtos', `<textarea name="vinculos" rows="2" class="mono" placeholder="identificador-1, identificador-2">${esc(x.vinculos.map((v) => v.slug).join(', '))}</textarea>`,
      'Ex.: o mesmo modelo em outra cor. Nos produtos extras a avaliação não leva o selo de compra verificada. Até 20.') +
    `<div class="row"><span class="spacer"></span><button type="button" class="btn btn--primary btn--sm" data-vincular>Salvar produtos</button></div></div>`;
  const q = (s) => d.corpo.querySelector(s);
  const salvo = (m) => { ctx.aviso(m); ctx.recarregar(); };
  q('[name=canal]').onchange = async (e) => { try { await extra(ctx, 'canal', { id: r.id, canal: e.target.value }); salvo('Canal salvo.'); } catch (err) { ctx.falha(err); } };
  q('[data-responder]').onclick = (e) => carregando(e.currentTarget, async () => { try { await extra(ctx, 'responder', { id: r.id, resposta: q('[name=resposta]').value }); salvo('Resposta salva.'); } catch (err) { ctx.falha(err); } });
  q('[data-vincular]').onclick = (e) => carregando(e.currentTarget, async () => {
    const produtos = [...new Set(q('[name=vinculos]').value.split(/[\s,;]+/).map((s) => s.trim().toLowerCase()).filter(Boolean))];
    try { await extra(ctx, 'vincular', { id: r.id, produtos }); salvo(produtos.length ? `Avaliação ligada a ${produtos.length} produto(s) extra(s).` : 'Produtos extras removidos.'); } catch (err) { ctx.falha(err); }
  });
  const desfazer = q('[data-desfazer]');
  if (desfazer) desfazer.onclick = (e) => carregando(e.currentTarget, async () => { try { await extra(ctx, 'desfazer_correcao', { id: r.id }); d.fechar(); salvo('Texto original restaurado.'); } catch (err) { ctx.falha(err); } });
  const sugerir = q('[data-sugerir]');
  if (sugerir) sugerir.onclick = (e) => carregando(e.currentTarget, async () => {
    try { const s = await ia(ctx, { acao: 'sugerir_resposta', id: r.id }); q('[name=resposta]').value = s.resposta; ctx.aviso('Sugestão pronta. Revise e edite antes de salvar.'); } catch (err) { ctx.falha(err); }
  });
  const corrigir = q('[data-corrigir]');
  if (corrigir) corrigir.onclick = (e) => carregando(e.currentTarget, async () => {
    try {
      const c = await ia(ctx, { acao: 'corrigir', id: r.id });
      const alvo = q('[data-diff]');
      if (!c.mudou) { alvo.innerHTML = '<p class="muted">Nenhum erro de ortografia encontrado.</p>'; return; }
      alvo.innerHTML = '<div class="diff-box"><p class="field-label">Antes e depois (riscado sai, destacado entra)</p>' +
        (c.titulo ? `<p><b>${diff(c.diferenca_titulo)}</b></p>` : '') + `<p>${diff(c.diferenca)}</p>` +
        `<div class="row"><button type="button" class="btn btn--secondary btn--sm" data-descartar>Descartar</button><span class="spacer"></span><button type="button" class="btn btn--primary btn--sm" data-aceitar>Aplicar correção</button></div>` +
        '<p class="muted">O texto original fica guardado e pode ser restaurado.</p></div>';
      alvo.querySelector('[data-descartar]').onclick = () => { alvo.innerHTML = ''; };
      alvo.querySelector('[data-aceitar]').onclick = (ev) => carregando(ev.currentTarget, async () => {
        try { await extra(ctx, 'corrigir', { id: r.id, comentario: c.comentario, titulo: c.titulo }); d.fechar(); salvo('Correção aplicada.'); } catch (err) { ctx.falha(err); }
      });
    } catch (err) { ctx.falha(err); }
  });
}

/** Formulário comum de importação: autorização, situação e confirmação. */
function confirmarLote(ctx, d, itens, { canalPadrao = '' } = {}) {
  d.corpo.querySelector('[data-confirmar]').innerHTML = `<form class="form" data-lote>` +
    campo('Como os clientes autorizaram a publicação', '<input name="autorizacao" required minlength="10" maxlength="300" placeholder="Ex.: Autorizaram por WhatsApp em 06/12/2026">', 'Obrigatório e fica registrado em cada avaliação.') +
    campo('Situação', '<select name="status"><option value="pending">Pendente (revisar antes de publicar)</option><option value="approved">Aprovada (publicar já)</option></select>') +
    `<div class="drawer-foot"><button type="button" class="btn btn--secondary" data-fechar>Cancelar</button><button class="btn btn--primary">${icon('check', 16)} Importar ${num(itens().length)} avaliação(ões)</button></div></form>`;
  const f = d.corpo.querySelector('[data-lote]');
  f.querySelector('[data-fechar]').onclick = () => d.fechar();
  f.onsubmit = (e) => { e.preventDefault(); carregando(f.querySelector('.btn--primary'), async () => {
    const lista = itens();
    if (!lista.length) return ctx.falha(Error('Nenhuma avaliação para importar.'));
    try {
      const r = await extra(ctx, 'importar', { autorizacao: f.autorizacao.value, status: f.status.value, itens: lista.map((i) => ({ ...i, canal: i.canal || canalPadrao })) });
      d.proteger(null); d.fechar(); ctx.aviso(`${num(r.importadas)} avaliação(ões) importada(s).`); ctx.recarregar();
    } catch (err) { ctx.falha(semMigracao(err) ? Error(AVISO_052) : err); }
  }); };
}

function importarCsv(ctx) {
  const d = painelLateral({ titulo: 'Importar avaliações por CSV', subtitulo: 'Depoimentos reais que você já recebeu (WhatsApp, Instagram, marketplace, e-mail). Até 300 por arquivo, tudo ou nada.', largura: 'lg' });
  let itens = [];
  d.corpo.innerHTML = '<div class="form">' +
    '<p>Colunas: <span class="mono">produto; nome; nota; comentario; titulo; data; canal</span>. Produto é o identificador da página (ex.: <span class="mono">chuteira-x-campo</span>). Título, data e canal são opcionais.</p>' +
    `<div class="row"><button type="button" class="btn btn--ghost btn--sm" data-modelo>${icon('download', 15)} Baixar modelo</button>` +
    `<label class="btn btn--secondary btn--sm">${icon('upload', 15)} Escolher arquivo .csv<input type="file" accept=".csv,text/csv" class="visually-hidden" data-arquivo></label></div>` +
    '<div data-previa></div><div data-confirmar></div></div>';
  d.corpo.querySelector('[data-modelo]').onclick = () => {
    const url = URL.createObjectURL(new Blob([MODELO_CSV], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a'); a.href = url; a.download = 'modelo-avaliacoes.csv'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 5000);
  };
  d.corpo.querySelector('[data-arquivo]').onchange = async (e) => {
    const arq = e.target.files[0];
    if (!arq) return;
    if (arq.size > 2 * 1024 * 1024) return ctx.falha(Error('Arquivo acima de 2 MB.'));
    const r = avaliacoesDoCsv(await arq.text());
    itens = r.erros.length ? [] : r.itens;
    d.corpo.querySelector('[data-previa]').innerHTML = (r.erros.length
      ? `<div class="notice notice--warning">${icon('alert', 18)}<div><b>Corrija a planilha e envie de novo:</b><ul>${r.erros.slice(0, 30).map((m) => `<li>${esc(m)}</li>`).join('')}</ul>${r.erros.length > 30 ? `<p>…e mais ${r.erros.length - 30}.</p>` : ''}</div></div>` : '') +
      tabela([{ titulo: 'Produto', chave: 'produto', classe: 'mono', sort: false }, { titulo: 'Nome', chave: 'nome', sort: false }, { titulo: 'Nota', chave: 'nota', sort: false },
        { titulo: 'Canal', sort: false, html: (i) => esc(CANAIS[i.canal] || '—') }, { titulo: 'Comentário', sort: false, html: (i) => esc(i.comentario.slice(0, 90)) + (i.comentario.length > 90 ? '…' : '') }],
      r.itens.slice(0, 50), { vazio: 'Nenhuma linha válida.' }) + (r.itens.length > 50 ? `<p class="muted">Mostrando 50 de ${num(r.itens.length)}.</p>` : '');
    d.corpo.querySelector('[data-confirmar]').innerHTML = '';
    if (itens.length) { d.proteger(() => true); confirmarLote(ctx, d, () => itens); }
  };
}

/** Reduz o print no navegador (JPEG até 1600 px) para caber no limite de envio. */
async function printReduzido(arquivo) {
  const img = await createImageBitmap(arquivo);
  const k = Math.min(1, 1600 / Math.max(img.width, img.height));
  const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  const blob = await new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.85));
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

async function lerPrint(ctx) {
  const est = await estadoIa(ctx);
  const d = painelLateral({ titulo: 'Ler print de conversa (IA)', subtitulo: 'A IA transcreve, palavra por palavra, o que os clientes escreveram. Você confere, escolhe o produto e importa. Nada é inventado nem corrigido.', largura: 'lg' });
  if (!est.configurada) { d.corpo.innerHTML = `<div class="notice notice--warning">${icon('alert', 18)}<div>IA desligada: ${esc(est.motivo || 'cadastre ANTHROPIC_API_KEY na Vercel.')}</div></div>`; return; }
  let msgs = [];
  d.corpo.innerHTML = '<div class="form">' +
    `<label class="btn btn--secondary">${icon('image', 16)} Escolher print (JPG, PNG ou WebP)<input type="file" accept="image/jpeg,image/png,image/webp" class="visually-hidden" data-arquivo></label>` +
    '<div data-lidas></div><div data-confirmar></div></div>';
  d.corpo.querySelector('[data-arquivo]').onchange = async (e) => {
    const arq = e.target.files[0];
    if (!arq) return;
    const alvo = d.corpo.querySelector('[data-lidas]');
    alvo.innerHTML = '<p class="muted">Lendo o print…</p>';
    try {
      const r = await ia(ctx, { acao: 'ler_print', tipo: 'image/jpeg', imagem: await printReduzido(arq) });
      msgs = r.mensagens.map((m) => ({ ...m, usar: true }));
      if (!msgs.length) { alvo.innerHTML = `<p class="muted">Nenhum depoimento de cliente encontrado no print.${r.observacao ? ' ' + esc(r.observacao) : ''}</p>`; return; }
      alvo.innerHTML = (r.observacao ? `<p class="notice">${esc(r.observacao)}</p>` : '') +
        '<div class="form-grid">' + campo('Produto (para todas)', '<input name="produto" required class="mono" placeholder="identificador-do-produto">') +
        campo('Canal', `<select name="canal">${Object.entries(CANAIS).map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select>`) + '</div>' +
        msgs.map((m, i) => `<fieldset class="lida" data-m="${i}"><label class="check"><input type="checkbox" data-usar checked><span>Importar</span></label>` +
          '<div class="form-grid">' + campo('Nome público', `<input data-nome maxlength="60" value="${esc(m.nome)}" placeholder="Ex.: Carlos M.">`) +
          campo('Nota', `<select data-nota><option value="">Escolha</option>${[5, 4, 3, 2, 1].map((n) => `<option value="${n}"${m.nota === n ? ' selected' : ''}>${n} ★</option>`).join('')}</select>`) + '</div>' +
          `<p class="quote">${esc(m.texto)}</p></fieldset>`).join('');
      d.proteger(() => true);
      const coletar = () => {
        const f = d.corpo.querySelector('[data-lidas]');
        const produto = f.querySelector('[name=produto]').value.trim().toLowerCase();
        const lista = [];
        for (const fs of f.querySelectorAll('.lida')) {
          if (!fs.querySelector('[data-usar]').checked) continue;
          const nota = Number(fs.querySelector('[data-nota]').value);
          if (!produto || !nota) throw Error('Informe o produto e a nota de cada depoimento marcado.');
          lista.push({ produto, nome: fs.querySelector('[data-nome]').value.trim(), nota, comentario: msgs[Number(fs.dataset.m)].texto, canal: f.querySelector('[name=canal]').value });
        }
        return lista;
      };
      confirmarLote(ctx, d, () => { try { return coletar(); } catch (err) { ctx.falha(err); return []; } });
    } catch (err) { alvo.innerHTML = ''; ctx.falha(err); }
  };
}

async function resumo(ctx, produto) {
  const est = await estadoIa(ctx);
  const slug = /^[a-z0-9]+(-[a-z0-9]+)*$/.test(produto || '') ? produto : '';
  const d = painelLateral({ titulo: 'Resumo das avaliações (IA)', subtitulo: slug ? 'Produto: <span class="mono">' + esc(slug) + '</span>' : 'Todas as avaliações aprovadas (até 200 mais recentes). Uso interno.', largura: 'md' });
  if (!est.configurada) { d.corpo.innerHTML = `<div class="notice notice--warning">${icon('alert', 18)}<div>IA desligada: ${esc(est.motivo || 'cadastre ANTHROPIC_API_KEY na Vercel.')}</div></div>`; return; }
  d.corpo.innerHTML = '<p class="muted">Lendo as avaliações…</p>';
  try {
    const r = await ia(ctx, { acao: 'resumir', produto: slug });
    const lista = (t, itens, tom) => `<h3>${t}</h3>` + (itens.length ? `<ul class="lista-${tom}">${itens.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>` : '<p class="muted">Nada recorrente.</p>');
    d.corpo.innerHTML = `<div class="form"><p>${esc(r.resumo)}</p>${lista('Pontos fortes', r.pontos_fortes, 'ok')}${lista('Reclamações', r.reclamacoes, 'alerta')}<p class="muted">Baseado em ${num(r.base)} avaliação(ões) aprovada(s). Gerado por IA: confira nas avaliações antes de usar em decisões.</p></div>`;
  } catch (err) { d.corpo.innerHTML = ''; ctx.falha(err); d.fechar(); }
}

// ------------------------------------------------------------------ Tela "Pedidos de avaliação"
const ESTADOS = { aguardando: ['Aguardando', 'neutral'], enviado: ['Enviado', 'info'], respondido: ['Avaliou', 'success'], falhou: ['Falhou', 'danger'], sem_telefone: ['Sem telefone', 'warning'], desligado: ['Desligado', 'neutral'] };

export async function pedidosAvaliacao(box, ctx) {
  let cfg, lista;
  try { [cfg, lista] = await Promise.all([extra(ctx, 'config_pedidos'), extra(ctx, 'pedidos')]); }
  catch (e) { box.innerHTML = cabecalho('Pedidos de avaliação') + `<div class="notice notice--warning">${icon('alert', 18)}<div>${esc(semMigracao(e) ? AVISO_052 : e.message)}</div></div>`; return; }
  if (!ctx.ativo()) return;
  const link = (t) => (ctx.loja || location.origin).replace(/\/$/, '') + '/avaliar/' + t;
  const ro = cfg.editor ? '' : ' disabled';
  box.innerHTML = cabecalho('Pedidos de avaliação', 'Quando um pedido é marcado como <b>entregue</b>, nasce um link único para o cliente avaliar (selo de compra verificada). As avaliações chegam pendentes para moderação.') +
    `<section class="card"><div class="card-head"><h2>Envio automático pelo WhatsApp</h2></div><form class="card-body form" data-cfg>` +
    `<label class="check"><input type="checkbox" name="ligado"${cfg.ligado ? ' checked' : ''}${ro}><span>Enviar o link pelo WhatsApp (todo dia às 10h)</span></label>` +
    '<div class="form-grid">' + campo('Dias depois da entrega', `<input name="dias" type="number" min="0" max="30" value="${esc(cfg.dias)}"${ro}>`) +
    campo('Modelo aprovado na Meta', `<input name="modelo" maxlength="512" class="mono" value="${esc(cfg.modelo || '')}" placeholder="pedido_avaliacao"${ro}>`, 'Modelo de "Utilidade" com 2 variáveis: {{1}} primeiro nome e {{2}} link de avaliação.') +
    campo('Idioma do modelo', `<input name="idioma" maxlength="5" class="mono" value="${esc(cfg.idioma || 'pt_BR')}"${ro}>`) +
    campo('Cupom de agradecimento (opcional)', `<select name="cupom"${ro}><option value="">Sem cupom</option>${cfg.cupons.map((c) => `<option${c === cfg.cupom ? ' selected' : ''}>${esc(c)}</option>`).join('')}</select>`, 'Mostrado depois de avaliar, com qualquer nota. A loja avisa que a avaliação recebeu cupom (exigência do CDC/Conar contra avaliação enganosa).') + '</div>' +
    (cfg.editor ? `<div class="row"><span class="spacer"></span><button class="btn btn--primary">${icon('check', 16)} Salvar</button></div>` : '<p class="muted">Só administrador e gerente alteram esta configuração.</p>') + '</form></section>' +
    `<section class="card mt-3"><div class="card-head"><h2>Últimos pedidos entregues</h2></div>` +
    tabela([
      { titulo: 'Pedido', sort: false, html: (p) => 'Nº ' + esc(p.numero) },
      { titulo: 'Cliente', sort: false, html: (p) => esc(p.nome || '—') },
      { titulo: 'Situação', sort: false, html: (p) => { const [t, tom] = ESTADOS[p.estado] || [p.estado, 'neutral']; return badge(t, tom) + (p.motivo ? ` <small class="muted">${esc(p.motivo)}</small>` : ''); } },
      { titulo: 'Envio', sort: false, html: (p) => esc(p.enviado_em ? relativo(p.enviado_em) : p.estado === 'aguardando' ? 'a partir de ' + new Date(p.enviar_em).toLocaleDateString('pt-BR') : '—') },
      { titulo: 'Avaliações', sort: false, html: (p) => esc(num(p.avaliacoes)) },
      { titulo: 'Link', sort: false, html: (p) => `<button type="button" class="btn btn--ghost btn--sm" data-copiar="${esc(link(p.token))}">${icon('copy', 14)} Copiar</button>` +
        (p.telefone ? ` <a class="btn btn--ghost btn--sm" target="_blank" rel="noopener" href="https://wa.me/55${esc(String(p.telefone).replace(/\D/g, '').replace(/^55(?=\d{10,11}$)/, ''))}?text=${encodeURIComponent(`Olá${p.nome ? ', ' + String(p.nome).split(' ')[0] : ''}! Como foi a sua chuteira? Conta pra gente: ${link(p.token)}`)}">${icon('chat', 14)} WhatsApp</a>` : '') },
    ], lista, { vazio: 'Nenhum pedido entregue desde a migração 052.' }) + '</section>';
  const f = box.querySelector('[data-cfg]');
  if (cfg.editor) f.onsubmit = (e) => { e.preventDefault(); carregando(f.querySelector('.btn--primary'), async () => {
    try {
      await extra(ctx, 'salvar_config_pedidos', { ligado: f.ligado.checked, dias: f.dias.value, modelo: f.modelo.value.trim(), idioma: f.idioma.value.trim(), cupom: f.cupom.value });
      ctx.aviso('Configuração salva.' + (f.ligado.checked && !f.modelo.value.trim() ? ' Sem o nome do modelo nada é enviado; use os links manuais.' : ''));
      ctx.recarregar();
    } catch (err) { ctx.falha(err); }
  }); };
  else f.onsubmit = (e) => e.preventDefault();
  for (const b of box.querySelectorAll('[data-copiar]')) b.onclick = async () => {
    try { await navigator.clipboard.writeText(b.dataset.copiar); ctx.aviso('Link copiado.'); } catch { prompt('Copie o link:', b.dataset.copiar); }
  };
}
