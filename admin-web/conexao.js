// Conexão do painel com o banco (Supabase) e com o servidor da loja.
// Este arquivo do repositório não aponta para banco nenhum: na Vercel, admin-web/build.mjs gera a versão real em
// dist/conexao.js a partir de PAINEL_SUPABASE_URL, PAINEL_SUPABASE_PUBLISHABLE_KEY, PAINEL_LOJA_URL e PAINEL_NOME.
// Localmente, scripts/dev-local.mjs serve a sua própria versão.
export const endpoint = '';
export const loja = '';
export const key = '';
export const nome = 'Kit Pronto';
