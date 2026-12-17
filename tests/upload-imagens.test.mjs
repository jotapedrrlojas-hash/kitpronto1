import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

// Simula o Storage do Supabase (storage.objects com RLS) para testar a regra de upload do painel.
test('panel image upload: active vitrine admins can upload to banners/, nobody else and no other folder', async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`create role anon; create role authenticated; create schema auth;
    create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create schema storage; create table storage.objects (bucket_id text, name text); alter table storage.objects enable row level security;
    grant usage on schema storage to authenticated; grant insert, select on storage.objects to authenticated;
    create function storage.foldername(name text) returns text[] language sql as $$ select string_to_array(name, '/') $$;`);
  const dir = new URL('../db/migrations/', import.meta.url);
  for (const n of (await readdir(dir)).filter((s) => s.endsWith('.sql')).sort()) await db.exec(await readFile(new URL(n, dir), 'utf8'));
  const admin = randomUUID(), marketing = randomUUID(), estoque = randomUUID(), inativo = randomUUID();
  await db.query("insert into sports.admins (subject_id, role) values ($1, 'superadmin'), ($2, 'marketing'), ($3, 'estoque')", [admin, marketing, estoque]);
  await db.query("insert into sports.admins (subject_id, role, active) values ($1, 'superadmin', false)", [inativo]);
  const envia = async (who, name) => {
    await db.exec('reset role');
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [who]);
    await db.exec('set role authenticated');
    try { await db.query("insert into storage.objects values ('produtos', $1)", [name]); return true; }
    catch { return false; } finally { await db.exec('reset role'); }
  };
  assert.equal(await envia(admin, 'banners/capa.webp'), true);
  assert.equal(await envia(marketing, 'avaliacoes/foto.jpg'), true);
  assert.equal(await envia(admin, 'outra/capa.webp'), false);
  assert.equal(await envia(estoque, 'banners/capa.webp'), false);
  assert.equal(await envia(inativo, 'banners/capa.webp'), false);
  assert.equal(await envia(randomUUID(), 'banners/capa.webp'), false);
});

// Migração 045: extensão conferida no servidor por pasta, limite e tipos no bucket, e reversão.
test('migration 045: uploads checked by extension per folder, bucket limits set, and fully reversible', async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`create role anon; create role authenticated; create schema auth;
    create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create schema storage; create table storage.objects (bucket_id text, name text); alter table storage.objects enable row level security;
    create table storage.buckets (id text primary key, file_size_limit bigint, allowed_mime_types text[]);
    insert into storage.buckets values ('produtos', null, null), ('outro', null, null);
    grant usage on schema storage to authenticated; grant insert, select on storage.objects to authenticated;
    create function storage.foldername(name text) returns text[] language sql as $$ select string_to_array(name, '/') $$;`);
  const dir = new URL('../db/migrations/', import.meta.url);
  for (const n of (await readdir(dir)).filter((s) => s.endsWith('.sql')).sort()) await db.exec(await readFile(new URL(n, dir), 'utf8'));
  const admin = randomUUID();
  await db.query("insert into sports.admins (subject_id, role) values ($1, 'superadmin')", [admin]);
  const envia = async (name) => {
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [admin]);
    await db.exec('set role authenticated');
    try { await db.query("insert into storage.objects values ('produtos', $1)", [name]); return true; }
    catch { return false; } finally { await db.exec('reset role'); }
  };
  assert.equal(await envia('banners/capa.webp'), true);
  assert.equal(await envia('avaliacoes/foto.JPG'), true);
  assert.equal(await envia('fotos/chuteira-x/1.png'), true);
  assert.equal(await envia('clientes/video.mp4'), true);
  assert.equal(await envia('banners/pagina.html'), false);
  assert.equal(await envia('banners/icone.svg'), false);
  assert.equal(await envia('fotos/chuteira-x/script.js'), false);
  assert.equal(await envia('clientes/foto.png'), false);
  assert.equal(await envia('banners/semextensao'), false);
  const bucket = async (id) => (await db.query('select file_size_limit, allowed_mime_types from storage.buckets where id = $1', [id])).rows[0];
  assert.equal(Number((await bucket('produtos')).file_size_limit), 52428800);
  assert.ok((await bucket('produtos')).allowed_mime_types.includes('video/mp4'));
  assert.ok(!(await bucket('produtos')).allowed_mime_types.includes('image/svg+xml'));
  assert.equal((await bucket('outro')).file_size_limit, null);
  // Repetir a migração não muda nada; a reversão volta exatamente ao estado anterior.
  await db.exec(await readFile(new URL('045_upload_seguro.sql', dir), 'utf8'));
  await db.exec(await readFile(new URL('../db/reverter/045_upload_seguro_down.sql', import.meta.url), 'utf8'));
  assert.deepEqual(await bucket('produtos'), { file_size_limit: null, allowed_mime_types: null });
  assert.equal(await envia('banners/pagina.html'), true);
  assert.equal((await db.query("select to_regclass('sports.storage_bucket_backup') as t")).rows[0].t, null);
});
