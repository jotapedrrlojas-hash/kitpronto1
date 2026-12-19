// Importar avaliações recebidas pelo WhatsApp: colar a conversa (ou mensagens), conferir a prévia e importar.
// O banco (sc_avaliacao_importar, migração 021) exige autorização registrada, nota de 1 a 5 e produto real,
// grava tudo ou nada e nunca marca "compra verificada". Por padrão as avaliações entram como pendentes.
import { esc, icon, cabecalho, carregando, campo } from './ui.js';
import { lerWhatsapp } from './whatsapp-parser.js';

let estado = { texto: '', itens: [], produto: '', produtoNome: '', ignorar: '' };

export async function whatsapp(box, ctx) {
  const call = (acao, dados = {}) => ctx.request('/rest/v1/rpc/sc_avaliacao', { acao, dados });

  const desenhar = () => {
    const prontos = estado.itens.filter((i) => i.incluir);
    box.innerHTML = cabecalho('Importar avaliações do WhatsApp', 'Cole a conversa exportada do WhatsApp (ou as mensagens copiadas). Confira cada depoimento, escolha o produto e a nota e importe. Somente depoimentos reais, com autorização do cliente.',
      `<a class="btn btn--secondary" href="#/avaliacoes">${icon('star', 16)} Ver avaliações</a>`) +
      '<div class="grid-3-1"><div class="stack">' +
      `<section class="card"><div class="card-head"><div><h2>1. Cole as mensagens</h2><p>Aceita a conversa exportada (Android ou iPhone) ou blocos separados por linha em branco com “Nome:” e “Nota:”. Mídias e mensagens do sistema são ignoradas; mensagens seguidas da mesma pessoa viram um depoimento.</p></div></div><div class="card-body form">` +
      campo('Mensagens', `<textarea data-texto rows="9" maxlength="60000" placeholder="06/12/2026 14:32 - João Silva: Chuteira chegou rápido e serviu certinho ⭐⭐⭐⭐⭐">${esc(estado.texto)}</textarea>`) +
      campo('Ignorar mensagens de (nomes separados por vírgula)', `<input data-ignorar maxlength="300" value="${esc(estado.ignorar)}" placeholder="Nome da loja, Atendimento">`, 'Use para tirar as respostas da própria loja.') +
      `<div class="row"><button type="button" class="btn btn--primary" data-ler>${icon('list', 16)} Ler mensagens</button>${estado.itens.length ? `<span class="muted">${estado.itens.length} depoimento(s) encontrado(s)</span>` : ''}</div></div></section>` +
      (estado.itens.length ? `<section class="card"><div class="card-head"><div><h2>2. Confira a prévia</h2><p>Nome público curto (nunca o telefone). A nota só vem preenchida quando o cliente escreveu (⭐, “5/5”, “nota 5”); confira as demais.</p></div></div><div class="card-body stack">` +
        estado.itens.map((it, i) => `<article class="fieldset wa-item${it.incluir ? '' : ' is-off'}" data-i="${i}"><div class="row"><label class="switch grow"><input type="checkbox" data-k="incluir"${it.incluir ? ' checked' : ''}> <b>Importar</b></label>` +
          `<select class="select" data-k="nota" aria-label="Nota"><option value="">Nota…</option>${[5, 4, 3, 2, 1].map((n) => `<option value="${n}"${Number(it.nota) === n ? ' selected' : ''}>${'★'.repeat(n)}${'☆'.repeat(5 - n)}</option>`).join('')}</select></div>` +
          '<div class="form-grid">' + campo('Nome público', `<input data-k="nome" maxlength="60" value="${esc(it.nome)}">`) + campo('Data', `<input type="date" data-k="data" value="${esc(it.data)}">`) + '</div>' +
          campo('Depoimento', `<textarea data-k="comentario" rows="3" maxlength="2000">${esc(it.comentario)}</textarea>`) +
          campo('Produto (opcional: se vazio, usa o produto do lote)', `<input data-k="produto" class="mono" maxlength="100" value="${esc(it.produto || '')}" placeholder="${esc(estado.produto || 'identificador-do-produto')}">`) +
          '</article>').join('') + '</div></section>' : '') +
      '</div>' +
      `<aside class="stack"><section class="card"><div class="card-head"><h2>3. Importar</h2></div><div class="card-body form" data-final>` +
      `<div class="suggest">${campo('Produto do lote', `<input data-produto class="mono" maxlength="100" value="${esc(estado.produto)}" placeholder="Digite o nome do produto" autocomplete="off">`, estado.produtoNome ? esc(estado.produtoNome) : 'Vale para os depoimentos sem produto próprio.')}<div class="suggest-list" data-sug hidden></div></div>` +
      campo('Autorização dos clientes', '<textarea data-aut rows="3" maxlength="300" placeholder="Ex.: Clientes autorizaram a publicação pelo WhatsApp em 06/12/2026."></textarea>', 'Obrigatório. Fica registrado em cada avaliação.') +
      campo('Situação', '<select data-status><option value="pending">Pendente (moderar depois)</option><option value="approved">Aprovada (publicar já)</option></select>') +
      `<button type="button" class="btn btn--primary" data-importar${prontos.length ? '' : ' disabled'}>${icon('upload', 16)} Importar ${prontos.length} avaliação(ões)</button>` +
      '<p class="muted small">Tudo ou nada: se um depoimento tiver erro, nada é gravado e o painel diz qual corrigir. Avaliações importadas não recebem o selo de compra verificada.</p>' +
      '</div></section></aside></div>';
    ligar();
  };

  const ligar = () => {
    const txt = box.querySelector('[data-texto]');
    txt.oninput = () => { estado.texto = txt.value; };
    box.querySelector('[data-ignorar]').oninput = (e) => { estado.ignorar = e.target.value; };
    box.querySelector('[data-ler]').onclick = () => {
      estado.itens = lerWhatsapp(estado.texto, { ignorar: estado.ignorar.split(',') }).slice(0, 100);
      if (!estado.itens.length) ctx.falha(Error('Nenhum depoimento encontrado. Confira o formato das mensagens.'));
      desenhar();
    };
    for (const art of box.querySelectorAll('.wa-item')) {
      const it = estado.itens[Number(art.dataset.i)];
      for (const el of art.querySelectorAll('[data-k]')) {
        el.oninput = el.onchange = () => {
          const k = el.dataset.k;
          it[k] = el.type === 'checkbox' ? el.checked : el.value.trim();
          if (k === 'incluir') { art.classList.toggle('is-off', !el.checked); atualizarBotao(); }
        };
      }
    }
    // Busca de produto do lote
    const inp = box.querySelector('[data-produto]'), sug = box.querySelector('[data-sug]');
    let timer;
    inp.oninput = () => {
      estado.produto = inp.value.trim(); estado.produtoNome = '';
      clearTimeout(timer);
      const q = inp.value.trim();
      if (q.length < 2) { sug.hidden = true; return; }
      timer = setTimeout(async () => {
        try {
          const ps = await call('produtos', { busca: q });
          sug.innerHTML = ps.length ? ps.slice(0, 10).map((p) => `<button type="button" data-slug="${esc(p.slug)}" data-nome="${esc(p.nome)}"><span><b>${esc(p.nome)}</b><small class="mono">${esc(p.slug)}</small></span></button>`).join('') : '<p class="muted">Nenhum produto encontrado.</p>';
          sug.hidden = false;
          for (const b of sug.querySelectorAll('[data-slug]')) b.onclick = () => { estado.produto = b.dataset.slug; estado.produtoNome = b.dataset.nome; inp.value = b.dataset.slug; sug.hidden = true; };
        } catch { /* busca é só ajuda */ }
      }, 250);
    };
    const btn = box.querySelector('[data-importar]');
    const atualizarBotao = () => { const n = estado.itens.filter((i) => i.incluir).length; btn.disabled = !n; btn.innerHTML = `${icon('upload', 16)} Importar ${n} avaliação(ões)`; };
    btn.onclick = () => carregando(btn, async () => {
      const itens = estado.itens.filter((i) => i.incluir).map((i) => ({ produto: i.produto || estado.produto, nome: i.nome, nota: i.nota ? String(i.nota) : '', comentario: i.comentario, data: i.data }));
      const semProduto = itens.findIndex((i) => !i.produto);
      if (semProduto >= 0) return ctx.falha(Error(`Avaliação ${semProduto + 1}: escolha o produto (do lote ou do próprio depoimento).`));
      const semNota = itens.findIndex((i) => !i.nota);
      if (semNota >= 0) return ctx.falha(Error(`Avaliação ${semNota + 1}: escolha a nota.`));
      try {
        const r = await ctx.request('/rest/v1/rpc/sc_avaliacao_importar', { dados: { itens, autorizacao: box.querySelector('[data-aut]').value.trim(), status: box.querySelector('[data-status]').value } });
        ctx.aviso(`${r.importadas} avaliação(ões) importada(s)${r.status === 'approved' ? ' e publicada(s) na loja' : ' como pendentes'}.`);
        estado = { texto: '', itens: [], produto: '', produtoNome: '', ignorar: estado.ignorar };
        desenhar();
      } catch (e) { ctx.falha(e); }
    });
  };
  if (!ctx.ativo()) return;
  desenhar();
}

