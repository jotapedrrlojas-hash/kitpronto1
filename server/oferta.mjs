/**
 * Pré-página de oferta para tráfego pago (/oferta): um quiz de dois passos (piso e numeração) que leva o lead
 * ao catálogo já filtrado, com a promoção principal do painel em destaque.
 * - Funciona sem JavaScript (formulário GET com tudo visível); com /assets/oferta.js vira passo a passo.
 * - A campanha do anúncio (utm_*) é guardada pelo captureUtm da loja já nesta página.
 * - A oferta é sempre a promoção principal real do banco (texto da regra); sem promoção, a página mostra só o quiz.
 */
import { esc, icon } from './store-markup.mjs';
import { fecharFrase } from './catalogo-comercial.mjs';
import { textosOferta } from '../admin-web/oferta-textos.mjs';

export const QUIZ_CATEGORIES = ['campo', 'society', 'futsal', 'trava-mista'];
export const QUIZ_SIZES = Array.from({ length: 15 }, (_, i) => String(32 + i)); // 32 a 46

const one = (v) => (Array.isArray(v) ? v[0] : v);

/** Respostas do quiz (?categoria=society&numero=40). Valores fora da lista são ignorados. */
export function parseQuiz(query = {}) {
  const categoria = String(one(query.categoria) ?? '');
  const numero = String(one(query.numero) ?? '');
  return {
    categoria: QUIZ_CATEGORIES.includes(categoria) ? categoria : '',
    numero: QUIZ_SIZES.includes(numero) ? numero : '',
  };
}

/** Endereço do catálogo filtrado (só com estoque). */
export function quizTarget({ categoria = '', numero = '' } = {}) {
  const p = new URLSearchParams();
  if (categoria) p.set('categoria', categoria);
  if (numero) p.set('numero', numero);
  p.set('disponivel', '1');
  return '/catalogo?' + p.toString();
}

/** Numerações oferecidas no passo 2: as de chuteira que existem no catálogo; sem dados, 32 a 46. */
export function quizSizes(fromCatalog = []) {
  const real = new Set((fromCatalog ?? []).map(String).filter((s) => QUIZ_SIZES.includes(s)));
  return real.size ? QUIZ_SIZES.filter((s) => real.has(s)) : QUIZ_SIZES;
}

/**
 * Corpo da página.
 * categories: [{ slug, name, detail, image }] (image = HTML de <img> ou '').
 * promo: { label, fine, gift, image } com textos já prontos (regra do painel), ou null.
 * texts: textos salvos no painel (Página inicial → Pré-página de oferta); vazio = padrão.
 */
export function ofertaBody({ categories, sizes, promo, texts = {} }) {
  const t = textosOferta(texts);
  const promoCard = promo
    ? `<div class="oferta-promo" role="note">` +
      (promo.image ? `<span class="oferta-promo-art">${promo.image}</span>` : `<span class="oferta-promo-art oferta-promo-art--icon" aria-hidden="true">${icon(promo.gift ? 'gift' : 'tag', 28)}</span>`) +
      `<span class="oferta-promo-copy"><small>${promo.gift ? 'Promoção em vigor · brinde' : 'Promoção em vigor'}</small><b>${esc(fecharFrase(promo.label))}</b><span>${esc(promo.fine)}</span></span></div>`
    : '';
  const catOptions = categories.map((c) =>
    `<label class="quiz-cat"><input type="radio" name="categoria" value="${esc(c.slug)}" required>` +
    `<span class="quiz-cat-media">${c.image || `<span class="placeholder">${icon('field')}</span>`}</span>` +
    `<span class="quiz-cat-body"><b>${esc(c.name)}</b><small>${esc(c.detail)}</small></span></label>`).join('');
  const sizeOptions = sizes.map((s) => `<label class="quiz-size"><input type="radio" name="numero" value="${esc(s)}"><span>${esc(s)}</span></label>`).join('') +
    '<label class="quiz-size quiz-size--any"><input type="radio" name="numero" value=""><span>Ainda não sei</span></label>';

  return `<section class="oferta"><div class="wrap oferta-wrap">
<header class="oferta-head">
<p class="kicker">${esc(t.kicker)}</p>
<h1 class="display">${destaque(t.title)}</h1>
<p class="oferta-lede">${esc(t.text)}</p>
${promoCard}
</header>
<form class="quiz" action="/oferta/ir" method="get" data-quiz>
<p class="quiz-progress" data-quiz-progress aria-live="polite">Passo <b data-quiz-step-n>1</b> de 2</p>
<fieldset class="quiz-step" data-quiz-step="1"><legend>${esc(t.q1)}</legend><div class="quiz-cats">${catOptions}</div></fieldset>
<fieldset class="quiz-step" data-quiz-step="2"><legend>${esc(t.q2)}</legend>
<div class="quiz-sizes">${sizeOptions}</div>
<p class="quiz-help">Na dúvida entre dois números, veja <a href="/guia#tamanhos">como medir o pé</a>.</p>
<p class="quiz-actions"><button type="button" class="button quiz-back" data-quiz-back hidden>${icon('arrow', 16)} Voltar</button>
<button type="submit" class="button button--primary" data-quiz-submit>${esc(t.button)} ${icon('arrow', 18)}</button></p>
</fieldset>
</form>
<p class="oferta-skip"><a href="/catalogo">${esc(t.skip)}</a></p>
</div></section>`;
}

/** Título grande: as duas últimas palavras em destaque (mesma regra dos títulos da home). */
function destaque(text) {
  const words = String(text).split(' ');
  return words.length > 2 ? words.slice(0, -2).map(esc).join(' ') + ' <span>' + words.slice(-2).map(esc).join(' ') + '</span>' : esc(text);
}
