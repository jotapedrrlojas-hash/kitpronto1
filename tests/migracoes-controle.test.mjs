import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { MIGRACOES, conferirMigracoes, resumoMigracoes, lerArquivo, reversoes } from '../server/migracoes.mjs';

const DIR = new URL('../db/migrations/', import.meta.url);
const REV = new URL('../db/reverter/', import.meta.url);

test('cada checagem só fica verdadeira depois do próprio arquivo (aplicando uma a uma)', async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec("create role anon; create role authenticated; create schema auth; create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;");
  const arquivos = (await readdir(DIR)).filter((n) => n.endsWith('.sql')).sort();
  const nomes = MIGRACOES.map(([n]) => n);
  assert.deepEqual(arquivos.map((n) => n.slice(0, -4)).filter((n) => n >= '013'), nomes, 'toda migração da 013 em diante está no catálogo, na ordem');
  for (const nome of arquivos) {
    const base = nome.slice(0, -4);
    if (base >= '013') {
      const antes = await conferirMigracoes(db);
      const m = antes.find((x) => x.arquivo === base);
      if (!m.so_dados) assert.equal(m.aplicada, false, `${base} já aparecia como rodada antes do arquivo`);
    }
    await db.exec(await readFile(new URL(nome, DIR), 'utf8'));
    if (base >= '013') {
      const depois = await conferirMigracoes(db);
      const atual = depois.findIndex((m) => m.arquivo === base);
      assert.ok(depois.slice(0, atual + 1).every((m) => m.aplicada || m.so_dados), `depois de ${base}, ela e as anteriores aparecem rodadas: ${depois.filter((m, i) => i <= atual && !m.aplicada).map((m) => m.arquivo)}`);
    }
  }
  const r = resumoMigracoes(await conferirMigracoes(db));
  assert.deepEqual([r.aplicadas, r.faltam, r.proxima, r.fora_de_ordem], [MIGRACOES.length, [], null, []]);
});

test('resumo: próxima a rodar e as que rodaram fora de ordem', () => {
  const l = [['045_a', true], ['046_b', false], ['047_c', true], ['048_d', false]].map(([arquivo, aplicada]) => ({ arquivo, aplicada }));
  assert.deepEqual(resumoMigracoes(l), { total: 4, aplicadas: 2, faltam: ['046_b', '048_d'], proxima: '046_b', fora_de_ordem: ['047_c'] });
});

test('verificar_migracoes.sql tem as mesmas checagens; arquivos e reversões só do catálogo', async () => {
  const sql = await readFile(new URL('../db/verificar_migracoes.sql', import.meta.url), 'utf8').then((s) => s.replace(/\r\n/g, '\n'));
  const linhas = [...sql.matchAll(/\('(\d{3}_[a-z0-9_]+)',\s*([\s\S]*?)\),?\n(?=\s*\('|\) as m)/g)].map((m) => [m[1], m[2].replace(/\s+/g, ' ').trim()]);
  assert.deepEqual(linhas, MIGRACOES.map(([n, , c]) => [n, (c ?? 'null::boolean').replace(/\s+/g, ' ').trim()]));
  assert.match(await lerArquivo(DIR, '055_vitrine_campanhas'), /sc_custos_campanha/);
  assert.match(await lerArquivo(REV, '055_vitrine_campanhas', '_down.sql'), /drop function/i);
  assert.equal(await lerArquivo(DIR, '../../package'), null);
  assert.equal(await lerArquivo(DIR, '999_nao_existe'), null);
  const rev = await reversoes(REV);
  for (const n of ['045_upload_seguro', '053_filas_pedidos', '055_vitrine_campanhas']) assert.ok(rev.has(n), n);
});
