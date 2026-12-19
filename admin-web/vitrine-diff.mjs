// O que muda na loja ao publicar o rascunho da vitrine (Fase 9). Compara o publicado com o rascunho, parte por parte,
// e descreve em português. Sem dependências do navegador: usado pelo painel e pelos testes.
// Recebe as configurações já completadas (home-estado.js → completar), para que "padrão" e "salvo igual ao padrão" empatem.
import { limparOferta } from './oferta-textos.mjs';
import { canalSalvo } from './canal-whatsapp.mjs';

export const PARTES = [
  ['topbar', 'Barra do topo'],
  ['banners', 'Banners principais'],
  ['categories', 'Cards de categorias'],
  ['sections', 'Seções da página inicial'],
  ['featured', 'Chuteiras em destaque'],
  ['promo_banners', 'Banners promocionais'],
  ['perks', 'Vantagens na página do produto'],
  ['brands', 'Logos das marcas'],
  ['size_charts', 'Tabelas de medidas'],
  ['offer_page', 'Textos da pré-página /oferta'],
  ['whats_channel', 'Canal do WhatsApp'],
];
const ROTULO = Object.fromEntries(PARTES);
const CAMPO_OFERTA = { kicker: 'texto pequeno', title: 'título', text: 'parágrafo', q1: 'pergunta 1', q2: 'pergunta 2', button: 'botão', skip: 'link para pular' };
/** Partes que podem ser publicadas sozinhas (sc_home → publicar_parte, migração 055). */
export const PUBLICAVEL_SOZINHA = ['offer_page'];

const normal = (k, v) => {
  if (k === 'offer_page') return limparOferta(v ?? {});
  if (k === 'whats_channel') return canalSalvo(v);
  if (k === 'size_charts') return Array.isArray(v) ? v : TABELA_PADRAO();
  if (k === 'brands' || k === 'featured' || k === 'promo_banners') return Array.isArray(v) ? v : [];
  return v ?? null;
};
/** Tabela de medidas padrão (a mesma de server/vitrine-data.mjs → defaultSizeCharts). */
export const TABELA_PADRAO = () => [{ key: 'adidas', name: 'Adidas', rows: [['36', '38 2/3', '6', '24'], ['37', '39 1/3', '6.5', '24.5'], ['38', '40', '7', '25'], ['39', '41 1/3', '8', '26'],
  ['40', '42', '8.5', '26.5'], ['41', '43 1/3', '9.5', '27.5'], ['42', '44', '10', '28'], ['43', '45 1/3', '11', '29'], ['44', '46', '11.5', '29.5']] }];
const igual = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;

function lista(antes = [], depois = [], nomeDe, um, varios) {
  const chave = (x, i) => nomeDe(x) || `#${i + 1}`;
  const a = new Map(antes.map((x, i) => [chave(x, i), x])), d = new Map(depois.map((x, i) => [chave(x, i), x]));
  const novos = [...d.keys()].filter((k) => !a.has(k)), fora = [...a.keys()].filter((k) => !d.has(k));
  const mudou = [...d.keys()].filter((k) => a.has(k) && !igual(a.get(k), d.get(k)));
  const ordem = !novos.length && !fora.length && !igual([...a.keys()], [...d.keys()]);
  return [novos.length && `${plural(novos.length, um + ' novo', varios + ' novos')} (${novos.join(', ')})`,
    fora.length && `${plural(fora.length, um + ' removido', varios + ' removidos')} (${fora.join(', ')})`,
    mudou.length && `${plural(mudou.length, um + ' alterado', varios + ' alterados')} (${mudou.join(', ')})`,
    ordem && 'ordem mudou'].filter(Boolean).join('; ');
}

function detalhe(k, a, d, nomes) {
  if (k === 'banners') return lista(a, d, (b) => b.name || b.title, 'banner', 'banners');
  if (k === 'promo_banners') return lista(a, d, (b) => b.name || b.title, 'banner', 'banners');
  if (k === 'sections') {
    const nome = (id) => nomes.secoes?.[id] || id;
    const ativo = (l) => new Map((l || []).map((s) => [s.id, s.active]));
    const ma = ativo(a), md = ativo(d);
    const liga = [...md].filter(([id, v]) => v && ma.get(id) === false).map(([id]) => nome(id));
    const desliga = [...md].filter(([id, v]) => !v && ma.get(id) !== false).map(([id]) => nome(id));
    const sem = (l) => (l || []).map(({ id, active, ...r }) => [id, r]);
    const textos = sem(d).filter(([id, r]) => { const x = sem(a).find(([i]) => i === id); return x && !igual(x[1], r); }).map(([id]) => nome(id));
    const ordem = !igual((a || []).map((s) => s.id), (d || []).map((s) => s.id));
    return [liga.length && 'aparece: ' + liga.join(', '), desliga.length && 'some: ' + desliga.join(', '), textos.length && 'textos de ' + textos.join(', '), ordem && 'ordem das seções mudou'].filter(Boolean).join('; ');
  }
  if (k === 'categories') return lista(a, d, (c) => nomes.categorias?.[c.slug] || c.slug, 'card', 'cards');
  if (k === 'featured') {
    const novos = d.filter((s) => !a.includes(s)), fora = a.filter((s) => !d.includes(s));
    return [novos.length && plural(novos.length, 'produto entra', 'produtos entram'), fora.length && plural(fora.length, 'produto sai', 'produtos saem'), !novos.length && !fora.length && 'ordem mudou'].filter(Boolean).join('; ');
  }
  if (k === 'offer_page') {
    const campos = [...new Set([...Object.keys(a), ...Object.keys(d)])].filter((c) => a[c] !== d[c]);
    return campos.length ? plural(campos.length, 'texto', 'textos') + ' (' + campos.map((c) => (CAMPO_OFERTA[c] || c) + (d[c] ? '' : ' volta ao padrão')).join(', ') + ')' : '';
  }
  if (k === 'whats_channel') return d ? (a ? 'link trocado' : 'botão aparece na loja') : 'botão some da loja';
  if (k === 'perks') return lista(a, d, (p) => p.text, 'vantagem', 'vantagens');
  if (k === 'topbar') return a?.active !== d?.active ? (d?.active ? 'volta a aparecer' : 'deixa de aparecer') : lista(a?.items, d?.items, (i) => i.text, 'item', 'itens');
  return 'alterado';
}

/**
 * Diferenças entre o publicado e o rascunho: [{ parte, rotulo, detalhe }], na ordem de PARTES.
 * nomes (opcional): { secoes: {id: nome}, categorias: {slug: nome} } para descrever com os nomes do painel.
 */
export function diferencasVitrine(publicado = {}, rascunho = {}, nomes = {}) {
  const out = [];
  for (const [k, rotulo] of PARTES) {
    const a = normal(k, publicado?.[k]), d = normal(k, rascunho?.[k]);
    if (igual(a, d)) continue;
    out.push({ parte: k, rotulo, detalhe: detalhe(k, a, d, nomes) || 'alterado' });
  }
  return out;
}

/** Texto curto para o confirmar: "Banners principais: 1 banner novo (Black Friday). Textos da pré-página /oferta: 2 textos (title, button)." */
export const resumoDiferencas = (difs) => difs.map((x) => `${x.rotulo}: ${x.detalhe}.`).join(' ');
export const rotuloParte = (k) => ROTULO[k] || k;
