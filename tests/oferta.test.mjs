import test from 'node:test';
import assert from 'node:assert/strict';
import { parseQuiz, quizTarget, quizSizes, ofertaBody, QUIZ_SIZES } from '../server/oferta.mjs';

test('Quiz da pré-página: só aceita pisos e numerações da loja', () => {
  assert.deepEqual(parseQuiz({ categoria: 'society', numero: '40' }), { categoria: 'society', numero: '40' });
  assert.deepEqual(parseQuiz({ categoria: 'bolas', numero: '47' }), { categoria: '', numero: '' });
  assert.deepEqual(parseQuiz({ categoria: ['futsal', 'campo'], numero: '<script>' }), { categoria: 'futsal', numero: '' });
  assert.deepEqual(parseQuiz(), { categoria: '', numero: '' });
  assert.deepEqual(QUIZ_SIZES, ['32', '33', '34', '35', '36', '37', '38', '39', '40', '41', '42', '43', '44', '45', '46']);
});

test('Quiz da pré-página: destino é o catálogo filtrado e só com estoque', () => {
  assert.equal(quizTarget({ categoria: 'trava-mista', numero: '41' }), '/catalogo?categoria=trava-mista&numero=41&disponivel=1');
  assert.equal(quizTarget({ categoria: 'campo' }), '/catalogo?categoria=campo&disponivel=1');
  assert.equal(quizTarget({}), '/catalogo?disponivel=1');
});

test('Quiz da pré-página: numerações reais do catálogo (sem dados, 32 a 46)', () => {
  assert.deepEqual(quizSizes(['40', '38', 'Único', 'P', '12', '39']), ['38', '39', '40']);
  assert.deepEqual(quizSizes([]), QUIZ_SIZES);
  assert.deepEqual(quizSizes(undefined), QUIZ_SIZES);
});

test('Pré-página: promoção real em destaque, textos escapados e sem promoção inventada', () => {
  const categories = [{ slug: 'society', name: 'Society', detail: 'Grama sintética', image: '' }];
  const comPromo = ofertaBody({ categories, sizes: ['40'], promo: { label: 'Leve 2 e ganhe <b>a Society</b>', fine: 'Válido até 31/12/2026.', gift: true, image: '' } });
  assert.match(comPromo, /Promoção em vigor · brinde/);
  assert.match(comPromo, /Leve 2 e ganhe &lt;b&gt;a Society&lt;\/b&gt;\./);
  assert.match(comPromo, /action="\/oferta\/ir" method="get"/);
  assert.match(comPromo, /name="categoria" value="society" required/);
  assert.match(comPromo, /name="numero" value="40"/);
  assert.match(comPromo, /name="numero" value=""><span>Ainda não sei/);
  const semPromo = ofertaBody({ categories, sizes: ['40'], promo: null });
  assert.doesNotMatch(semPromo, /oferta-promo/);
  assert.doesNotMatch(semPromo, /Promoção/);
});

test('Texto da promoção: ponto final sem duplicar a pontuação do painel', async () => {
  const { fecharFrase } = await import('../server/catalogo-comercial.mjs');
  assert.equal(fecharFrase('Na compra de 1 chuteira, ganhe uma camiseta de time!'), 'Na compra de 1 chuteira, ganhe uma camiseta de time!');
  assert.equal(fecharFrase('Leve 2 e ganhe 10% '), 'Leve 2 e ganhe 10%.');
  assert.equal(fecharFrase(''), '');
  const html = ofertaBody({ categories: [], sizes: [], promo: { label: 'Ganhe uma camiseta!', fine: 'x', gift: true, image: '' } });
  assert.match(html, /<b>Ganhe uma camiseta!<\/b>/);
});

test('Pré-página: textos do painel substituem o padrão, escapados e com limite', async () => {
  const { textosOferta, limparOferta, OFERTA_CAMPOS } = await import('../admin-web/oferta-textos.mjs');
  const { normalizeHome } = await import('../server/vitrine-data.mjs');
  const padrao = textosOferta({});
  assert.equal(padrao.title, 'Ache a sua chuteira em 2 toques.');
  assert.equal(OFERTA_CAMPOS.length, 7);
  assert.deepEqual(limparOferta({ title: '  Chuteira   nova ', text: '', x: 'fora', button: 5 }), { title: 'Chuteira nova' });
  assert.equal(limparOferta({ q1: 'a'.repeat(200) }).q1.length, 60);
  // Salvo pela home (rascunho/publicado): só os campos conhecidos e preenchidos.
  assert.deepEqual(normalizeHome({ sections: [], offer_page: { kicker: 'Black Friday', lixo: 'x' } }).offer_page, { kicker: 'Black Friday' });
  assert.deepEqual(normalizeHome({ sections: [] }).offer_page, {});
  const html = ofertaBody({ categories: [], sizes: ['40'], promo: null,
    texts: { title: 'Sua chuteira <b>hoje</b> mesmo', q1: 'Qual o seu piso?', button: 'Quero ver', skip: 'Ver tudo' } });
  assert.match(html, /<h1 class="display">Sua chuteira &lt;b&gt;hoje&lt;\/b&gt; <span>mesmo<\/span><\/h1>|<h1 class="display">Sua chuteira <span>&lt;b&gt;hoje&lt;\/b&gt; mesmo<\/span><\/h1>/);
  assert.match(html, /<legend>Qual o seu piso\?<\/legend>/);
  assert.match(html, /<legend>Qual a sua numeração\?<\/legend>/, 'campo vazio usa o padrão');
  assert.match(html, /data-quiz-submit>Quero ver /);
  assert.match(html, /<a href="\/catalogo">Ver tudo<\/a>/);
  assert.match(ofertaBody({ categories: [], sizes: [], promo: null }), /<h1 class="display">Ache a sua chuteira em <span>2 toques\.<\/span><\/h1>/);
});

test('Painel: a /oferta tem aba própria em Marketing, que publica só a /oferta', async () => {
  const { readFile } = await import('node:fs/promises');
  const ler = (f) => readFile(new URL(`../admin-web/${f}`, import.meta.url), 'utf8');
  const [rotas, aba, home] = await Promise.all([ler('rotas.js'), ler('oferta-pagina.js'), ler('homepage.js')]);
  assert.match(rotas, /id: 'oferta', titulo: 'Pré-página da oferta', grupo: 'Marketing',[^\n]*pode: perfil\(\.\.\.vitrinistas\), render: ofertaPagina/);
  assert.match(aba, /publicarParte\('offer_page'\)/, 'publica só a parte da /oferta');
  assert.match(aba, /offer_page: limparOferta\(textos\)/, 'salva os textos limpos no rascunho');
  assert.doesNotMatch(aba, /style=/, 'sem estilo inline (CSP)');
  assert.match(home, /href="#\/oferta"/, 'a página inicial aponta para a aba nova');
  assert.doesNotMatch(home, /data-oferta=/, 'os campos saíram da página inicial');
});
