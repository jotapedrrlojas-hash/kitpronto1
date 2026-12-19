import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import http from 'node:http';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';
import { createStorefront } from '../server/storefront.mjs';

test('home shows a photo on the kits tile even when recent products are all from another category', async () => {
  const db = new PGlite();
  await db.exec('create role anon; create role authenticated;');
  const dir = new URL('../db/migrations/', import.meta.url);
  for (const n of ['001_base.sql', '002_catalogo.sql', '003_estoque_ilimitado.sql']) await db.exec(await readFile(new URL(n, dir), 'utf8'));
  const cats = [['complementos', 'Complementos', 20], ['kits-escolares', 'Kits escolares', 1]];
  for (const [slug, name, count] of cats) {
    await db.query('insert into sports.categories(slug,name) values ($1,$2)', [slug, name]);
    for (let i = 0; i < count; i++) {
      const p = `${slug}-modelo-${i}`;
      // Os kits são mais antigos: "recentes" só traz complementos.
      const age = slug === 'complementos' ? '1 hour' : '10 days';
      await db.query(`with pr as (insert into sports.products(category_id,slug,name,published_at,created_at)
        select id,$2,$2,now() - $3::interval,now() - $3::interval from sports.categories where slug=$1 returning id),
        v as (insert into sports.variants(product_id,sku,size_label,color_label,price_cents,unlimited_stock) select id,$2,'40','Preta',14900,true from pr)
        insert into sports.product_images(product_id,storage_key,alt_text,position) select id,$2||'.webp',$2,0 from pr`, [slug, p, age]);
    }
  }
  const app = express().use(createStorefront({ db, productMediaBaseUrl: 'https://midia.example.test/produtos/' }));
  const server = app.listen(0);
  try {
    const html = await (await fetch(`http://127.0.0.1:${server.address().port}/`)).text();
    const tiles = [...html.matchAll(/class="cat-media">(<img|<span class="placeholder")/g)].map((m) => m[1]);
    assert.deepEqual(tiles, ['<img']);
    for (const slug of ['kits-escolares']) assert.match(html, new RegExp(`src="/img/720/${slug}-modelo-0\\.webp"`));
  } finally { server.close(); await db.close(); }
});
