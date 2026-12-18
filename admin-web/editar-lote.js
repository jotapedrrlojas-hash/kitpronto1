// Editar vários produtos de uma vez: preço (vale para todas as numerações do produto) e descrição, em uma tabela só.
// Ferramentas para os marcados: mesmo preço, ajuste em %, mesma descrição (substituir ou acrescentar) e trocar um trecho.
// Também publica ou volta para rascunho os marcados (migração 029). Lê e salva pela função sc_editar_lote. Ou salva tudo, ou nada.
import { esc, icon, num, brl, badge, cabecalho, carregando, confirmar, empty, skeleton } from './ui.js';
import { resumoAvisos } from './conferencia.mjs';
import { CATEGORIAS } from './produtos.js';

const PERFIS = ['superadmin', 'store_admin', 'gerente', 'estoque'];
const PUBLICAM = ['superadmin', 'store_admin', 'gerente'];
const noAr = (p) => Boolean(p.publicacao) && new Date(p.publicacao) <= new Date();
function situacao(p) {
  const atual = !p.publicacao ? badge('Rascunho', 'neutral') : noAr(p) ? badge('Publicado', 'success') : badge('Agendado', 'info');
  return p.pubMudou ? atual + ' → ' + (p.publicar ? badge('Será publicado', 'success') : badge('Vai para rascunho', 'warning')) : atual;
}
export const podeEditarLote = (ctx) => PERFIS.includes(ctx.role) && ctx.pode('catalogo');
const semMigracao = (e) => /sc_editar_lote|PGRST202|could not find the function/i.test(e?.message || '');
const sem029 = (e) => /Nada para salvar/i.test(e?.message || '');
const reais = (v) => { const s = String(v ?? '').replace(/\s|R\$/g, ''); if (!s) return null; const n = Number(s.replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.')); return Number.isFinite(n) && n >= 1 && n <= 1e6 ? Math.round(n * 100) : NaN; };
const emReais = (c) => (c / 100).toFixed(2).replace('.', ',');
const LOTE = 200;

let filtro = { busca: '', categoria: '', situacao: '' };

export async function editarLote(box, ctx) {
  let lista = [];
  const sel = (nome, rotulo, opcoes) => `<select class="select" name="${nome}" aria-label="${rotulo}">${opcoes.map(([v, t]) => `<option value="${v}"${filtro[nome] === v ? ' selected' : ''}>${t}</option>`).join('')}</select>`;
  box.innerHTML = cabecalho('Editar vários produtos', 'Mude preço e descrição de vários produtos na mesma tela. O preço vale para todas as numerações do produto. Nada muda na loja até você clicar em Salvar.',
    `<a class="btn btn--secondary" href="#/produtos">${icon('box', 16)} Voltar para Produtos</a>`) +
    `<section class="card"><form class="toolbar" data-filtro><label class="search">${icon('search', 18)}<input name="busca" type="search" maxlength="100" placeholder="Nome, identificador, marca ou SKU" value="${esc(filtro.busca)}" aria-label="Buscar produtos"></label>` +
    sel('categoria', 'Categoria', [['', 'Todas as categorias'], ...CATEGORIAS]) + sel('situacao', 'Situação', [['', 'Todas as situações'], ['publicado', 'Publicados'], ['rascunho', 'Rascunhos']]) +
    `<button class="btn btn--primary">${icon('filter', 16)} Filtrar</button></form></section><div data-lista class="mt-2"><div class="card"><div class="card-body">${skeleton('linhas', { linhas: 6 })}</div></div></div>`;
  const listaBox = box.querySelector('[data-lista]');
  const alterados = () => lista.filter((p) => p.precoMudou || p.descMudou || p.pubMudou);
  const podePublicar = PUBLICAM.includes(ctx.role);
  ctx.sujo = () => alterados().length > 0;

  const f = box.querySelector('[data-filtro]');
  f.onsubmit = async (e) => {
    e.preventDefault();
    if (ctx.sujo() && !(await confirmar({ titulo: 'Descartar alterações?', texto: 'Há produtos alterados que ainda não foram salvos.', ok: 'Descartar', perigo: true }))) return;
    filtro = Object.fromEntries(new FormData(f)); filtro.busca = filtro.busca.trim();
    carregar();
  };
  for (const s of f.querySelectorAll('select')) s.onchange = () => f.requestSubmit();

  async function carregar() {
    let itens;
    try { itens = await ctx.request('/rest/v1/rpc/sc_editar_lote', { acao: 'listar', dados: filtro }); }
    catch (e) {
      if (!ctx.ativo()) return;
      if (semMigracao(e)) { listaBox.innerHTML = `<div class="notice notice--warning">${icon('alert', 18)}<div>Para editar vários produtos de uma vez, rode a migração <span class="mono">028_editar_lote.sql</span> no SQL Editor do Supabase.</div></div>`; return; }
      return ctx.falha(e);
    }
    if (!ctx.ativo()) return;
    lista = itens.map((p) => ({ ...p, descricao: p.descricao || '', marcado: false, publicar: null, precoTexto: p.preco_min != null && p.preco_min === p.preco_max ? emReais(p.preco_min) : '', descTexto: p.descricao || '' }));
    for (const p of lista) avaliar(p);
    desenhar();
  }

  // Marca o que mudou e o que está inválido em uma linha.
  function avaliar(p) {
    const v = reais(p.precoTexto);
    p.precoErro = Number.isNaN(v) ? 'Preço inválido. Ex.: 149,90' : v != null && p.variantes === 0 ? 'Sem numerações: cadastre antes o preço.' : v != null && p.promocional != null && v <= p.promocional ? `Precisa ser maior que o promocional (${brl(p.promocional)}).` : '';
    p.preco = Number.isNaN(v) ? null : v;
    p.precoMudou = Boolean(p.precoErro) || (v != null && !(p.preco_min === v && p.preco_max === v));
    p.descMudou = p.descTexto !== p.descricao;
    p.pubMudou = p.publicar === true ? !noAr(p) : p.publicar === false ? Boolean(p.publicacao) : false;
  }

  function linha(p, i) {
    const varios = p.preco_min != null && p.preco_min !== p.preco_max;
    return `<tr data-i="${i}"${p.precoMudou || p.descMudou || p.pubMudou ? ' class="lote-mudou"' : ''}>
      <td><input type="checkbox" data-c="marcado"${p.marcado ? ' checked' : ''} aria-label="Marcar ${esc([p.nome, p.cor].filter(Boolean).join(' — '))}"></td>
      <td class="lote-prod"><div class="cell-main"><span class="thumb">${p.capa ? `<img src="${esc(ctx.imagem(p.capa, 240))}" alt="" loading="lazy">` : icon('image', 20)}</span><span><b>${esc(p.nome)}</b>${p.cor ? `<small class="lote-cor">${esc(p.cor)}</small>` : ''}<small>${esc([p.categoria, p.marca].filter(Boolean).join(' · '))}</small><small data-pub>${situacao(p)}</small></span></div></td>
      <td class="lote-preco"><input data-c="precoTexto" inputmode="decimal" value="${esc(p.precoTexto)}" placeholder="${varios ? 'Vários' : '149,90'}" aria-label="Preço de ${esc(p.nome)}"${p.precoErro ? ' aria-invalid="true"' : ''}>
        <small data-info>${p.precoErro ? esc(p.precoErro) : varios ? `Hoje: ${esc(brl(p.preco_min))} a ${esc(brl(p.preco_max))}` : p.promocional ? `Promoção: ${esc(brl(p.promocional))}` : ''}</small></td>
      <td class="lote-desc"><textarea data-c="descTexto" maxlength="4000" rows="3" aria-label="Descrição de ${esc(p.nome)}">${esc(p.descTexto)}</textarea></td>
    </tr>`;
  }

  function desenhar() {
    if (!lista.length) { listaBox.innerHTML = `<div class="card">${empty({ icone: 'box', titulo: Object.values(filtro).some(Boolean) ? 'Nenhum produto com esses filtros' : 'Nenhum produto cadastrado' })}</div>`; return; }
    listaBox.innerHTML = `<div class="card">
      <div class="toolbar lote-barra"><b>${num(lista.length)} produto(s)</b>${lista.length >= 500 ? '<span class="muted small">Mostrando os 500 primeiros: use os filtros para ver os outros.</span>' : ''}<span class="muted" data-marcados></span></div>
      <div class="lote-ferramentas" data-ferramentas>
        <span class="lote-titulo">Para os marcados:</span>
        <span class="lote-grupo"><input inputmode="decimal" data-l="preco" placeholder="Preço: 149,90" aria-label="Novo preço para os marcados"><button type="button" class="btn btn--secondary btn--sm" data-acao="preco">Aplicar preço</button></span>
        <span class="lote-grupo"><input inputmode="decimal" data-l="pct" placeholder="% ex.: 10 ou -5" aria-label="Ajuste percentual de preço"><button type="button" class="btn btn--secondary btn--sm" data-acao="pct">Ajustar %</button></span>
        <span class="lote-grupo lote-grupo--largo"><textarea data-l="desc" rows="2" maxlength="4000" placeholder="Texto da descrição" aria-label="Descrição para os marcados"></textarea><button type="button" class="btn btn--secondary btn--sm" data-acao="desc">Substituir</button><button type="button" class="btn btn--secondary btn--sm" data-acao="add">Acrescentar no fim</button></span>
        <span class="lote-grupo"><input data-l="de" maxlength="200" placeholder="Trocar o texto…" aria-label="Texto a trocar nas descrições"><input data-l="por" maxlength="200" placeholder="…por" aria-label="Novo texto"><button type="button" class="btn btn--secondary btn--sm" data-acao="trocar">Trocar</button></span>
        ${podePublicar ? `<span class="lote-grupo"><button type="button" class="btn btn--secondary btn--sm" data-acao="publicar">${icon('check', 14)} Publicar</button><button type="button" class="btn btn--secondary btn--sm" data-acao="rascunho">Voltar para rascunho</button></span>` : ''}
      </div>
      <div class="table-wrap"><table class="table lote-tabela"><thead><tr><th><input type="checkbox" data-todos aria-label="Marcar todos"></th><th>Produto</th><th>Preço (R$)</th><th>Descrição</th></tr></thead>
      <tbody>${lista.map(linha).join('')}</tbody></table></div>
      <div class="lote-rodape"><span data-resumo aria-live="polite"></span><span class="imp-grow"></span>
        <button type="button" class="btn btn--secondary" data-descartar>Descartar</button>
        <button type="button" class="btn btn--primary" data-salvar>${icon('check', 16)} Salvar alterações</button></div>
    </div>`;

    const tbody = listaBox.querySelector('tbody');
    tbody.addEventListener('input', (e) => {
      const tr = e.target.closest('tr[data-i]'), c = e.target.dataset.c;
      if (!tr || !c || c === 'marcado') return;
      const p = lista[Number(tr.dataset.i)];
      p[c] = e.target.value; avaliar(p); atualizarLinha(tr, p); resumo();
    });
    tbody.addEventListener('change', (e) => {
      if (e.target.dataset.c !== 'marcado') return;
      lista[Number(e.target.closest('tr').dataset.i)].marcado = e.target.checked; resumo();
    });
    listaBox.querySelector('[data-todos]').onchange = (e) => { for (const p of lista) p.marcado = e.target.checked; for (const c of tbody.querySelectorAll('[data-c=marcado]')) c.checked = e.target.checked; resumo(); };
    listaBox.querySelector('[data-ferramentas]').addEventListener('click', (e) => { const b = e.target.closest('[data-acao]'); if (b) ferramenta(b.dataset.acao); });
    listaBox.querySelector('[data-descartar]').onclick = async () => {
      if (!(await confirmar({ titulo: 'Descartar alterações?', texto: 'Os preços e descrições voltam ao que está salvo.', ok: 'Descartar', perigo: true }))) return;
      for (const p of lista) { p.precoTexto = p.preco_min != null && p.preco_min === p.preco_max ? emReais(p.preco_min) : ''; p.descTexto = p.descricao; p.publicar = null; avaliar(p); }
      desenhar();
    };
    const salvarBtn = listaBox.querySelector('[data-salvar]');
    salvarBtn.onclick = () => carregando(salvarBtn, salvar);
    resumo();
  }

  function atualizarLinha(tr, p) {
    tr.classList.toggle('lote-mudou', p.precoMudou || p.descMudou || p.pubMudou);
    tr.querySelector('[data-pub]').innerHTML = situacao(p);
    const input = tr.querySelector('[data-c=precoTexto]'), info = tr.querySelector('[data-info]');
    if (p.precoErro) { input.setAttribute('aria-invalid', 'true'); info.textContent = p.precoErro; }
    else { input.removeAttribute('aria-invalid'); info.textContent = p.preco_min != null && p.preco_min !== p.preco_max ? `Hoje: ${brl(p.preco_min)} a ${brl(p.preco_max)}` : p.promocional ? `Promoção: ${brl(p.promocional)}` : ''; }
  }

  function resumo() {
    const m = lista.filter((p) => p.marcado).length, a = alterados(), erros = a.filter((p) => p.precoErro).length;
    listaBox.querySelector('[data-marcados]').textContent = m ? `${num(m)} marcado(s)` : 'Marque os produtos para usar as ferramentas abaixo';
    listaBox.querySelector('[data-resumo]').innerHTML = !a.length ? '<span class="muted">Nenhuma alteração.</span>' : `<b>${num(a.length)} produto(s) alterado(s)</b>${erros ? ` · <span class="lote-erro">${num(erros)} com preço inválido</span>` : ''}`;
    listaBox.querySelector('[data-salvar]').disabled = !a.length || erros > 0;
    listaBox.querySelector('[data-descartar]').disabled = !a.length;
    const todos = listaBox.querySelector('[data-todos]');
    todos.checked = m === lista.length; todos.indeterminate = m > 0 && m < lista.length;
  }

  function ferramenta(acao) {
    const marcados = lista.filter((p) => p.marcado);
    if (!marcados.length) return ctx.falha(Error('Marque pelo menos um produto na tabela.'));
    const l = (k) => listaBox.querySelector(`[data-l="${k}"]`).value;
    if (acao === 'preco') {
      const v = reais(l('preco'));
      if (!v) return ctx.falha(Error('Preço inválido. Ex.: 149,90'));
      for (const p of marcados) p.precoTexto = emReais(v);
    } else if (acao === 'pct') {
      const pct = Number(l('pct').replace(',', '.').replace('%', '').trim());
      if (!Number.isFinite(pct) || pct === 0 || pct <= -90 || pct > 500) return ctx.falha(Error('Informe um percentual, ex.: 10 para subir 10% ou -5 para baixar 5%.'));
      const semPreco = marcados.filter((p) => !(reais(p.precoTexto) > 0) && p.preco_min == null);
      if (semPreco.length === marcados.length) return ctx.falha(Error('Os marcados ainda não têm preço.'));
      // Sobre o preço da tela (ou, quando há preços diferentes por numeração, sobre o maior). Arredonda para ,90.
      for (const p of marcados) {
        const base = reais(p.precoTexto) > 0 ? reais(p.precoTexto) : p.preco_max;
        if (!base) continue;
        p.precoTexto = emReais(Math.max(100, Math.round(base * (1 + pct / 100) / 100) * 100 - 10));
      }
    } else if (acao === 'desc' || acao === 'add') {
      const t = l('desc');
      if (!t.trim()) return ctx.falha(Error('Escreva o texto da descrição.'));
      for (const p of marcados) p.descTexto = (acao === 'desc' ? t : (p.descTexto.trimEnd() ? p.descTexto.trimEnd() + '\n\n' : '') + t).slice(0, 4000);
    } else if (acao === 'publicar' || acao === 'rascunho') {
      let pulados = 0;
      for (const p of marcados) {
        if (acao === 'publicar' && !p.variantes) { pulados++; continue; }
        p.publicar = acao === 'publicar';
      }
      if (pulados) ctx.falha(Error(`${num(pulados)} produto(s) sem numerações ficaram de fora: cadastre as numerações antes de publicar.`));
    } else if (acao === 'trocar') {
      const de = l('de');
      if (!de) return ctx.falha(Error('Informe o texto a trocar.'));
      let n = 0;
      for (const p of marcados) if (p.descTexto.includes(de)) { p.descTexto = p.descTexto.split(de).join(l('por')).slice(0, 4000); n++; }
      ctx.aviso(n ? `Texto trocado em ${num(n)} descrição(ões).` : 'O texto não foi encontrado nas descrições marcadas.');
    }
    for (const p of marcados) avaliar(p);
    const tbody = listaBox.querySelector('tbody');
    for (const p of marcados) {
      const i = lista.indexOf(p), tr = tbody.querySelector(`tr[data-i="${i}"]`);
      tr.querySelector('[data-c=precoTexto]').value = p.precoTexto;
      tr.querySelector('[data-c=descTexto]').value = p.descTexto;
      atualizarLinha(tr, p);
    }
    resumo();
  }

  async function salvar() {
    const a = alterados();
    if (!a.length || a.some((p) => p.precoErro)) return;
    const pub = a.filter((p) => p.pubMudou && p.publicar), desp = a.filter((p) => p.pubMudou && !p.publicar), semFoto = pub.filter((p) => !p.capa).length;
    // Avisos antes de publicar (migração 054): sem capa, categoria ou solado a conferir, estoque padrão não conferido.
    let avisos = '';
    if (pub.length) { try { avisos = resumoAvisos(await ctx.request('/rest/v1/rpc/sc_importar_conferencia', { acao: 'checar', dados: { slugs: pub.map((p) => p.slug) } })); } catch { /* sem a 054: só o aviso de foto */ } }
    const texto = [pub.length ? `${num(pub.length)} vão aparecer na loja${avisos ? ` (confira: ${avisos})` : semFoto ? ` (${num(semFoto)} sem foto)` : ''}.` : '', desp.length ? `${num(desp.length)} saem da loja (voltam para rascunho).` : '', 'Preço e descrição mudam na hora nos produtos publicados.'].filter(Boolean).join(' ');
    if (!(await confirmar({ titulo: `Salvar ${num(a.length)} produto(s)?`, texto, ok: 'Salvar' }))) return;
    const itens = a.map((p) => ({
      slug: p.slug,
      ...(p.precoMudou ? { preco_centavos: String(p.preco), preco_min_anterior: p.preco_min, preco_max_anterior: p.preco_max } : {}),
      ...(p.descMudou ? { descricao: p.descTexto, descricao_anterior: p.descricao } : {}),
      ...(p.pubMudou ? { publicar: p.publicar, publicado_anterior: Boolean(p.publicacao) } : {}),
    }));
    let salvos = 0;
    try {
      for (let i = 0; i < itens.length; i += LOTE) salvos += Number(await ctx.request('/rest/v1/rpc/sc_editar_lote', { acao: 'salvar', dados: { itens: itens.slice(i, i + LOTE) } }));
    } catch (e) {
      ctx.falha(semMigracao(e) ? Error('Rode a migração 028_editar_lote.sql no SQL Editor do Supabase e tente de novo.')
        : sem029(e) && itens.some((x) => 'publicar' in x) ? Error('Para publicar em lote, rode a migração 029_publicar_lote.sql no SQL Editor do Supabase.') : e);
      if (!salvos) return;
    }
    ctx.aviso(`${num(salvos)} produto(s) salvo(s).`);
    await carregar();
    // Com só a migração 028, o banco ignora a publicação: confere se ela aconteceu de fato.
    const alvo = new Map(itens.filter((x) => 'publicar' in x).map((x) => [x.slug, x.publicar]));
    if (salvos && lista.some((p) => alvo.has(p.slug) && Boolean(p.publicacao) !== alvo.get(p.slug))) ctx.falha(Error('Preço e descrição foram salvos, mas a publicação não mudou: rode a migração 029_publicar_lote.sql no SQL Editor do Supabase.'));
  }

  await carregar();
}
