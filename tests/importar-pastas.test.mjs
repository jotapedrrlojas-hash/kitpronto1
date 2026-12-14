import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { deflateRawSync } from 'node:zlib';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

// Os módulos do painel são ES modules servidos ao navegador (sem package.json próprio): carregados como data URL.
const modulo = async (nome) => import('data:text/javascript;base64,' + (await readFile(new URL('../admin-web/' + nome, import.meta.url))).toString('base64'));
const { lerZip } = await modulo('zip.js');
const { planejar, definirSlugs, lerCsv, categoriaDe, marcaDe, arrumarNome } = await modulo('pastas-plano.js');

// ZIP mínimo (local headers + diretório central), com arquivos comprimidos (deflate) e armazenados.
function zip(arquivos) {
  const partes = [], dir = [];
  let off = 0;
  for (const [nome, conteudo, comprimir] of arquivos) {
    const dados = Buffer.from(conteudo), corpo = comprimir ? deflateRawSync(dados) : dados, n = Buffer.from(nome);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(0x800, 6); local.writeUInt16LE(comprimir ? 8 : 0, 8);
    local.writeUInt32LE(corpo.length, 18); local.writeUInt32LE(dados.length, 22); local.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(0x800, 8); c.writeUInt16LE(comprimir ? 8 : 0, 10);
    c.writeUInt32LE(corpo.length, 20); c.writeUInt32LE(dados.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(off, 42);
    partes.push(local, n, corpo); dir.push(c, n); off += 30 + n.length + corpo.length;
  }
  const d = Buffer.concat(dir), fim = Buffer.alloc(22);
  fim.writeUInt32LE(0x06054b50, 0); fim.writeUInt16LE(arquivos.length, 8); fim.writeUInt16LE(arquivos.length, 10); fim.writeUInt32LE(d.length, 12); fim.writeUInt32LE(off, 16);
  return new Blob([...partes, d, fim]);
}

test('ZIP: lê nomes com acento e descompacta arquivos armazenados e comprimidos', async () => {
  const itens = await lerZip(zip([['pasta-é/01.jpg', 'foto um', true], ['pasta-é/02.jpg', 'foto dois', false], ['pasta-é/', '', false]]));
  assert.deepEqual(itens.map((i) => i.caminho), ['pasta-é/01.jpg', 'pasta-é/02.jpg']);
  assert.equal(await (await itens[0].abrir()).text(), 'foto um');
  assert.equal(await (await itens[1].abrir()).text(), 'foto dois');
  await assert.rejects(lerZip(new Blob(['não é zip'])), /não é um ZIP válido/);
});

test('pastas viram produtos: índice dá nome, cor e ordem; 01 é a capa; fotos fora do índice entram no fim', async () => {
  const csv = '﻿loja;titulo_na_loja;cor_visual;ordem_no_zip;arquivo\n' +
    'Loja;PREDATOR ELITE FG;preto e vermelho;2;01-predator-preto/01.jpg\n' +
    'Loja;PREDATOR ELITE FG;preto e vermelho;1;01-predator-preto/02.jpg\n' +
    'Loja;Predator Elite FG;azul;1;02-predator-azul/01.jpg\n' +
    'Loja;Nike Superfly 11 IC;branco;1;03-superfly/01.png\n' +
    'Loja;Fantasma;roxo;1;04-nao-existe/01.jpg\n';
  const itens = ['01-predator-preto/01.jpg', '01-predator-preto/02.jpg', '01-predator-preto/03.webp', '02-predator-azul/01.jpg', '03-superfly/01.png', 'solta.jpg', 'LEIA-ME.txt', '05-sem-indice/02.jpg', '05-sem-indice/01.jpg']
    .map((caminho) => ({ caminho, tamanho: 1 }));
  const { produtos, avisos } = planejar('lote.zip', itens, csv, 'indice-galerias.csv');
  definirSlugs(produtos);
  const [preto, azul, superfly, semIndice] = produtos;
  assert.equal(produtos.length, 4);
  assert.equal(preto.nome, 'Adidas Predator Elite FG', 'maiúsculas arrumadas e marca na frente');
  assert.equal(preto.cor, 'Preto e vermelho');
  assert.deepEqual(preto.fotos.map((f) => f.caminho), ['01-predator-preto/02.jpg', '01-predator-preto/01.jpg', '01-predator-preto/03.webp']);
  assert.equal(preto.slug, 'campo-adidas-predator-elite-fg-preto-e-vermelho');
  assert.equal(azul.nome, preto.nome, 'mesmo nome de modelo: cores agrupadas na loja');
  assert.equal(superfly.categoria, 'futsal');
  assert.equal(semIndice.nome, 'Sem Indice');
  assert.deepEqual(semIndice.fotos.map((f) => f.caminho), ['05-sem-indice/01.jpg', '05-sem-indice/02.jpg']);
  assert.deepEqual(semIndice.avisos, ['Informe a cor.']);
  assert.ok(avisos.some((a) => /04-nao-existe/.test(a)));
  assert.ok(avisos.some((a) => /fora de pasta/.test(a)));

  // Mesmo modelo + cor em duas pastas: o segundo recebe outro identificador e fica marcado.
  const dup = planejar('b.zip', [{ caminho: 'a/01.jpg' }, { caminho: 'b/01.jpg' }], 'titulo;cor;arquivo\nX FG;azul;a/01.jpg\nX FG;azul;b/01.jpg', 'i.csv').produtos;
  definirSlugs(dup);
  assert.deepEqual(dup.map((p) => [p.slug, p.repetido]), [['campo-x-fg-azul', false], ['campo-x-fg-azul-2', true]]);
});

test('categoria, marca e nome deduzidos do título', () => {
  assert.equal(categoriaDe('Nike Phantom GX Academy TF'), 'society');
  assert.equal(categoriaDe("Adidas F50 'Lamine Yamal' SG"), 'trava-mista');
  assert.equal(categoriaDe('Predator League FG-MG'), 'campo');
  // Tipo de produto pelo começo do nome vem antes da sigla da trava (bola de futsal não é chuteira de futsal).
  assert.equal(categoriaDe('Bola Penalty Max 500 Futsal'), 'bola-futsal');
  assert.equal(categoriaDe('Bola de Futebol Society Nike'), 'bola-society');
  assert.equal(categoriaDe('Bola Adidas Trionda Pro'), 'bola-campo');
  assert.equal(categoriaDe('Luva de Goleiro Poker Bolt'), 'luvas-goleiro');
  assert.equal(categoriaDe('Camisa Brasil Torcedor 2026'), 'camisas');
  assert.equal(categoriaDe('Bolsa porta-chuteiras Puma'), 'bolsas-mochilas');
  assert.equal(categoriaDe('Caneleira personalizada'), 'acessorios');
  assert.equal(categoriaDe('Kit de meia antiderrapante'), 'acessorios');
  assert.equal(categoriaDe('Nike Phantom Luna Elite FG'), 'campo');
  assert.equal(marcaDe('Hypervenom Phantom RGN'), 'Nike');
  assert.equal(marcaDe('Jude Bellingham x adidas Predator'), 'Adidas');
  assert.equal(marcaDe('Chuteira genérica'), '');
  assert.equal(arrumarNome('MERCURIAL VAPOR 16 ELITE FG', 'Nike'), 'Nike Mercurial Vapor 16 Elite FG');
  assert.deepEqual(lerCsv('a;"b;c"\n1;"2 ""x"""'), [['a', 'b;c'], ['1', '2 "x"']]);
});

const db = new PGlite();
const ids = { estoque: randomUUID(), marketing: randomUUID() };
before(async () => {
  await db.exec("create role anon; create role authenticated; create schema auth; create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;");
  const dir = new URL('../db/migrations/', import.meta.url);
  for (const nome of (await readdir(dir)).filter((s) => s.endsWith('.sql')).sort()) await db.exec(await readFile(new URL(nome, dir), 'utf8'));
  await db.exec(await readFile(new URL('026_importar_produtos.sql', dir), 'utf8'));  // pode repetir
  await db.query("INSERT INTO sports.admins (subject_id, role) VALUES ($1, 'estoque'), ($2, 'marketing')", [ids.estoque, ids.marketing]);
  await db.exec("INSERT INTO sports.categories (slug, name) VALUES ('campo', 'Campo') ON CONFLICT (slug) DO NOTHING; INSERT INTO sports.brands (slug, name) VALUES ('adidas', 'Adidas') ON CONFLICT DO NOTHING;");
});
after(() => db.close());

const importar = (who = ids.estoque) => async (acao, dados) => {
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [who]);
  await db.exec('set role authenticated');
  try { return (await db.query('select public.sc_importar_produtos($1, $2::jsonb) r', [acao, JSON.stringify(dados)])).rows[0].r; }
  finally { await db.exec('reset role'); }
};
const produto = (slug, extra = {}) => ({
  slug, nome: 'Adidas Predator Elite FG', marca: 'adidas', categoria: 'campo', cor: 'Preto e vermelho', preco_centavos: '14990',
  fotos: [{ chave: `fotos/${slug}/2026-12-07-a1.jpg`, descricao: 'Capa' }, { chave: `fotos/${slug}/2026-12-07-b2.png`, descricao: 'Lado' }], ...extra,
});

test('sc_importar_produtos cria rascunho com 32–46, marca, fotos em ordem e agrupamento por modelo', async () => {
  const imp = importar();
  const r = await imp('criar', produto('campo-predator-preto'));
  assert.equal(r.modelo, 'campo-adidas-predator-elite-fg');
  await imp('criar', produto('campo-predator-azul', { cor: 'Azul', marca: 'Marca Nova', fotos: [{ chave: 'fotos/campo-predator-azul/01.webp', descricao: 'Capa' }] }));
  const { rows: [p] } = await db.query(`SELECT p.published_at, b.slug marca, p.model_key,
      (SELECT count(*)::int FROM sports.variants v WHERE v.product_id = p.id AND v.unlimited_stock AND v.price_cents = 14990) skus,
      (SELECT string_agg(v.size_label, ',' ORDER BY v.size_label::int) FROM sports.variants v WHERE v.product_id = p.id) tamanhos,
      (SELECT array_agg(i.storage_key ORDER BY i.position) FROM sports.product_images i WHERE i.product_id = p.id) fotos
    FROM sports.products p LEFT JOIN sports.brands b ON b.id = p.brand_id WHERE p.slug = 'campo-predator-preto'`);
  assert.equal(p.published_at, null, 'rascunho');
  assert.equal(p.marca, 'adidas', 'marca existente reaproveitada');
  assert.equal(p.skus, 15);
  assert.equal(p.tamanhos, Array.from({ length: 15 }, (_, i) => 32 + i).join(','));
  assert.deepEqual(p.fotos, ['fotos/campo-predator-preto/2026-12-07-a1.jpg', 'fotos/campo-predator-preto/2026-12-07-b2.png']);
  const { rows } = await db.query("SELECT slug, model_key FROM sports.products WHERE slug LIKE 'campo-predator-%' ORDER BY slug");
  assert.equal(rows[0].model_key, rows[1].model_key, 'as duas cores no mesmo modelo');
  assert.equal((await db.query("SELECT count(*)::int n FROM sports.brands WHERE slug = 'marca-nova'")).rows[0].n, 1);

  assert.deepEqual(await imp('verificar', { slugs: ['campo-predator-azul', 'nao-existe'] }), ['campo-predator-azul']);
  await assert.rejects(imp('criar', produto('campo-predator-preto')), /Já existe/);
  await assert.rejects(imp('criar', produto('outro', { fotos: [{ chave: 'fotos/campo-predator-preto/x.jpg', descricao: 'a' }] })), /Foto inválida/);
  await assert.rejects(imp('criar', produto('outro', { fotos: [] })), /1 a 16 fotos/);
  await assert.rejects(imp('criar', produto('outro', { preco_centavos: '0' })), /Preço inválido/);
  await assert.rejects(imp('criar', produto('outro', { categoria: 'nao-existe' })), /Categoria/);
  await assert.rejects(imp('criar', produto('Outro Slug')), /Identificador/);
  await assert.rejects(importar(ids.marketing)('verificar', { slugs: [] }), (e) => e.code === '42501');
  const audit = await db.query("SELECT entity_id FROM sports.admin_audit WHERE action = 'produto_importado' ORDER BY id");
  assert.deepEqual(audit.rows.map((a) => a.entity_id), ['campo-predator-preto', 'campo-predator-azul']);
});
