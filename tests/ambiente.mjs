// Variáveis de ambiente fixas dos testes, carregadas antes de cada arquivo (node --import, ver package.json).
// A loja não tem frete nem remetente padrão no código (vêm só da Vercel); aqui ficam valores de exemplo para os
// testes exercitarem o checkout, a página de produto e a recuperação por e-mail. Nada disso é dado real da loja.
const exemplo = {
  FRETE_GRATIS_DIAS: '8-10',
  FRETE_EXPRESSO_DIAS: '3',
  FRETE_EXPRESSO_VALOR: '30,00',
  GMAIL_REMETENTE: 'loja.teste@example.test',
};
for (const [k, v] of Object.entries(exemplo)) process.env[k] ??= v;
