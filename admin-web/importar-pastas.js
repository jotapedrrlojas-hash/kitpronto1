// Importar produtos por pastas: o lojista arrasta ZIPs (ou escolhe uma pasta), confere a lista e cria tudo como rascunho.
// Cada pasta vira um produto (modelo + cor) com os tamanhos do tipo (chuteira 32 a 46, luva 5 a 12, camisa P a XGG, resto único) e as fotos na ordem 01, 02, 03… (01 = capa).
// As fotos vão para o Storage (fotos/<produto>/) e o produto é criado pela função sc_importar_produtos (migração 026).
import { esc, icon, num, brl, cabecalho, carregando, confirmar, badge, empty, painelLateral } from './ui.js';
import { lerZip } from './zip.js';
import { planejar, definirSlugs, descricaoFoto, opcoesCategoria, IMAGEM } from './pastas-plano.js';
import { situacaoParecido, vagasFotos } from './conferencia.mjs';

const PERFIS = ['superadmin', 'store_admin', 'gerente', 'estoque'];
export const podeImportarPastas = (ctx) => PERFIS.includes(ctx.role) && ctx.pode('catalogo');
const reais = (v) => { const n = Number(String(v).replace(/\s|R\$/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.')); return Number.isFinite(n) && n >= 1 ? Math.round(n * 100) : null; };
const emReais = (c) => (c / 100).toFixed(2).replace('.', ',');
const TIPOS = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
const LIMITE = 5 * 1024 * 1024;
const semMigracao = (e) => /sc_importar_produtos|PGRST202|could not find the function/i.test(e?.message || '');
const sem054 = (e) => /sc_importar_conferencia|PGRST202|could not find the function/i.test(e?.message || '') || e?.status === 404;

let lista = [], urls = [];

export async function importarPastas(box, ctx) {
  let importando = false;
  box.innerHTML = cabecalho('Importar produtos por pastas', 'Arraste os ZIPs das galerias: cada pasta vira um produto (modelo + cor) com as fotos na ordem. A categoria é sugerida pelo nome (bola, luva, camisa, chuteira…) e dá para trocar. Tudo entra como rascunho para você revisar e publicar.') +
    `<section class="card"><div class="card-body">
      <div class="dropzone" data-drop><input type="file" multiple accept=".zip,application/zip" aria-label="Arquivos ZIP" data-zips>${icon('upload', 24)}<b>Escolha ou arraste um ou mais ZIPs</b><span>Dentro de cada ZIP: uma pasta por modelo + cor, fotos 01, 02, 03… e o <span class="mono">indice-galerias.csv</span> na raiz (opcional).</span></div>
      <div class="row mt-2"><label class="btn btn--secondary btn--sm imp-pasta">${icon('file', 16)} Escolher uma pasta do computador<input type="file" webkitdirectory multiple class="visually-hidden" data-pasta></label><span class="muted small">Mesma organização, sem compactar.</span></div>
    </div></section><div data-avisos class="mt-2" aria-live="polite"></div><section data-lista class="mt-2"></section>`;
  const listaBox = box.querySelector('[data-lista]'), avisosBox = box.querySelector('[data-avisos]'), drop = box.querySelector('[data-drop]');
  ctx.sujo = () => importando || lista.some((p) => p.estado === 'novo' && p.incluir);

  const carregar = async (fontes) => {
    for (const u of urls) URL.revokeObjectURL(u);
    urls = []; lista = [];
    const avisos = [];
    listaBox.innerHTML = '<div class="card"><div class="card-body muted">Abrindo os arquivos…</div></div>';
    for (const f of fontes) {
      try {
        const itens = await f.itens();
        const csv = itens.find((i) => /(^|\/)indice[-_ ]?galerias?\.csv$/i.test(i.caminho)) ?? itens.filter((i) => /\.csv$/i.test(i.caminho)).sort((a, b) => a.caminho.split('/').length - b.caminho.split('/').length)[0];
        const r = planejar(f.nome, itens, csv ? await (await csv.abrir()).text() : null, csv?.caminho ?? '');
        avisos.push(...r.avisos);
        if (!r.produtos.length) avisos.push(`${f.nome}: nenhuma pasta com fotos (JPG, PNG ou WebP).`);
        lista.push(...r.produtos);
      } catch (e) { avisos.push(`${f.nome}: ${e.message}`); }
    }
    const precoPadrao = 14900;  // faixa padrão do catálogo atual (R$ 149,00); ajuste na tabela antes de criar
    for (const p of lista) Object.assign(p, { incluir: true, preco: precoPadrao, estado: 'novo', erro: '', modo: 'novo', parecido: null });
    definirSlugs(lista);
    for (const p of lista) if (p.repetido) { p.incluir = false; p.avisos.push('Mesmo modelo e cor de outra pasta deste lote.'); }
    avisosBox.innerHTML = avisos.length ? `<div class="notice notice--warning">${icon('alert', 18)}<div><b>Confira antes de importar</b><ul class="imp-avisos">${avisos.slice(0, 30).map((a) => `<li>${esc(a)}</li>`).join('')}</ul></div></div>` : '';
    if (lista.length) {
      try { marcarExistentes(await ctx.request('/rest/v1/rpc/sc_importar_produtos', { acao: 'verificar', dados: { slugs: lista.map((p) => p.slug) } })); }
      catch (e) { if (semMigracao(e)) avisosBox.insertAdjacentHTML('afterbegin', `<div class="notice notice--warning imp-mb">${icon('alert', 18)}<div>Para criar os produtos, rode a migração <span class="mono">026_importar_produtos.sql</span> no SQL Editor do Supabase.</div></div>`); }
      await procurarParecidos();
    }
    desenhar();
    capas();
  };

  const marcarExistentes = (existentes) => { const s = new Set(existentes); for (const p of lista) if (p.estado === 'novo' && p.modo !== 'fotos' && s.has(p.slug)) { p.estado = 'existe'; p.incluir = false; } };

  // Produto já cadastrado com o mesmo nome (migração 054): mesmo nome e cor sai desmarcado para comparar lado a lado;
  // mesmo nome e outra cor segue marcado (vira mais uma cor do modelo). Sem a 054, fica só o "Já existe" pelo endereço.
  async function procurarParecidos() {
    let r;
    try { r = await ctx.request('/rest/v1/rpc/sc_importar_conferencia', { acao: 'parecidos', dados: { itens: lista.map((p, i) => ({ chave: String(i), slug: p.slug, nome: p.nome, cor: p.cor, categoria: p.categoria })) } }); }
    catch (e) { if (sem054(e)) avisosBox.insertAdjacentHTML('beforeend', `<div class="notice imp-mb">${icon('info', 18)}<div>Para comparar com os produtos já cadastrados e adicionar fotos a eles, rode a migração <span class="mono">054_importacao_conferencia.sql</span> no SQL Editor do Supabase.</div></div>`); return; }
    lista.forEach((p, i) => {
      p.parecido = situacaoParecido(r?.[String(i)] ?? []);
      if (p.parecido?.tipo === 'duplicado') { p.incluir = false; if (p.estado === 'existe') p.estado = 'novo'; }
    });
  }

  // Lado a lado: a pasta nova e o produto cadastrado. O lojista escolhe criar, juntar as fotos ou não importar.
  async function comparar(p) {
    const alvo = p.parecido.alvo, vagas = vagasFotos(alvo), mesmoEndereco = alvo.slug === p.slug;
    const d = painelLateral({ titulo: 'Comparar com o produto cadastrado', subtitulo: p.parecido.tipo === 'duplicado' ? 'Mesmo nome e mesma cor: provavelmente é o mesmo produto.' : 'Mesmo nome, outra cor: vira mais uma cor do mesmo modelo.', largura: 'lg' });
    const locais = [];
    for (const item of p.fotos.slice(0, 8)) { try { const u = URL.createObjectURL(await item.abrir()); urls.push(u); locais.push(u); } catch { /* sem prévia */ } }
    const grade = (srcs) => srcs.length ? `<ul class="cmp-fotos">${srcs.map((u, i) => `<li><img src="${esc(u)}" alt="" loading="lazy">${i === 0 ? badge('Capa', 'navy') : ''}</li>`).join('')}</ul>` : '<p class="muted">Sem fotos.</p>';
    const linha = (rot, a, b) => `<tr><th scope="row">${esc(rot)}</th><td>${a}</td><td${String(a) !== String(b) ? ' class="cmp-dif"' : ''}>${b}</td></tr>`;
    d.corpo.innerHTML = `<div class="cmp-grade">
        <section><h3>Pasta nova</h3><p class="muted small mono">${esc(p.fonte + ' › ' + p.pasta)}</p>${grade(locais)}<p class="small muted">${num(p.fotos.length)} foto(s)</p></section>
        <section><h3>Já cadastrado ${alvo.publicado ? badge('Publicado', 'success') : badge('Rascunho', 'neutral')}</h3><p class="muted small mono">${esc(alvo.slug)}</p>${grade(alvo.fotos.map((k) => ctx.imagem(k, 240)))}<p class="small muted">${num(alvo.total_fotos)} foto(s)</p></section>
      </div>
      <div class="table-wrap"><table class="table cmp-tabela"><thead><tr><th></th><th>Pasta nova</th><th>Já cadastrado</th></tr></thead><tbody>
        ${linha('Nome', esc(p.nome), esc(alvo.nome))}
        ${linha('Marca', esc(p.marca || '—'), esc(alvo.marca || '—'))}
        ${linha('Categoria', esc(p.categoria), esc(alvo.categoria))}
        ${linha('Cor', esc(p.cor || '—'), esc(alvo.cores.join(', ') || '—'))}
        ${linha('Preço', esc(brl(p.preco)), alvo.preco_min != null ? esc(brl(alvo.preco_min)) : '—')}
        ${linha('Numerações', 'Padrão do tipo (não conferido)', `${num(alvo.numeracoes)} ativa(s)${alvo.estoque_conferido === false ? ' · não conferido' : ''}`)}
      </tbody></table></div>
      <div class="stack mt-2">
        <button type="button" class="btn btn--primary" data-op="fotos"${vagas ? '' : ' disabled'}>${icon('image', 16)} Adicionar ${num(Math.min(vagas, p.fotos.length))} foto(s) ao produto cadastrado</button>
        ${vagas ? (vagas < p.fotos.length ? `<p class="muted small">O produto cadastrado tem ${num(alvo.total_fotos)} foto(s); cabem mais ${num(vagas)} (limite de 16). As primeiras da pasta entram depois das atuais.</p>` : '<p class="muted small">As fotos entram depois das atuais, sem mudar a capa. Nome, preço e numerações do produto cadastrado não mudam.</p>') : '<p class="muted small">O produto cadastrado já tem 16 fotos.</p>'}
        <button type="button" class="btn btn--secondary" data-op="novo"${mesmoEndereco ? ' disabled' : ''}>${icon('plus', 16)} Criar como produto novo</button>
        ${mesmoEndereco ? '<p class="muted small">Para criar separado, mude o nome ou a cor na lista: hoje o endereço é igual ao do cadastrado.</p>' : ''}
        <button type="button" class="btn btn--ghost" data-op="ignorar">Não importar esta pasta</button>
      </div>`;
    d.corpo.addEventListener('click', (e) => {
      const op = e.target.closest('[data-op]')?.dataset.op;
      if (!op) return;
      if (op === 'fotos') Object.assign(p, { modo: 'fotos', incluir: true });
      else if (op === 'novo') Object.assign(p, { modo: 'novo', incluir: true });
      else Object.assign(p, { modo: 'novo', incluir: false });
      d.fechar();
      desenhar();
    });
  }

  async function capas() {
    for (const p of lista) {
      if (!listaBox.isConnected) return;
      try {
        const url = URL.createObjectURL(await p.fotos[0].abrir());
        urls.push(url);
        const img = listaBox.querySelector(`[data-capa="${lista.indexOf(p)}"]`);
        if (img) { img.src = url; img.hidden = false; }
        p.capa = url;
      } catch { /* capa indisponível: a linha continua com o ícone */ }
    }
  }

  function situacao(p) {
    const i = lista.indexOf(p), alvo = p.parecido?.alvo;
    const btnComparar = p.parecido && p.estado === 'novo' && !importando ? ` <button type="button" class="btn btn--ghost btn--sm" data-comparar="${i}">Comparar</button>` : '';
    if (p.estado === 'feito') return p.modo === 'fotos' ? badge('Fotos adicionadas', 'success') + `<small class="imp-erro">em ${esc(alvo.nome)}</small>` : badge('Criado', 'success');
    if (p.estado === 'novo' && p.modo === 'fotos') return badge('Adicionar fotos', 'info') + `<small class="imp-erro">em ${esc(alvo.nome)}</small>` + btnComparar;
    if (p.estado === 'novo' && p.parecido?.tipo === 'duplicado') return badge('Possível duplicado', 'warning') + `<small class="imp-erro">Já existe "${esc(alvo.nome)}" na cor ${esc(alvo.cores.join(', '))}.</small>` + btnComparar;
    if (p.estado === 'existe') return badge('Já existe', 'neutral');
    if (p.estado === 'erro') return badge('Erro', 'danger') + `<small class="imp-erro">${esc(p.erro)}</small>`;
    if (p.estado === 'enviando') return badge(p.progresso || 'Enviando…', 'info');
    const outraCor = p.parecido?.tipo === 'outra_cor' ? `<small class="imp-erro">Mais uma cor de "${esc(alvo.nome)}".</small>` + btnComparar : '';
    return (p.avisos.length ? badge('Revisar', 'warning') + `<small class="imp-erro">${esc(p.avisos.join(' '))}</small>` : badge('Novo', 'info')) + outraCor;
  }

  function desenhar() {
    if (!lista.length) { listaBox.innerHTML = ''; return; }
    const sel = lista.filter((p) => p.incluir && p.estado === 'novo');
    const fotos = sel.reduce((s, p) => s + p.fotos.length, 0);
    const nNovos = sel.filter((p) => p.modo !== 'fotos').length, nFotos = sel.length - nNovos;
    const rotulo = [nNovos ? `Criar ${num(nNovos)} rascunho(s)` : '', nFotos ? `${nNovos ? 'e adicionar' : 'Adicionar'} fotos em ${num(nFotos)}` : ''].filter(Boolean).join(' ') || 'Criar 0 rascunho(s)';
    const travado = (p) => importando || p.estado === 'feito' || p.estado === 'existe' ? ' disabled' : '';
    listaBox.innerHTML = `<div class="card"><div class="toolbar imp-barra">
        <b>${num(lista.length)} produto(s) encontrados</b><span class="muted">${num(sel.length)} marcado(s) · ${num(fotos)} foto(s)</span>
        <span class="imp-progresso muted" data-progresso aria-live="polite"></span><span class="imp-grow"></span>
        <label class="imp-lote">Preço dos marcados <input inputmode="decimal" data-lote-preco placeholder="149,90" aria-label="Preço para os marcados"${importando ? ' disabled' : ''}></label>
        <label class="imp-lote">Categoria dos marcados <select class="select" data-lote-cat aria-label="Categoria para os marcados"${importando ? ' disabled' : ''}><option value="">—</option>${opcoesCategoria('', esc)}</select></label>
        <button type="button" class="btn btn--primary" data-criar${!sel.length || importando ? ' disabled' : ''}>${icon('check', 16)} ${rotulo}</button>
      </div><div class="table-wrap"><table class="table imp-tabela"><thead><tr>
        <th><input type="checkbox" data-todos aria-label="Marcar todos"${sel.length && sel.length === lista.filter((p) => p.estado === 'novo').length ? ' checked' : ''}${importando ? ' disabled' : ''}></th>
        <th>Fotos</th><th>Modelo</th><th>Marca</th><th>Categoria</th><th>Cor</th><th>Preço (R$)</th><th>Situação</th></tr></thead><tbody>` +
      lista.map((p, i) => `<tr data-i="${i}"${p.incluir || p.estado === 'feito' ? '' : ' class="muted"'}>
        <td><input type="checkbox" data-c="incluir"${p.incluir ? ' checked' : ''}${travado(p)} aria-label="Incluir ${esc(p.nome)}"></td>
        <td><div class="cell-main"><span class="thumb"><img data-capa="${i}" alt="" ${p.capa ? `src="${esc(p.capa)}"` : 'hidden'}></span><small>${num(p.fotos.length)} foto(s)</small></div></td>
        <td class="imp-nome"><input data-c="nome" maxlength="150" value="${esc(p.nome)}" aria-label="Nome do modelo"${travado(p)}><small class="mono" title="${esc(p.fonte + ' › ' + p.pasta)}">${esc(p.slug)}</small></td>
        <td><input data-c="marca" maxlength="80" value="${esc(p.marca)}" aria-label="Marca"${travado(p)}></td>
        <td><select class="select" data-c="categoria" aria-label="Categoria"${travado(p)}>${opcoesCategoria(p.categoria, esc)}</select></td>
        <td><input data-c="cor" maxlength="55" value="${esc(p.cor)}" aria-label="Cor"${travado(p)}></td>
        <td><input data-c="preco" inputmode="decimal" class="imp-preco" value="${esc(emReais(p.preco))}" aria-label="Preço"${travado(p)}></td>
        <td>${situacao(p)}${p.estado === 'feito' ? ` <a class="small" href="${esc(ctx.loja + '/produto/' + p.slug)}" target="_blank" rel="noopener" title="Rascunho: só aparece depois de publicado">${icon('external', 14)}</a>` : ''}</td></tr>`).join('') +
      '</tbody></table></div><p class="muted small imp-rodape">Os produtos entram como <b>rascunho</b>, com os tamanhos do tipo (chuteira 32 ao 46, luva 5 ao 12, camisa P ao XGG; bolas, bolsas, garrafas e acessórios em tamanho único) e estoque ilimitado marcados como <b>não conferidos</b>: antes de publicar, o painel lembra de conferir quais tamanhos você tem de verdade. As cores com o mesmo nome de modelo ficam agrupadas na loja. Publique em Produtos depois de revisar.</p></div>';

    const tabela = listaBox.querySelector('tbody');
    tabela.addEventListener('click', (e) => { const b = e.target.closest('[data-comparar]'); if (b) comparar(lista[Number(b.dataset.comparar)]); });
    tabela.addEventListener('change', (e) => {
      const tr = e.target.closest('tr[data-i]'), c = e.target.dataset.c;
      if (!tr || !c) return;
      const p = lista[Number(tr.dataset.i)];
      if (c === 'incluir') p.incluir = e.target.checked;
      else if (c === 'preco') { const v = reais(e.target.value); if (v) p.preco = v; else ctx.falha(Error('Preço inválido. Ex.: 149,90')); }
      else { p[c] = e.target.value.trim(); if (c === 'cor' && p.cor) p.avisos = p.avisos.filter((a) => a !== 'Informe a cor.'); }
      if (['nome', 'cor', 'categoria'].includes(c)) definirSlugs(lista.filter((x) => x.estado !== 'feito' && x.estado !== 'existe'));
      desenhar();
    });
    listaBox.querySelector('[data-todos]').onchange = (e) => { for (const p of lista) if (p.estado === 'novo') p.incluir = e.target.checked; desenhar(); };
    const lotePreco = listaBox.querySelector('[data-lote-preco]');
    lotePreco.onchange = () => { const v = reais(lotePreco.value); if (!v) return ctx.falha(Error('Preço inválido. Ex.: 149,90')); for (const p of lista) if (p.incluir && p.estado === 'novo') p.preco = v; desenhar(); };
    const loteCat = listaBox.querySelector('[data-lote-cat]');
    loteCat.onchange = () => { if (!loteCat.value) return; for (const p of lista) if (p.incluir && p.estado === 'novo') p.categoria = loteCat.value; definirSlugs(lista.filter((x) => x.estado === 'novo' || x.estado === 'erro')); desenhar(); };
    const criar = listaBox.querySelector('[data-criar]');
    criar.onclick = () => carregando(criar, importar);
  }

  async function importar() {
    const fila = lista.filter((p) => p.incluir && p.estado === 'novo');
    const falta = fila.find((p) => p.modo !== 'fotos' && (!p.nome || !p.cor || !p.preco));
    if (falta) return ctx.falha(Error(`Preencha modelo, cor e preço de "${falta.nome || falta.pasta}".`));
    try { marcarExistentes(await ctx.request('/rest/v1/rpc/sc_importar_produtos', { acao: 'verificar', dados: { slugs: fila.map((p) => p.slug) } })); }
    catch (e) { return ctx.falha(semMigracao(e) ? Error('Rode a migração 026_importar_produtos.sql no SQL Editor do Supabase e tente de novo.') : e); }
    const prontos = fila.filter((p) => p.estado === 'novo');
    if (prontos.length < fila.length) { desenhar(); ctx.aviso(`${fila.length - prontos.length} produto(s) já existiam e foram desmarcados.`, 'info'); }
    if (!prontos.length) return;
    const fotos = prontos.reduce((s, p) => s + (p.modo === 'fotos' ? Math.min(p.fotos.length, vagasFotos(p.parecido.alvo)) : p.fotos.length), 0);
    const nFotos = prontos.filter((p) => p.modo === 'fotos').length, nNovos = prontos.length - nFotos;
    const titulo = [nNovos ? `Criar ${nNovos} rascunho(s)` : '', nFotos ? `adicionar fotos em ${nFotos} produto(s) cadastrado(s)` : ''].filter(Boolean).join(' e ');
    if (!(await confirmar({ titulo: titulo.charAt(0).toUpperCase() + titulo.slice(1) + '?', texto: `${fotos} foto(s) serão enviadas.${nNovos ? ' Os produtos novos não aparecem na loja até você publicar.' : ''}${nFotos ? ' Nos produtos cadastrados, as fotos entram depois das atuais (a capa não muda).' : ''} Não feche esta tela durante o envio.`, ok: 'Confirmar' }))) return;
    importando = true;
    desenhar();
    let feitos = 0, erros = 0;
    for (const [n, p] of prontos.entries()) {
      p.estado = 'enviando';
      try {
        if (p.modo === 'fotos') { await juntarFotos(p, n, prontos.length); p.estado = 'feito'; feitos++; atualizarLinha(p); continue; }
        const chaves = [];
        for (const [i, item] of p.fotos.entries()) {
          p.progresso = `Foto ${i + 1} de ${p.fotos.length}`;
          atualizarLinha(p, `Produto ${n + 1} de ${prontos.length}`);
          chaves.push(await ctx.enviarFoto('fotos', await arquivoDe(item, i), p.slug));
        }
        await ctx.request('/rest/v1/rpc/sc_importar_produtos', { acao: 'criar', dados: {
          slug: p.slug, nome: p.nome, marca: p.marca, categoria: p.categoria, cor: p.cor, preco_centavos: String(p.preco),
          fotos: chaves.map((chave, i) => ({ chave, descricao: descricaoFoto(p, i) })),
        } });
        p.estado = 'feito'; feitos++;
      } catch (e) {
        p.estado = 'erro'; erros++;
        p.erro = semMigracao(e) ? 'Rode a migração 026 no Supabase.' : /duplicate|já existe/i.test(e.message) ? 'Já existe um produto com este identificador.' : e.message;
        if (semMigracao(e) || /permiss/i.test(e.message)) { atualizarLinha(p); break; }
      }
      atualizarLinha(p);
    }
    importando = false;
    desenhar();
    if (feitos) ctx.aviso(`${feitos} item(ns) importado(s)${erros ? `, ${erros} com erro` : ''}. Revise e publique em Produtos.`);
    else if (erros) ctx.falha(Error('Nenhum produto criado. Veja o motivo na coluna Situação.'));
  }

  // Fotos da pasta no fim da galeria do produto cadastrado (sc_fotos_produto, migração 024), até o limite de 16.
  async function juntarFotos(p, n, total) {
    const alvo = p.parecido.alvo, itens = p.fotos.slice(0, vagasFotos(alvo));
    if (!itens.length) throw Error('O produto cadastrado já tem 16 fotos.');
    const chaves = [];
    for (const [i, item] of itens.entries()) {
      p.progresso = `Foto ${i + 1} de ${itens.length}`;
      atualizarLinha(p, `Produto ${n + 1} de ${total}`);
      chaves.push(await ctx.enviarFoto('fotos', await arquivoDe(item, i), alvo.slug));
    }
    await ctx.request('/rest/v1/rpc/sc_fotos_produto', { acao: 'adicionar', dados: { slug: alvo.slug, chaves } });
  }

  function atualizarLinha(p, geral = '') {
    const tr = listaBox.querySelector(`tr[data-i="${lista.indexOf(p)}"]`);
    if (tr) tr.lastElementChild.innerHTML = situacao(p);
    const prog = listaBox.querySelector('[data-progresso]');
    if (prog && geral) prog.textContent = geral + ' · ' + (p.progresso || '');
  }

  const input = box.querySelector('[data-zips]');
  input.onchange = () => { const fs = [...input.files].filter((f) => /\.zip$/i.test(f.name)); input.value = ''; if (fs.length) carregar(fs.map((f) => ({ nome: f.name, itens: () => lerZip(f) }))); else ctx.falha(Error('Escolha arquivos .zip.')); };
  drop.addEventListener('dragover', () => drop.classList.add('is-over'));
  for (const ev of ['dragleave', 'drop']) drop.addEventListener(ev, () => drop.classList.remove('is-over'));
  const pastaInput = box.querySelector('[data-pasta]');
  pastaInput.onchange = () => {
    const arquivos = [...pastaInput.files]; pastaInput.value = '';
    if (!arquivos.length) return;
    const raiz = arquivos[0].webkitRelativePath.split('/')[0];
    // A pasta escolhida faz o papel do ZIP: o caminho de cada arquivo começa dentro dela.
    const itens = arquivos.filter((f) => IMAGEM.test(f.name) || /\.csv$/i.test(f.name))
      .map((f) => ({ caminho: f.webkitRelativePath.split('/').slice(1).join('/'), tamanho: f.size, abrir: async () => f }));
    carregar([{ nome: raiz, itens: async () => itens }]);
  };
  if (lista.length) { desenhar(); } else listaBox.innerHTML = empty({ icone: 'upload', titulo: 'Nenhum arquivo escolhido', texto: 'Os produtos aparecem aqui para você conferir nome, marca, categoria, cor e preço antes de criar.' });
}

// Foto pronta para o Storage: tipo pelo nome do arquivo; acima de 5 MB é reduzida (lado maior 2400 px, JPEG).
async function arquivoDe(item, i) {
  const ext = item.caminho.split('.').pop().toLowerCase(), tipo = TIPOS[ext];
  let blob = await item.abrir();
  const nome = String(i + 1).padStart(2, '0') + '.' + (ext === 'jpeg' ? 'jpg' : ext);
  if (blob.size <= LIMITE) return new File([blob], nome, { type: tipo });
  const bmp = await createImageBitmap(blob);
  const escala = Math.min(1, 2400 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * escala); c.height = Math.round(bmp.height * escala);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  blob = await new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.88));
  if (!blob || blob.size > LIMITE) throw Error(`Foto ${i + 1} grande demais mesmo depois de reduzida.`);
  return new File([blob], String(i + 1).padStart(2, '0') + '.jpg', { type: 'image/jpeg' });
}
