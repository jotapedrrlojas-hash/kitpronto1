// Editor da página inicial: barra do topo, seções (ativar e ordenar), produtos em destaque e cards de categorias.
// Banners ficam na tela Banners. Tudo vai para o mesmo rascunho (sc_home) e só muda a loja ao publicar.
import { esc, icon, brl, cabecalho, carregando, empty, campo } from './ui.js';
import { escolherProdutos, baseProdutos } from './seletor-produtos.js';
import { slugify } from './pastas-plano.js';
import { OFERTA_CAMPOS, limparOferta } from './oferta-textos.mjs';
import { carregarHome, barraPublicacao, ligarBarra, SECOES, CATS, TEXTOS, LIMITE, ICONES_VANTAGEM, vantagensPadrao, topoPadrao } from './home-estado.js';

/** Tabela inicial (Adidas), a mesma da loja enquanto nada for salvo: [BR, EUR, US, CM]. */
const TABELA_PADRAO = () => [{ key: 'adidas', name: 'Adidas', rows: [['36', '38 2/3', '6', '24'], ['37', '39 1/3', '6.5', '24.5'], ['38', '40', '7', '25'], ['39', '41 1/3', '8', '26'],
  ['40', '42', '8.5', '26.5'], ['41', '43 1/3', '9.5', '27.5'], ['42', '44', '10', '28'], ['43', '45 1/3', '11', '29'], ['44', '46', '11.5', '29.5']] }];
/** Texto do painel (uma linha por numeração: "40; 42; 8.5; 26.5") ↔ linhas da tabela. */
const tabelaTexto = (rows) => rows.map((r) => r.join('; ')).join('\n');
const lerTabela = (txt) => String(txt).split('\n').map((l) => l.split(/[;\t]/).map((x) => x.trim().slice(0, 10))).filter((r) => r[0]).map((r) => [0, 1, 2, 3].map((i) => r[i] || ''));

export async function homepage(box, ctx) {
  const h = await carregarHome(ctx);
  if (!ctx.ativo()) return;
  let cfg = structuredClone(h.config);
  if (!Array.isArray(cfg.brands)) cfg.brands = [];
  if (!Array.isArray(cfg.size_charts)) cfg.size_charts = TABELA_PADRAO();
  cfg.offer_page = limparOferta(cfg.offer_page);
  const inicial = JSON.stringify(cfg);
  let marcas = []; // nomes das marcas com produto na base (para enviar o logo de cada uma)
  const info = new Map(); // slug → produto da base (nome, foto, categoria, preço)
  const nomeSecao = (id) => SECOES.find((x) => x[0] === id)?.[1] || id;

  const resumoUm = (slug) => { const p = info.get(slug); return `<div class="pick"><span class="thumb">${p?.capa ? `<img src="${esc(ctx.imagem(p.capa, 240))}" alt="">` : icon('image', 18)}</span><span class="grow"><b>${esc(p?.nome || slug)}</b><small>${esc(p?.categoria || '')}</small></span></div>`; };
  const desenhar = () => {
    box.innerHTML = cabecalho('Página inicial', 'Organize as seções da página inicial, escolha os produtos em destaque e ajuste a barra do topo. Salve, confira na prévia e publique.',
      `<a class="btn btn--secondary" href="#/banners">${icon('banner', 16)} Gerenciar banners</a>` + (h.temPublicado || h.temRascunho ? `<a class="btn btn--ghost" href="${esc(ctx.loja)}/" target="_blank" rel="noopener">${icon('external', 16)} Ver loja</a>` : '')) +
      '<div class="grid-3-1"><div class="stack">' +
      // Seções
      `<section class="card"><div class="card-head"><div><h2>Seções e ordem</h2><p>Arraste para reordenar. Desative para ocultar da página. O carrossel de banners fica sempre no topo.</p></div></div><div class="card-body"><ol class="sortable" data-secoes>` +
      cfg.sections.map((s, i) => `<li draggable="true" data-i="${i}"${s.active ? '' : ' class="is-off"'}><span class="drag-handle" aria-hidden="true">${icon('drag', 18)}</span><span class="grow">${esc(nomeSecao(s.id))}</span>` +
        `<button type="button" class="btn btn--ghost btn--icon btn--sm" data-mover="${i}:-1"${i === 0 ? ' disabled' : ''} aria-label="Subir ${esc(nomeSecao(s.id))}">${icon('up', 16)}</button><button type="button" class="btn btn--ghost btn--icon btn--sm" data-mover="${i}:1"${i === cfg.sections.length - 1 ? ' disabled' : ''} aria-label="Descer ${esc(nomeSecao(s.id))}">${icon('down', 16)}</button>` +
        `<label class="switch"><input type="checkbox" data-secao="${i}"${s.active ? ' checked' : ''} aria-label="Mostrar ${esc(nomeSecao(s.id))}"></label></li>`).join('') + '</ol></div></section>' +
      // Destaques
      `<section class="card"><div class="card-head"><div><h2>Produtos em destaque</h2><p>Seção “Seleção da loja”: até 12 produtos, na ordem escolhida. Sem escolha, a loja mostra dois modelos disponíveis de cada modalidade.</p></div></div><div class="card-body stack">` +
      `<div class="row"><button type="button" class="btn btn--primary" data-escolher-destaques>${icon('plus', 16)} Escolher produtos da loja</button><span class="muted">${cfg.featured.length} de 12</span></div>` +
      (cfg.featured.length ? `<div class="pick-list">${cfg.featured.map((slug, i) => { const p = info.get(slug); return `<div class="pick"><span class="muted strong">${i + 1}</span><span class="thumb">${p?.capa ? `<img src="${esc(ctx.imagem(p.capa, 240))}" alt="">` : icon('image', 18)}</span><span class="grow"><b>${esc(p?.nome || slug)}</b><small>${esc(p ? [p.categoria, p.preco ? brl(p.preco) : ''].filter(Boolean).join(' · ') : 'Produto não encontrado na base (removido ou renomeado)')}</small></span>` +
        `<button type="button" class="btn btn--ghost btn--icon btn--sm" data-fmover="${i}:-1"${i === 0 ? ' disabled' : ''} aria-label="Subir">${icon('up', 16)}</button><button type="button" class="btn btn--ghost btn--icon btn--sm" data-fmover="${i}:1"${i === cfg.featured.length - 1 ? ' disabled' : ''} aria-label="Descer">${icon('down', 16)}</button>` +
        `<button type="button" class="btn btn--ghost btn--icon btn--sm" data-ftirar="${i}" aria-label="Remover ${esc(p?.nome || slug)}">${icon('close', 16)}</button></div>`; }).join('')}</div>` : empty({ icone: 'box', titulo: 'Nenhum produto escolhido', texto: 'Toque em “Escolher produtos da loja” e marque os produtos pela foto.' })) +
      '</div></section>' +
      // Textos das seções
      `<section class="card"><div class="card-head"><div><h2>Textos das seções</h2><p>Troque o texto pequeno de cima, o título e o parágrafo de cada seção. Campo vazio usa o texto padrão (mostrado em cinza). Nos títulos grandes, as duas últimas palavras ficam em destaque.</p></div></div><div class="card-body stack">` +
      cfg.sections.filter((s) => TEXTOS[s.id]).map((s) => {
        const t = TEXTOS[s.id], i = cfg.sections.indexOf(s), mudou = s.kicker || s.title || s.text || s.checkout;
        return `<details class="fieldset secao-textos"${mudou ? ' open' : ''}><summary><b>${esc(nomeSecao(s.id))}</b>${mudou ? ' <small class="muted">· texto personalizado</small>' : ''}${s.active ? '' : ' <small class="muted">· seção oculta</small>'}</summary><div class="form">` +
          campo('Texto pequeno (acima do título)', `<input data-txt="${i}:kicker" maxlength="60" value="${esc(s.kicker || '')}" placeholder="${esc(t.kicker)}">`) +
          campo('Título', `<input data-txt="${i}:title" maxlength="80" value="${esc(s.title || '')}" placeholder="${esc(t.title)}">`) +
          campo('Parágrafo (opcional)', `<textarea data-txt="${i}:text" maxlength="280" rows="2" placeholder="${esc(t.text || 'Sem parágrafo por padrão')}">${esc(s.text || '')}</textarea>`) +
          (s.id === 'clientes' ? campo('Frase no carrinho e na finalização', `<input data-txt="${i}:checkout" maxlength="120" value="${esc(s.checkout || '')}" placeholder="Automático: Mais de X pedidos entregues em todo o Brasil">`, 'Os mesmos textos acima valem para a página “Quem comprou, recebeu” (/clientes). Vazio = texto automático com o número real de pedidos entregues.') : '') +
          (mudou ? `<button type="button" class="btn btn--ghost btn--sm" data-txt-limpar="${i}">${icon('close', 14)} Voltar ao texto padrão</button>` : '') + '</div></details>';
      }).join('') + '</div></section>' +
      // Pré-página de oferta (/oferta), destino dos anúncios
      `<section class="card"><div class="card-head"><div><h2>Pré-página de oferta (/oferta)</h2><p>Página do quiz usada nos anúncios. A oferta em destaque é a promoção principal (Marketing → Brindes e descontos) e as fotos dos pisos vêm dos cards de categorias. Campo vazio usa o texto padrão (em cinza).</p></div>` +
      `<a class="btn btn--ghost btn--sm" href="${esc(ctx.loja)}/oferta" target="_blank" rel="noopener">${icon('external', 16)} Ver página</a></div><div class="card-body form">` +
      OFERTA_CAMPOS.map(([k, rotulo, max, padrao]) => campo(rotulo, k === 'text'
        ? `<textarea data-oferta="${k}" maxlength="${max}" rows="2" placeholder="${esc(padrao)}">${esc(cfg.offer_page[k] || '')}</textarea>`
        : `<input data-oferta="${k}" maxlength="${max}" value="${esc(cfg.offer_page[k] || '')}" placeholder="${esc(padrao)}">`)).join('') +
      (Object.keys(cfg.offer_page).length ? `<button type="button" class="btn btn--ghost btn--sm" data-oferta-limpar>${icon('close', 14)} Voltar aos textos padrão</button>` : '') +
      '<small class="field-help">Os textos mudam na loja depois de salvar o rascunho e publicar.</small></div></section>' +
      '</div><div class="stack">' +
      // Vantagens da página do produto
      `<section class="card"><div class="card-head"><div><h2>Vantagens na página do produto</h2><p>Lista com ícones logo abaixo do botão de compra. Escreva só o que a loja cumpre de verdade (frete, brinde, garantia, prazos).</p></div></div><div class="card-body form">` +
      cfg.perks.map((k, i) => `<div class="row vantagem-edit"><select class="select" data-perk="${i}:icon" aria-label="Ícone da vantagem ${i + 1}">${ICONES_VANTAGEM.map(([v, t]) => `<option value="${v}"${v === k.icon ? ' selected' : ''}>${t}</option>`).join('')}</select>` +
        `<input class="input" data-perk="${i}:text" maxlength="90" value="${esc(k.text)}" aria-label="Texto da vantagem ${i + 1}" placeholder="Ex.: Frete grátis para todo o Brasil">` +
        `<button type="button" class="btn btn--ghost btn--icon btn--sm" data-perk-tirar="${i}" aria-label="Remover vantagem ${i + 1}">${icon('trash', 16)}</button></div>`).join('') +
      `<div class="row">${cfg.perks.length < LIMITE.perks ? `<button type="button" class="btn btn--secondary btn--sm" data-perk-novo>${icon('plus', 16)} Adicionar vantagem</button>` : ''}<button type="button" class="btn btn--ghost btn--sm" data-perk-padrao>Voltar à lista padrão</button></div></div></section>` +
      // Topo
      `<section class="card"><div class="card-head"><div><h2>Barra do topo</h2><p>Avisos curtos no alto de todas as páginas. Com mais de um, eles giram da direita para a esquerda. Até ${LIMITE.topo}.</p></div></div><div class="card-body form">` +
      `<label class="switch"><input type="checkbox" data-top="active"${cfg.topbar.active ? ' checked' : ''}> Mostrar barra</label>` +
      cfg.topbar.items.map((k, i) => `<div class="topo-edit"><select class="select" data-topo="${i}:icon" aria-label="Ícone do aviso ${i + 1}">${ICONES_VANTAGEM.map(([v, t]) => `<option value="${v}"${v === k.icon ? ' selected' : ''}>${t}</option>`).join('')}</select>` +
        `<button type="button" class="btn btn--ghost btn--icon btn--sm" data-topo-tirar="${i}" aria-label="Remover aviso ${i + 1}">${icon('trash', 16)}</button>` +
        `<input class="input" data-topo="${i}:text" maxlength="80" value="${esc(k.text)}" aria-label="Texto do aviso ${i + 1}" placeholder="Ex.: Frete grátis para todo o Brasil">` +
        `<input class="input" data-topo="${i}:href" maxlength="300" value="${esc(k.href || '')}" aria-label="Link do aviso ${i + 1} (opcional)" placeholder="Link opcional, ex.: /entrega"></div>`).join('') +
      `<div class="row">${cfg.topbar.items.length < LIMITE.topo ? `<button type="button" class="btn btn--secondary btn--sm" data-topo-novo>${icon('plus', 16)} Adicionar aviso</button>` : ''}<button type="button" class="btn btn--ghost btn--sm" data-topo-padrao>Voltar aos avisos padrão</button></div></div></section>` +
      // Categorias
      `<section class="card"><div class="card-head"><div><h2>Cards de categorias e atalhos</h2><p>Seção “Escolha seu campo”: as 4 modalidades e os atalhos (Premium, Bolas, Bolsas, Garrafas, Acessórios). Cada atalho só aparece na loja quando tem produto publicado. Capa, texto e ordem de cada card. Capa em pé (proporção 4:5, ex.: 960×1200), JPG, PNG ou WebP até 5 MB.</p></div></div><div class="card-body form">` +
      cfg.categories.map((c, i) => { const cat = CATS.find((x) => x[0] === c.slug) || [c.slug, c.slug, '']; return `<div class="fieldset cat-edit">` +
        `<div class="row"><label class="switch grow"><input type="checkbox" data-cat="${i}:active"${c.active ? ' checked' : ''}> <b>${esc(cat[1])}</b></label>` +
        `<button type="button" class="btn btn--ghost btn--icon btn--sm" data-cmover="${i}:-1"${i === 0 ? ' disabled' : ''} aria-label="Subir ${esc(cat[1])}">${icon('up', 16)}</button><button type="button" class="btn btn--ghost btn--icon btn--sm" data-cmover="${i}:1"${i === cfg.categories.length - 1 ? ' disabled' : ''} aria-label="Descer ${esc(cat[1])}">${icon('down', 16)}</button></div>` +
        `<div class="upload"><span class="field-label">Capa</span><div class="dropzone cat-drop${c.image_key ? ' has-image' : ''}" data-cat-drop="${i}">` +
          (c.image_key ? `<img src="${esc(ctx.imagem(c.image_key, 480))}" alt="Capa atual de ${esc(cat[1])}">` : `${icon('upload', 22)}<b>Arraste a imagem ou clique para enviar</b><span>JPG, PNG ou WebP · até 5 MB</span>`) +
          `<input type="file" accept="image/jpeg,image/png,image/webp" aria-label="Enviar capa de ${esc(cat[1])}"></div>` +
          (c.image_key ? `<button type="button" class="btn btn--ghost btn--sm" data-cat-limpar="${i}">${icon('close', 14)} Remover capa</button>` : '') + '</div>' +
        campo('Texto do card', `<input data-cat="${i}:text" maxlength="40" value="${esc(c.text || '')}" placeholder="${esc(cat[2])}">`) +
        (c.image_key ? '' : `<div class="field"><span class="field-label">Sem capa: usar a foto de um produto (opcional)</span>` +
          (c.product_slug ? resumoUm(c.product_slug) + `<div class="row"><button type="button" class="btn btn--secondary btn--sm" data-cat-produto="${i}">Trocar produto</button><button type="button" class="btn btn--ghost btn--sm" data-cat-produto-limpar="${i}">Tirar</button></div>`
            : `<div class="row"><button type="button" class="btn btn--secondary btn--sm" data-cat-produto="${i}">${icon('image', 16)} Escolher produto</button></div>`) +
          '<small class="field-help">Se ficar vazio, a loja escolhe um modelo da categoria.</small></div>') +
        '</div>'; }).join('') + '</div></section>' +
      // Tabelas de medidas por marca (página do produto → "Tabela de medidas")
      `<section class="card"><div class="card-head"><div><h2>Tabelas de medidas</h2><p>Aparecem no botão “Tabela de medidas” da página de cada chuteira, pela marca do produto. Uma linha por numeração, com as colunas separadas por ponto e vírgula: <b>BR; EUR/FR; US; CM</b> (ex.: <span class="mono">40; 42; 8.5; 26.5</span>). Marca sem tabela mostra só o passo a passo de como medir. Use a tabela oficial de cada marca.</p></div></div><div class="card-body form">` +
      [...new Set([...cfg.size_charts.map((c) => c.name), ...marcas])].filter(Boolean).map((nome) => { const k = slugify(nome), c = cfg.size_charts.find((x) => x.key === k);
        return `<details class="fieldset"${c ? ' open' : ''}><summary><b>${esc(nome)}</b> <small class="muted">${c ? c.rows.length + ' numerações' : 'sem tabela'}</small></summary>` +
          campo('Linhas (BR; EUR/FR; US; CM)', `<textarea rows="${Math.min(16, Math.max(4, (c?.rows.length || 0) + 1))}" class="mono" data-tabela="${esc(k)}" data-tabela-nome="${esc(nome)}" placeholder="40; 42; 8.5; 26.5">${esc(c ? tabelaTexto(c.rows) : '')}</textarea>`, 'Deixe vazio para não mostrar tabela desta marca.') + '</details>'; }).join('') +
      '</div></section>' +
      // Logos das marcas (aba "Marcas" do menu da loja)
      `<section class="card"><div class="card-head"><div><h2>Logos das marcas</h2><p>Aba “Marcas” do menu da loja: aparecem as marcas com produto publicado (até 12). Marca sem logo aparece com o nome. Use logo <b>branco com fundo transparente</b> (PNG ou WebP), porque o quadro é escuro.</p></div></div><div class="card-body">` +
      (marcas.length ? `<div class="marca-logos">${marcas.map((nome) => { const k = slugify(nome), b = cfg.brands.find((x) => x.key === k); return `<div class="marca-logo">` +
        `<div class="dropzone marca-drop${b?.image_key ? ' has-image' : ''}" data-marca-drop="${esc(k)}" data-marca-nome="${esc(nome)}">` +
        (b?.image_key ? `<img src="${esc(ctx.imagem(b.image_key, 480))}" alt="Logo atual de ${esc(nome)}">` : `${icon('upload', 20)}<b>${esc(nome)}</b><span>Enviar logo</span>`) +
        `<input type="file" accept="image/png,image/webp,image/jpeg" aria-label="Enviar logo de ${esc(nome)}"></div>` +
        `<div class="row"><b class="grow">${esc(nome)}</b>${b?.image_key ? `<button type="button" class="btn btn--ghost btn--sm" data-marca-limpar="${esc(k)}">${icon('close', 14)} Remover</button>` : ''}</div></div>`; }).join('')}</div>`
        : empty({ icone: 'tag', titulo: 'Nenhuma marca encontrada', texto: 'As marcas aparecem aqui quando houver produtos com marca cadastrada.' })) +
      '</div></section>' +
      '</div></div>' +
      `<div class="publish-bar${JSON.stringify(cfg) === inicial ? ' is-clean' : ''}" data-salvar-barra>${icon('edit', 20)}<p><b data-estado>${JSON.stringify(cfg) === inicial ? 'Sem alterações neste formulário.' : 'Alterações não salvas.'}</b> Salvar gera um rascunho com link de prévia (válido por 2 horas).</p><button type="button" class="btn btn--primary btn--sm" data-salvar${JSON.stringify(cfg) === inicial ? ' disabled' : ''}>${icon('check', 15)} Salvar rascunho</button></div>` +
      barraPublicacao(h);
    ligar();
  };
  const sujo = () => JSON.stringify(cfg) !== inicial;
  ctx.sujo = sujo;
  const marcar = () => {
    const b = box.querySelector('[data-salvar-barra]');
    b.classList.toggle('is-clean', !sujo());
    b.querySelector('[data-estado]').textContent = sujo() ? 'Alterações não salvas.' : 'Sem alterações neste formulário.';
    b.querySelector('[data-salvar]').disabled = !sujo();
    for (const x of box.querySelectorAll('[data-publicar],[data-descartar]')) x.disabled = sujo();
    if (sujo()) for (const x of box.querySelectorAll('[data-publicar]')) x.title = 'Salve o rascunho antes de publicar';
  };
  const ligar = () => {
    for (const inp of box.querySelectorAll('[data-secao]')) inp.onchange = () => { cfg.sections[Number(inp.dataset.secao)].active = inp.checked; inp.closest('li').classList.toggle('is-off', !inp.checked); marcar(); };
    for (const b of box.querySelectorAll('[data-mover]')) b.onclick = () => { const [i, dlt] = b.dataset.mover.split(':').map(Number); const a = cfg.sections; [a[i], a[i + dlt]] = [a[i + dlt], a[i]]; desenhar(); };
    // Arrastar seções
    let origem = null;
    for (const li of box.querySelectorAll('[data-secoes] li')) {
      li.ondragstart = () => { origem = Number(li.dataset.i); li.classList.add('is-dragging'); };
      li.ondragend = () => li.classList.remove('is-dragging');
      li.ondragover = (e) => { e.preventDefault(); li.classList.add('is-over'); };
      li.ondragleave = () => li.classList.remove('is-over');
      li.ondrop = (e) => { e.preventDefault(); const alvo = Number(li.dataset.i); if (origem == null || origem === alvo) return; const [it] = cfg.sections.splice(origem, 1); cfg.sections.splice(alvo, 0, it); desenhar(); };
    }
    for (const inp of box.querySelectorAll('[data-top]')) inp.oninput = inp.onchange = () => { cfg.topbar[inp.dataset.top] = inp.type === 'checkbox' ? inp.checked : inp.value.trim(); marcar(); };
    for (const el of box.querySelectorAll('[data-topo]')) el.oninput = el.onchange = () => { const [i, k] = el.dataset.topo.split(':'); cfg.topbar.items[Number(i)][k] = k === 'icon' ? el.value : el.value.replace(/\s+/g, ' ').trimStart(); marcar(); };
    for (const b of box.querySelectorAll('[data-topo-tirar]')) b.onclick = () => { cfg.topbar.items.splice(Number(b.dataset.topoTirar), 1); desenhar(); marcar(); };
    box.querySelector('[data-topo-novo]')?.addEventListener('click', () => { cfg.topbar.items.push({ icon: 'check', text: '', href: '' }); desenhar(); box.querySelector(`[data-topo="${cfg.topbar.items.length - 1}:text"]`)?.focus(); });
    box.querySelector('[data-topo-padrao]').onclick = () => { cfg.topbar.items = topoPadrao(); desenhar(); marcar(); };
    for (const inp of box.querySelectorAll('[data-cat]')) inp.oninput = inp.onchange = () => { const [i, k] = inp.dataset.cat.split(':'); cfg.categories[Number(i)][k] = inp.type === 'checkbox' ? inp.checked : inp.value.trim(); marcar(); };
    for (const inp of box.querySelectorAll('[data-txt]')) inp.oninput = () => { const [i, k] = inp.dataset.txt.split(':'); const v = inp.value.replace(/\s+/g, ' ').trim(); if (v) cfg.sections[Number(i)][k] = v; else delete cfg.sections[Number(i)][k]; marcar(); };
    for (const inp of box.querySelectorAll('[data-oferta]')) inp.oninput = () => { const v = inp.value.replace(/\s+/g, ' ').trim(); if (v) cfg.offer_page[inp.dataset.oferta] = v; else delete cfg.offer_page[inp.dataset.oferta]; marcar(); };
    box.querySelector('[data-oferta-limpar]')?.addEventListener('click', () => { cfg.offer_page = {}; desenhar(); marcar(); });
    for (const b of box.querySelectorAll('[data-txt-limpar]')) b.onclick = () => { const s = cfg.sections[Number(b.dataset.txtLimpar)]; delete s.kicker; delete s.title; delete s.text; delete s.checkout; desenhar(); };
    for (const b of box.querySelectorAll('[data-cmover]')) b.onclick = () => { const [i, dlt] = b.dataset.cmover.split(':').map(Number); const a = cfg.categories; [a[i], a[i + dlt]] = [a[i + dlt], a[i]]; desenhar(); };
    for (const b of box.querySelectorAll('[data-cat-limpar]')) b.onclick = () => { cfg.categories[Number(b.dataset.catLimpar)].image_key = ''; desenhar(); };
    for (const z of box.querySelectorAll('[data-cat-drop]')) {
      const i = Number(z.dataset.catDrop);
      const enviar = async (arquivo) => {
        if (!arquivo) return;
        z.classList.add('is-over'); z.innerHTML = '<b>Enviando imagem…</b>';
        try {
          // Mesma pasta e política dos banners (migração 017): não precisa de migração nova.
          cfg.categories[i].image_key = await ctx.enviarFoto('banners', arquivo);
          ctx.aviso('Capa enviada. Salve o rascunho para aplicar.');
        } catch (e) { ctx.falha(e); }
        desenhar();
      };
      z.querySelector('input').onchange = (e) => enviar(e.target.files[0]);
      z.ondragover = (e) => { e.preventDefault(); z.classList.add('is-over'); };
      z.ondragleave = () => z.classList.remove('is-over');
      z.ondrop = (e) => { e.preventDefault(); z.classList.remove('is-over'); enviar(e.dataTransfer.files[0]); };
    }
    for (const t of box.querySelectorAll('[data-tabela]')) t.oninput = () => {
      const rows = lerTabela(t.value), k = t.dataset.tabela;
      cfg.size_charts = cfg.size_charts.filter((c) => c.key !== k);
      if (rows.length) cfg.size_charts.push({ key: k, name: t.dataset.tabelaNome, rows });
      marcar();
    };
    for (const b of box.querySelectorAll('[data-marca-limpar]')) b.onclick = () => { cfg.brands = cfg.brands.filter((x) => x.key !== b.dataset.marcaLimpar); desenhar(); };
    for (const z of box.querySelectorAll('[data-marca-drop]')) {
      const enviar = async (arquivo) => {
        if (!arquivo) return;
        z.classList.add('is-over'); z.innerHTML = '<b>Enviando logo…</b>';
        try {
          const chave = await ctx.enviarFoto('banners', arquivo);
          cfg.brands = [...cfg.brands.filter((x) => x.key !== z.dataset.marcaDrop), { key: z.dataset.marcaDrop, name: z.dataset.marcaNome, image_key: chave }];
          ctx.aviso('Logo enviado. Salve o rascunho para aplicar.');
        } catch (e) { ctx.falha(e); }
        desenhar();
      };
      z.querySelector('input').onchange = (e) => enviar(e.target.files[0]);
      z.ondragover = (e) => { e.preventDefault(); z.classList.add('is-over'); };
      z.ondragleave = () => z.classList.remove('is-over');
      z.ondrop = (e) => { e.preventDefault(); z.classList.remove('is-over'); enviar(e.dataTransfer.files[0]); };
    }
    for (const b of box.querySelectorAll('[data-fmover]')) b.onclick = () => { const [i, dlt] = b.dataset.fmover.split(':').map(Number); const a = cfg.featured; [a[i], a[i + dlt]] = [a[i + dlt], a[i]]; desenhar(); };
    for (const b of box.querySelectorAll('[data-ftirar]')) b.onclick = () => { cfg.featured.splice(Number(b.dataset.ftirar), 1); desenhar(); };
    // Destaques: escolha visual na base de produtos (só publicados fazem sentido na vitrine).
    box.querySelector('[data-escolher-destaques]').onclick = async () => {
      const r = await escolherProdutos(ctx, { titulo: 'Produtos em destaque', subtitulo: 'Marque até 12 produtos publicados. A ordem de marcação é a ordem na loja (dá para ajustar depois).', selecionados: cfg.featured, max: 12, publicados: true });
      if (!r) return;
      for (const p of r) info.set(p.slug, p);
      cfg.featured = r.map((p) => p.slug); desenhar();
    };
    // Foto do card da categoria a partir de um produto (quando não há capa enviada).
    for (const b of box.querySelectorAll('[data-cat-produto]')) b.onclick = async () => {
      const i = Number(b.dataset.catProduto), slug = cfg.categories[i].slug;
      const r = await escolherProdutos(ctx, { titulo: 'Foto do card ' + (CATS.find(([s]) => s === slug)?.[1] || slug), subtitulo: 'Toque no produto cuja foto vai aparecer no card.', multiplo: false, publicados: true });
      if (!r?.length) return;
      info.set(r[0].slug, r[0]); cfg.categories[i].product_slug = r[0].slug; desenhar();
    };
    for (const el of box.querySelectorAll('[data-perk]')) el.oninput = el.onchange = () => { const [i, k] = el.dataset.perk.split(':'); cfg.perks[Number(i)][k] = k === 'text' ? el.value.replace(/\s+/g, ' ').trimStart() : el.value; marcar(); };
    for (const b of box.querySelectorAll('[data-perk-tirar]')) b.onclick = () => { cfg.perks.splice(Number(b.dataset.perkTirar), 1); desenhar(); marcar(); };
    box.querySelector('[data-perk-novo]')?.addEventListener('click', () => { cfg.perks.push({ icon: 'check', text: '' }); desenhar(); box.querySelector(`[data-perk="${cfg.perks.length - 1}:text"]`)?.focus(); });
    box.querySelector('[data-perk-padrao]').onclick = () => { cfg.perks = vantagensPadrao(); desenhar(); marcar(); };
    for (const b of box.querySelectorAll('[data-cat-produto-limpar]')) b.onclick = () => { cfg.categories[Number(b.dataset.catProdutoLimpar)].product_slug = ''; desenhar(); };
    const salvar = box.querySelector('[data-salvar]');
    salvar.onclick = () => carregando(salvar, async () => {
      cfg.topbar.items = cfg.topbar.items.map((k) => ({ icon: k.icon, text: k.text.trim(), href: (k.href || '').trim() })).filter((k) => k.text);
      if (cfg.topbar.items.some((k) => k.href && !/^\/(?!\/)/.test(k.href))) return ctx.falha(Error('Os links da barra do topo precisam começar com “/” (página da loja).'));
      if (!cfg.sections.some((s) => s.active)) return ctx.falha(Error('Deixe ao menos uma seção ativa.'));
      try {
        // Mescla com a versão mais recente dos banners (a tela Banners pode ter salvo antes).
        const atual = structuredClone(h.config);
        await h.salvar({ ...atual, topbar: cfg.topbar, sections: cfg.sections, featured: cfg.featured, categories: cfg.categories, brands: cfg.brands, size_charts: cfg.size_charts, offer_page: limparOferta(cfg.offer_page), perks: cfg.perks.map((k) => ({ ...k, text: k.text.trim() })).filter((k) => k.text) });
        ctx.sujo = null; ctx.aviso('Rascunho salvo. Abra a prévia e publique quando estiver pronto.'); ctx.recarregar();
      } catch (e) { ctx.falha(e); }
    });
    ligarBarra(box, h, ctx);
    marcar();
  };
  // Nome e foto dos produtos já escolhidos (destaques e cards) e as marcas, vindos da base de produtos.
  try {
    const itens = (await baseProdutos(ctx)).itens;
    for (const p of itens) info.set(p.slug, p);
    const porChave = new Map();
    for (const p of itens) if (p.marca && slugify(p.marca) && !porChave.has(slugify(p.marca))) porChave.set(slugify(p.marca), String(p.marca).trim());
    marcas = [...porChave.values()].sort((a, b) => a.localeCompare(b, 'pt-BR'));
  } catch { /* mostra o identificador */ }
  if (!ctx.ativo()) return;
  desenhar();
}
