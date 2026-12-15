// Textos da pré-página de oferta (/oferta), editáveis em Painel → Página inicial → "Pré-página de oferta".
// Usado pela loja (server/oferta.mjs) e pelo painel (admin-web/homepage.js): campo vazio = texto padrão abaixo.
// [chave, rótulo no painel, limite de caracteres, texto padrão]
export const OFERTA_CAMPOS = [
  ['kicker', 'Texto pequeno (acima do título)', 60, 'SportsChuteiras · O futebol começa nos seus pés'],
  ['title', 'Título (as duas últimas palavras ficam em destaque)', 80, 'Ache a sua chuteira em 2 toques.'],
  ['text', 'Parágrafo abaixo do título', 280, 'Diga onde você joga e qual a sua numeração: mostramos só os modelos do seu piso, no seu número e com estoque.'],
  ['q1', 'Pergunta 1 (piso)', 60, 'Onde você joga?'],
  ['q2', 'Pergunta 2 (numeração)', 60, 'Qual a sua numeração?'],
  ['button', 'Texto do botão', 40, 'Ver minhas chuteiras'],
  ['skip', 'Link para pular o quiz', 60, 'Prefiro ver todas as chuteiras'],
];

/** Textos salvos (só texto puro, dentro do limite) completados com o padrão. */
export function textosOferta(salvos) {
  const s = salvos && typeof salvos === 'object' ? salvos : {};
  return Object.fromEntries(OFERTA_CAMPOS.map(([k, , max, padrao]) => {
    const v = typeof s[k] === 'string' ? s[k].replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, max) : '';
    return [k, v || padrao];
  }));
}

/** Para salvar: só os campos preenchidos (vazio = padrão). */
export function limparOferta(salvos) {
  const s = salvos && typeof salvos === 'object' ? salvos : {};
  const out = {};
  for (const [k, , max] of OFERTA_CAMPOS) {
    const v = typeof s[k] === 'string' ? s[k].replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, max) : '';
    if (v) out[k] = v;
  }
  return out;
}
