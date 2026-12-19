#!/usr/bin/env node
/**
 * Build do painel (projeto Vercel com Root Directory = admin-web): copia os arquivos para dist/ e gera ali a
 * conexão com o banco e a loja a partir das variáveis do projeto do painel. O repositório não guarda endereço de
 * banco nenhum: sem estas variáveis o build falha, em vez de publicar um painel apontando para o lugar errado.
 *
 *   PAINEL_SUPABASE_URL              https://<projeto>.supabase.co (o Supabase NOVO da loja)
 *   PAINEL_SUPABASE_PUBLISHABLE_KEY  sb_publishable_... (chave publicável; não é segredo)
 *   PAINEL_LOJA_URL                  https://www.<dominio-da-loja> (rotas /api/painel/* e imagens /img/*)
 *   PAINEL_NOME                      nome exibido no painel (opcional; padrão "Kit Pronto")
 *
 * Uso local: PAINEL_SUPABASE_URL=... PAINEL_SUPABASE_PUBLISHABLE_KEY=... PAINEL_LOJA_URL=... node admin-web/build.mjs
 */
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const raiz = new URL('./', import.meta.url);
const destino = new URL('dist/', raiz);
const FORA = new Set(['dist', 'build.mjs', 'vercel.json']);

/** Valida e devolve a configuração; lança Error com a lista do que falta. */
export function configPainel(env = process.env) {
  const erros = [];
  const origem = (nome) => {
    const v = String(env[nome] ?? '').trim();
    try {
      const u = new URL(v);
      if (u.protocol === 'https:' && !u.username && !u.password && (u.pathname === '/' || u.pathname === '')) return u.origin;
    } catch { /* inválida */ }
    erros.push(`${nome} (endereço https://, sem caminho)`);
    return '';
  };
  const endpoint = origem('PAINEL_SUPABASE_URL');
  const loja = origem('PAINEL_LOJA_URL');
  const key = String(env.PAINEL_SUPABASE_PUBLISHABLE_KEY ?? '').trim();
  if (!/^sb_publishable_[A-Za-z0-9_-]{8,}$/.test(key)) erros.push('PAINEL_SUPABASE_PUBLISHABLE_KEY (sb_publishable_...)');
  const nome = String(env.PAINEL_NOME ?? '').replace(/[<>"'`\\]/g, '').trim().slice(0, 60) || 'Kit Pronto';
  if (erros.length) throw new Error('Configure no projeto do painel na Vercel: ' + erros.join('; '));
  return { endpoint, loja, key, nome };
}

/** conexao.js do painel. */
export const conexaoJs = ({ endpoint, loja, key, nome }) =>
  `// Gerado por admin-web/build.mjs a partir das variáveis do projeto do painel. Não edite.\n` +
  `export const endpoint=${JSON.stringify(endpoint)};\nexport const loja=${JSON.stringify(loja)};\n` +
  `export const key=${JSON.stringify(key)};\nexport const nome=${JSON.stringify(nome)};\n`;

/** Acrescenta o banco e a loja à CSP (meta) do index.html; o resto da política fica como está no repositório. */
export function indexComCsp(html, { endpoint, loja }) {
  const trocas = [
    [/connect-src 'self'[^;]*;/, `connect-src 'self' ${endpoint} ${loja};`],
    [/img-src 'self' data: blob:[^;]*;/, `img-src 'self' data: blob: ${loja} ${endpoint};`],
  ];
  for (const [re, valor] of trocas) {
    if (!re.test(html)) throw new Error('index.html sem a diretiva esperada na CSP: ' + re);
    html = html.replace(re, valor);
  }
  return html;
}

export function manifestComNome(texto, { nome }) {
  const m = JSON.parse(texto);
  return JSON.stringify({ ...m, name: `${nome} · Painel`, short_name: 'Painel', description: `Painel administrativo da ${nome}: pedidos, vendas e avisos em tempo real.` }, null, 2) + '\n';
}

async function build() {
  const cfg = configPainel();
  await rm(destino, { recursive: true, force: true });
  await mkdir(destino, { recursive: true });
  for (const f of await readdir(raiz)) if (!FORA.has(f)) await cp(new URL(f, raiz), new URL(f, destino), { recursive: true });
  await writeFile(new URL('conexao.js', destino), conexaoJs(cfg));
  await writeFile(new URL('index.html', destino), indexComCsp(await readFile(new URL('index.html', raiz), 'utf8'), cfg));
  await writeFile(new URL('manifest.webmanifest', destino), manifestComNome(await readFile(new URL('manifest.webmanifest', raiz), 'utf8'), cfg));
  console.log(`Painel gerado em admin-web/dist (${cfg.nome}; banco ${cfg.endpoint}; loja ${cfg.loja}).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  build().catch((e) => { console.error(e.message); process.exit(1); });
}
