// Importar produtos por pastas: transforma o conteúdo de um ZIP (ou de uma pasta escolhida no computador) em uma lista
// de produtos. Cada pasta é um produto (modelo + cor); as fotos seguem a numeração 01, 02, 03… (01 = capa). O arquivo
// indice-galerias.csv (separado por ";"), se existir, informa o nome do modelo, a cor e a ordem das fotos.
// Sem dependências do navegador: usado pela tela do painel e pelos testes.

export const IMAGEM = /\.(jpe?g|png|webp)$/i;
export const MAX_FOTOS = 16;
export const CATEGORIAS_CHUTEIRA = [['campo', 'Campo'], ['society', 'Society'], ['futsal', 'Futsal'], ['trava-mista', 'Trava mista']];
/** Todas as categorias da importação, por departamento (o tamanho criado depende do tipo: ver migração 042). */
export const CATEGORIAS_IMPORTACAO = [
  ['Chuteiras (32 ao 46)', [...CATEGORIAS_CHUTEIRA, ['infantil', 'Infantil']]],
  ['Bolas (tamanho único)', [['bola-campo', 'Bola de campo'], ['bola-society', 'Bola de society'], ['bola-futsal', 'Bola de futsal'], ['bola-treino', 'Bola de treino']]],
  ['Luvas (5 ao 12)', [['luvas-goleiro', 'Luvas de goleiro']]],
  ['Camisas (P ao XGG)', [['camisas', 'Camisas']]],
  ['Outros (tamanho único)', [['acessorios', 'Acessórios'], ['bolsas-mochilas', 'Bolsas e mochilas'], ['garrafas-hidratacao', 'Garrafas e hidratação']]],
];
/** <option>s agrupados por departamento para os seletores de categoria. */
export const opcoesCategoria = (atual = '', esc = (x) => x) => CATEGORIAS_IMPORTACAO.map(([grupo, cats]) =>
  `<optgroup label="${esc(grupo)}">${cats.map(([v, t]) => `<option value="${v}"${atual === v ? ' selected' : ''}>${esc(t)}</option>`).join('')}</optgroup>`).join('');

export const slugify = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const chaveColuna = (s) => slugify(s).replace(/-/g, '_');
const pasta = (caminho) => caminho.split('/').slice(0, -1).join('/');
const ultimo = (caminho) => caminho.split('/').filter(Boolean).pop() ?? '';

/** CSV separado por ";" com aspas opcionais. Devolve linhas (arrays de texto). */
export function lerCsv(texto) {
  const linhas = []; let row = [], valor = '', aberto = false, fechado = false;
  texto = String(texto).replace(/^﻿/, '');
  for (let i = 0; i < texto.length; i++) {
    const ch = texto[i];
    if (aberto && ch === '"' && texto[i + 1] === '"') { valor += '"'; i++; continue; }
    if (ch === '"' && aberto) { aberto = false; fechado = true; continue; }
    if (!aberto && (ch === ';' || ch === '\n' || ch === '\r')) {
      row.push(valor); valor = ''; fechado = false;
      if (ch !== ';') { if (ch === '\r' && texto[i + 1] === '\n') i++; if (row.some((s) => s.length)) linhas.push(row); row = []; }
      continue;
    }
    if (!aberto && ch === '"' && !valor && !fechado) { aberto = true; continue; }
    if (!aberto && (fechado || ch === '"')) throw Error('Aspas inválidas no CSV.');
    valor += ch;
  }
  if (aberto) throw Error('Campo sem fechamento no CSV.');
  row.push(valor); if (row.some((s) => s.length)) linhas.push(row);
  return linhas;
}

// Marca: primeiro pelo nome escrito no título; depois pelos modelos mais conhecidos de cada marca.
const MARCAS = ['Nike', 'Adidas', 'Puma', 'Mizuno', 'Umbro', 'Penalty', 'Topper', 'Joma', 'Asics', 'New Balance', 'Under Armour', 'Diadora', 'Lotto', 'Kelme', 'Athleta', 'Skechers', 'Kappa', 'Fila', 'Olympikus'];
const MODELOS = [['Nike', /mercurial|phantom|hypervenom|superfly|\bvapou?r\b|tiempo|magista|\bctr360\b/i], ['Adidas', /predator|\bf50\b|\bcopa\b|x ?speed|nemeziz|\bace\b/i], ['Mizuno', /morelia|monarcida|alpha/i], ['Skechers', /\bskx\b/i], ['Puma', /\bfuture\b|\bultra\b/i]];
export function marcaDe(nome) {
  const n = String(nome ?? '');
  for (const m of MARCAS) if (new RegExp('\\b' + m.replace(' ', '\\s+') + '\\b', 'i').test(n)) return m;
  for (const [m, re] of MODELOS) if (re.test(n)) return m;
  return '';
}

// Primeiro o tipo de produto pelo começo do nome (bola, luva, camisa, bolsa, garrafa, caneleira…).
// Chuteira, pela sigla da trava: IC/IN → futsal, TF → society, SG → trava mista; FG, MG, AG e o resto → campo.
export function categoriaDe(nome) {
  const n = String(nome ?? '');
  const t = n.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  if (/^bola\b/.test(t)) return /\bsociety\b/.test(t) ? 'bola-society' : /\bfutsal\b/.test(t) ? 'bola-futsal' : /\b(treino|train)\b/.test(t) ? 'bola-treino' : 'bola-campo';
  if (/^luvas?\b/.test(t)) return 'luvas-goleiro';
  if (/^(camisa|camiseta|uniforme)\b/.test(t)) return 'camisas';
  if (/^(bolsa|mala|mochila|sacola|porta[- ]chuteiras?)\b/.test(t)) return 'bolsas-mochilas';
  if (/^(garrafa|squeeze|cantil|coqueteleira)\b/.test(t)) return 'garrafas-hidratacao';
  if (/^(barreira|bomba de ar|bracadeira|caneleira|canelito|colete|cones?|escada|kit|meias?|meiao|mini caneleira|prancheta|rede|apito|bandagem|faixa|munhequeira|toalha|tornozeleira|joelheira|cotoveleira)\b/.test(t)) return 'acessorios';
  if (/\b(ic|in|futsal|indoor)\b/i.test(n)) return 'futsal';
  if (/\b(tf|turf|society)\b/i.test(n)) return 'society';
  if (/\bsg\b|trava[\s-]+mista/i.test(n)) return 'trava-mista';
  return 'campo';
}

// Títulos todos em maiúsculas viram "Predator Elite Fold-Over Tongue FG Leather" (siglas continuam em maiúsculas).
const SIGLAS = new Set(['FG', 'MG', 'AG', 'SG', 'TF', 'IC', 'IN', 'LL', 'FT', 'SE', 'GX', 'CR7', 'BAPE', 'PRO', 'RGN', 'II', 'III', 'IV']);
const capitalizar = (p) => p.split('-').map((s) => (SIGLAS.has(s.toUpperCase()) || /\d/.test(s) ? s.toUpperCase() : s.charAt(0).toUpperCase() + s.slice(1).toLowerCase())).join('-');
export function arrumarNome(nome, marca = '') {
  let n = String(nome ?? '').replace(/\s+/g, ' ').trim();
  if (n && !/[a-zà-ÿ]/.test(n)) n = n.split(' ').map(capitalizar).join(' ');
  if (marca && !new RegExp('\\b' + marca.replace(' ', '\\s+') + '\\b', 'i').test(n)) n = marca + ' ' + n;
  return n.slice(0, 150);
}
export const arrumarCor = (cor) => { const c = String(cor ?? '').replace(/\s+/g, ' ').trim(); return (c.charAt(0).toUpperCase() + c.slice(1)).slice(0, 55); };

// Nome da pasta sem a numeração da frente: "03-nike-mercurial-elite-16" → "Nike Mercurial Elite 16".
export function nomeDaPasta(caminho) {
  let n = ultimo(caminho).replace(/^\d+\s*[-_.]\s*/, '').trim();
  if (!/\s/.test(n)) n = n.replace(/[-_]+/g, ' ');
  return n.split(' ').map(capitalizar).join(' ');
}

/** Identificador da URL: categoria + modelo + cor (até 120 caracteres). */
export const slugDe = (p) => slugify(`${p.categoria} ${p.nome} ${p.cor}`).slice(0, 120).replace(/-+$/, '');

/**
 * Monta os produtos de uma fonte (um ZIP ou uma pasta).
 * itens: [{ caminho, tamanho, ... }] (o objeto original volta em produto.fotos); csv: texto do indice-galerias.csv ou null.
 * Devolve { produtos, avisos }.
 */
export function planejar(fonte, itens, csv = null, csvCaminho = '') {
  const avisos = [];
  const porCaminho = new Map(itens.map((i) => [i.caminho.toLowerCase(), i]));
  const grupos = new Map();  // pasta → { pasta, nome, cor, codigo, loja, fotos: [{ item, ordem }] }
  const grupo = (p) => { if (!grupos.has(p)) grupos.set(p, { pasta: p, nome: '', cor: '', codigo: '', loja: '', fotos: [], usados: new Set() }); return grupos.get(p); };

  if (csv != null) {
    const [cab = [], ...linhas] = lerCsv(csv);
    const k = cab.map(chaveColuna);
    const col = (...nomes) => { for (const n of nomes) { const i = k.indexOf(n); if (i >= 0) return i; } return -1; };
    const cArq = col('arquivo', 'foto', 'caminho'), cNome = col('titulo_na_loja', 'modelo', 'titulo', 'nome', 'produto');
    const cCor = col('cor_visual', 'cor'), cOrdem = col('ordem_no_zip', 'ordem_na_galeria', 'ordem', 'posicao');
    const cCod = col('codigo_fabricante', 'codigo', 'referencia'), cLoja = col('loja', 'fornecedor', 'origem');
    if (cArq < 0) avisos.push(`${fonte}: o índice não tem a coluna "arquivo"; as fotos foram lidas pelas pastas.`);
    else {
      const base = csvCaminho.includes('/') ? pasta(csvCaminho) + '/' : '';
      linhas.forEach((l, n) => {
        const rel = String(l[cArq] ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
        const item = porCaminho.get((base + rel).toLowerCase());
        if (!item) { if (rel) avisos.push(`${fonte}: a foto "${rel}" está no índice mas não está no arquivo.`); return; }
        if (!IMAGEM.test(item.caminho)) return;
        const g = grupo(pasta(item.caminho));
        if (!g.nome && cNome >= 0) g.nome = String(l[cNome] ?? '').trim();
        if (!g.cor && cCor >= 0) g.cor = String(l[cCor] ?? '').trim();
        if (!g.codigo && cCod >= 0) g.codigo = String(l[cCod] ?? '').trim();
        if (!g.loja && cLoja >= 0) g.loja = String(l[cLoja] ?? '').trim();
        if (g.usados.has(item.caminho)) return;
        g.usados.add(item.caminho);
        const ordem = cOrdem >= 0 && /^\d+$/.test(String(l[cOrdem]).trim()) ? Number(l[cOrdem]) : n + 1;
        g.fotos.push({ item, ordem });
      });
    }
  }
  // Fotos que não estão no índice (ou ZIP sem índice): entram pela pasta, depois das do índice, em ordem de nome.
  const soltas = [];
  for (const item of [...itens].sort((a, b) => a.caminho.localeCompare(b.caminho, 'pt-BR', { numeric: true }))) {
    if (!IMAGEM.test(item.caminho) || /(^|\/)(__MACOSX|\.)/.test(item.caminho)) continue;
    const p = pasta(item.caminho);
    if (!p || (csvCaminho && p === pasta(csvCaminho))) { soltas.push(item.caminho); continue; }
    const g = grupo(p);
    if (!g.usados.has(item.caminho)) { g.usados.add(item.caminho); g.fotos.push({ item, ordem: 1e6 + g.fotos.length }); }
  }
  if (soltas.length) avisos.push(`${fonte}: ${soltas.length} foto(s) fora de pasta foram ignoradas (cada produto precisa da sua pasta).`);

  const produtos = [];
  for (const g of grupos.values()) {
    if (!g.fotos.length) continue;
    g.fotos.sort((a, b) => a.ordem - b.ordem || a.item.caminho.localeCompare(b.item.caminho, 'pt-BR', { numeric: true }));
    const nomeOriginal = g.nome || nomeDaPasta(g.pasta);
    const marca = marcaDe(nomeOriginal);
    const p = {
      fonte, pasta: g.pasta, nomeOriginal, codigo: g.codigo, loja: g.loja, marca,
      nome: arrumarNome(nomeOriginal, marca), cor: arrumarCor(g.cor), categoria: categoriaDe(nomeOriginal),
      fotos: g.fotos.slice(0, MAX_FOTOS).map((f) => f.item), avisos: [],
    };
    if (g.fotos.length > MAX_FOTOS) p.avisos.push(`${g.fotos.length} fotos: só as ${MAX_FOTOS} primeiras entram.`);
    if (!p.cor) p.avisos.push('Informe a cor.');
    produtos.push(p);
  }
  return { produtos, avisos };
}

/** Identificadores únicos no lote. O que repete modelo + cor de outra pasta fica marcado como repetido. */
export function definirSlugs(produtos) {
  const vistos = new Map();
  for (const p of produtos) {
    const base = slugDe(p) || 'produto';
    const n = (vistos.get(base) ?? 0) + 1;
    vistos.set(base, n);
    p.repetido = n > 1;
    p.slug = n > 1 ? (base.slice(0, 116) + '-' + n) : base;
  }
  return produtos;
}

/** Texto alternativo de cada foto (acessibilidade e SEO). */
export const descricaoFoto = (p, i) => `${p.nome} — ${p.cor}${i ? ` (foto ${i + 1})` : ''}`.slice(0, 180);
