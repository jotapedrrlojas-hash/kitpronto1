/**
 * Checagem de sintaxe sem dependências (o projeto não usa lint nem TypeScript):
 *   npm run check
 * Confere server/, api/, scripts/, tests/ e admin-web/ (este como módulo ES, que é como o navegador carrega).
 * Sai com código 1 e lista os arquivos com erro.
 */
import { readdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const raiz = new URL('../', import.meta.url);
const pastas = ['server', 'api', 'scripts', 'tests', 'admin-web'];
const erros = [];
let total = 0;
for (const pasta of pastas) {
  let nomes = [];
  try { nomes = await readdir(new URL(pasta + '/', raiz), { recursive: true }); } catch { continue; }
  for (const nome of nomes.filter((n) => /\.(mjs|js)$/.test(n) && !n.includes('node_modules'))) {
    const arquivo = new URL(pasta + '/' + nome.replaceAll('\\', '/'), raiz);
    total += 1;
    // .mjs e admin-web/*.js são módulos ES; os scripts do navegador em server/assets são scripts comuns.
    const modulo = nome.endsWith('.mjs') || pasta === 'admin-web';
    const r = spawnSync(process.execPath, ['--input-type=' + (modulo ? 'module' : 'commonjs'), '--check'], { input: readFileSync(arquivo), encoding: 'utf8' });
    if (r.status !== 0) erros.push(`${pasta}/${nome}\n${(r.stderr || '').split('\n').slice(0, 5).join('\n')}`);
  }
}
if (erros.length) {
  console.error(erros.join('\n\n'));
  console.error(`\n${erros.length} de ${total} arquivo(s) com erro de sintaxe.`);
  process.exit(1);
}
console.log(`Sintaxe OK em ${total} arquivo(s).`);
