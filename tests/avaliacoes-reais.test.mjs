import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { vitrineRepository, parsePedidoAvaliacao } from '../server/vitrine-data.mjs';
import { enviarPedidosAvaliacao } from '../server/avaliacoes-painel.mjs';
import { createAvaliacoesIA, diferencaPalavras, proporcaoAlterada, IaError } from '../server/avaliacoes-ia.mjs';
import { avaliacoesDoCsv, lerCsv } from '../admin-web/avaliacoes-csv.mjs';

async function setup(t) {
  const pg = new PGlite();
  t.after(() => pg.close());
  await pg.exec("create role anon; create role authenticated; create schema auth; create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;");
  const dir = new URL('../db/migrations/', import.meta.url);
  for (const n of (await readdir(dir)).filter((s) => s.endsWith('.sql')).sort()) await pg.exec(await readFile(new URL(n, dir), 'utf8'));
  const ids = { dono: randomUUID(), marketing: randomUUID(), atendimento: randomUUID() };
  await pg.query("insert into sports.admins (subject_id, role) values ($1, 'superadmin'), ($2, 'marketing'), ($3, 'atendimento')", [ids.dono, ids.marketing, ids.atendimento]);
  const rpc = async (who, acao, dados = {}) => {
    await pg.query("select set_config('request.jwt.claim.sub', $1, false)", [who]);
    try { return (await pg.query('select public.sc_avaliacao_extra($1, $2) r', [acao, JSON.stringify(dados)])).rows[0].r; }
    finally { await pg.query("select set_config('request.jwt.claim.sub', '', false)"); }
  };
  const db = pg;
  await pg.exec(`
    INSERT INTO sports.categories (name, slug) VALUES ('Campo A', 'campo-av') ON CONFLICT DO NOTHING;
    INSERT INTO sports.products (category_id, name, slug, published_at) SELECT id, 'Chuteira ' || x, 'av-' || x, now() FROM sports.categories, (VALUES ('a'), ('b'), ('c')) v(x) WHERE slug = 'campo-av';
    INSERT INTO sports.variants (product_id, sku, size_label, color_label, price_cents, active, unlimited_stock)
      SELECT id, slug || '-40', '40', 'Preta', 20000, true, true FROM sports.products WHERE slug LIKE 'av-%';
    INSERT INTO sports.coupons (code, kind, value) VALUES ('OBRIGADO10', 'percent', 10);`);
  const pedido = async (produtos, telefone = '11988887777') => {
    const { rows: [o] } = await pg.query("INSERT INTO sports.orders (status, subtotal_cents, shipping_cents) VALUES ('shipped', 20000, 0) RETURNING id, order_number");
    for (const p of produtos) {
      await pg.query(`INSERT INTO sports.order_items (order_id, variant_id, sku_snapshot, product_snapshot, size_snapshot, color_snapshot, quantity, unit_price_cents)
        SELECT $1, v.id, v.sku, p.name, '40', 'Preta', 1, 20000 FROM sports.variants v JOIN sports.products p ON p.id = v.product_id WHERE p.slug = $2`, [o.id, p]);
    }
    await pg.query(`INSERT INTO sports.order_private_details (order_id, buyer_name, buyer_email, buyer_phone, postal_code, street, street_number, neighborhood, city, state)
      VALUES ($1, 'Rafael Souza', 'r@x.test', $2, '01010000', 'Rua', '1', 'Centro', 'São Paulo', 'SP')`, [o.id, telefone]);
    return o;
  };
  return { pg, db, ids, rpc, pedido };
}

test('delivered order creates a single review link; customer reviews each product as verified and pending; coupon after any rating', async (t) => {
  const { pg, db, ids, rpc, pedido } = await setup(t);
  await rpc(ids.dono, 'salvar_config_pedidos', { ligado: true, dias: 2, modelo: 'pedido_avaliacao', cupom: 'OBRIGADO10' });
  const o = await pedido(['av-a', 'av-b']);
  await pg.query("UPDATE sports.orders SET status = 'delivered' WHERE id = $1", [o.id]);
  await pg.query("UPDATE sports.orders SET status = 'delivered' WHERE id = $1", [o.id]);
  const { rows: rr } = await pg.query("SELECT token, estado, enviar_em > now() + interval '1 day' AS depois FROM sports.review_requests WHERE order_id = $1", [o.id]);
  assert.equal(rr.length, 1);
  assert.equal(rr[0].estado, 'aguardando');
  assert.ok(rr[0].depois, 'sent only after the configured days');

  const vit = vitrineRepository(db, { log: () => {} });
  assert.equal(await vit.pedidoParaAvaliar(randomUUID()), null);
  const d = await vit.pedidoParaAvaliar(rr[0].token);
  assert.equal(d.nome, 'Rafael');
  assert.deepEqual(d.produtos.map((p) => [p.slug, p.avaliado]), [['av-a', false], ['av-b', false]]);

  const form = parsePedidoAvaliacao({ nome: 'Rafael S.', aceite: 'on', nota_av_a: '', 'nota_av-a': '2', 'comentario_av-a': 'Apertou um pouco no peito do pé.' }, ['av-a', 'av-b']);
  assert.deepEqual(form.errors, []);
  assert.equal(form.itens.length, 1, 'products left blank are skipped');
  const r = await vit.avaliarPedido(rr[0].token, form.nome, form.itens);
  assert.deepEqual(r, { ok: true, avaliadas: 1, cupom: 'OBRIGADO10' }, 'coupon even with a low rating');
  const { rows: [rev] } = await pg.query("SELECT status, verified_purchase, incentivada, canal FROM sports.product_reviews WHERE order_id = $1", [o.id]);
  assert.deepEqual(rev, { status: 'pending', verified_purchase: true, incentivada: true, canal: 'site' });
  assert.equal((await vit.avaliarPedido(rr[0].token, 'Rafael S.', form.itens)).error, 'nada', 'no duplicate review for the same product');
  const depois = await vit.pedidoParaAvaliar(rr[0].token);
  assert.equal(depois.respondido, true);
  assert.equal(depois.cupom, 'OBRIGADO10');

  assert.deepEqual(parsePedidoAvaliacao({ nome: 'R', 'nota_av-a': '9', 'comentario_av-a': 'curto' }, ['av-a']).errors.length, 3);
  const pedidos = await rpc(ids.atendimento, 'pedidos');
  assert.equal(pedidos[0].numero, o.order_number);
  await assert.rejects(rpc(ids.marketing, 'pedidos'), /permission|privilege/i, 'marketing does not see customer phone numbers');
  await assert.rejects(rpc(ids.atendimento, 'salvar_config_pedidos', { ligado: false }), /permission|privilege/i);
  await assert.rejects(rpc(ids.dono, 'salvar_config_pedidos', { cupom: 'NAOEXISTE' }), /Cupom/);
});

test('WhatsApp sender: only due requests, claims each one once, records missing phone and Meta errors', async (t) => {
  const { pg, db, ids, rpc, pedido } = await setup(t);
  await rpc(ids.dono, 'salvar_config_pedidos', { ligado: true, dias: 0, modelo: 'pedido_avaliacao' });
  const ok = await pedido(['av-a']), semTel = await pedido(['av-b'], '123'), falha = await pedido(['av-c'], '21977776666');
  for (const o of [ok, semTel, falha]) await pg.query("UPDATE sports.orders SET status = 'delivered' WHERE id = $1", [o.id]);
  await pg.query("UPDATE sports.review_requests SET enviar_em = now() - interval '1 minute'");
  const enviados = [];
  const whatsapp = { sendTemplate: async (m) => { if (m.to === '+5521977776666') throw Object.assign(Error('x'), { code: 'meta_131026' }); enviados.push(m); return { messageId: 'w1' }; } };
  const r = await enviarPedidosAvaliacao({ db, whatsapp, origem: 'https://loja.test', log: () => {} });
  assert.deepEqual(r, { enviados: 1, falhas: 1, sem_telefone: 1, desligado: false });
  assert.equal(enviados[0].name, 'pedido_avaliacao');
  assert.equal(enviados[0].params[0], 'Rafael');
  assert.match(enviados[0].params[1], /^https:\/\/loja\.test\/avaliar\/[0-9a-f-]{36}$/);
  const { rows } = await pg.query('SELECT estado, motivo FROM sports.review_requests ORDER BY estado');
  assert.deepEqual(rows.map((x) => x.estado + ':' + (x.motivo ?? '')), ['enviado:', 'falhou:meta_131026', 'sem_telefone:']);
  assert.equal((await enviarPedidosAvaliacao({ db, whatsapp, origem: 'https://loja.test' })).enviados, 0, 'second run sends nothing');
  await rpc(ids.dono, 'salvar_config_pedidos', { ligado: false });
  assert.equal((await enviarPedidosAvaliacao({ db, whatsapp, origem: 'https://loja.test' })).desligado, true);
});

test('panel: CSV batch with channel, highlight order on the store, store reply, extra products without the badge, spelling fix keeps the original', async (t) => {
  const { pg, db, ids, rpc } = await setup(t);
  const itens = [
    { produto: 'av-a', nome: 'Carlos M.', nota: 5, comentario: 'Chuteira muito confortavel, recomendo.', data: '2026-11-01', canal: 'whatsapp' },
    { produto: 'av-a', nome: 'Bruno', nota: 4, comentario: 'Boa aderência no gramado sintético.', canal: 'instagram' },
  ];
  await assert.rejects(rpc(ids.marketing, 'importar', { autorizacao: 'curta', itens }), /autorização/);
  await assert.rejects(rpc(ids.marketing, 'importar', { autorizacao: 'Autorizaram por WhatsApp em 06/12/2026', status: 'approved', itens: [{ ...itens[0], produto: 'nao-existe' }] }), /Linha 1/);
  assert.equal((await rpc(ids.marketing, 'importar', { autorizacao: 'Autorizaram por WhatsApp em 06/12/2026', status: 'approved', itens })).importadas, 2);
  const { rows: revs } = await pg.query("SELECT id, public_name, canal, verified_purchase, source FROM sports.product_reviews ORDER BY reviewed_at");
  assert.deepEqual(revs.map((r) => [r.canal, r.verified_purchase, r.source]), [['whatsapp', false, 'importacao'], ['instagram', false, 'importacao']]);
  const carlos = revs.find((r) => r.public_name === 'Carlos M.').id;

  const vit = vitrineRepository(db, { log: () => {} });
  assert.equal((await vit.reviews('av-a')).items[0].public_name, 'Bruno', 'newest first without highlight');
  await rpc(ids.marketing, 'destacar', { id: carlos, destaque: true, posicao: 1 });
  await rpc(ids.marketing, 'responder', { id: carlos, resposta: 'Obrigado, Carlos!' });
  let lista = (await vit.reviews('av-a')).items;
  assert.equal(lista[0].public_name, 'Carlos M.', 'highlighted first');
  assert.equal(lista[0].resposta_loja, 'Obrigado, Carlos!');
  assert.equal(lista[0].canal, 'whatsapp');

  await rpc(ids.marketing, 'vincular', { id: carlos, produtos: ['av-b', 'av-a'] });
  lista = (await vit.reviews('av-b')).items;
  assert.equal(lista.length, 1);
  assert.equal(lista[0].verified_purchase, false);
  await assert.rejects(rpc(ids.marketing, 'vincular', { id: carlos, produtos: ['sumiu'] }), /não existe/);

  await rpc(ids.atendimento, 'corrigir', { id: carlos, comentario: 'Chuteira muito confortável, recomendo.' });
  let x = (await rpc(ids.dono, 'extras', { ids: [carlos] }))[carlos];
  assert.equal(x.texto_original, 'Chuteira muito confortavel, recomendo.');
  assert.deepEqual(x.vinculos.map((v) => v.slug), ['av-b']);
  await rpc(ids.atendimento, 'desfazer_correcao', { id: carlos });
  x = (await rpc(ids.dono, 'extras', { ids: [carlos] }))[carlos];
  assert.equal(x.texto_original, null);
  assert.equal((await pg.query('SELECT comment FROM sports.product_reviews WHERE id = $1', [carlos])).rows[0].comment, 'Chuteira muito confortavel, recomendo.');
  const { rows: aud } = await pg.query("SELECT action FROM sports.admin_audit WHERE action LIKE 'avaliacao.%' ORDER BY id");
  assert.ok(aud.some((a) => a.action === 'avaliacao.importar_lote.approved') && aud.some((a) => a.action === 'avaliacao.corrigir'));
});

test('migration 052 reverts cleanly and the store keeps working', async (t) => {
  const { pg, db } = await setup(t);
  await pg.exec(await readFile(new URL('../db/reverter/052_avaliacoes_reais_down.sql', import.meta.url), 'utf8'));
  const { rows } = await pg.query("SELECT to_regprocedure('public.sc_avaliacao_extra(text,jsonb)') IS NULL AS a, to_regclass('sports.review_requests') IS NULL AS b");
  assert.deepEqual(rows[0], { a: true, b: true });
  await pg.query("INSERT INTO sports.product_reviews (product_id, public_name, rating, comment, status) SELECT id, 'Ana', 5, 'Muito boa chuteira mesmo.', 'approved' FROM sports.products WHERE slug = 'av-a'");
  const r = await vitrineRepository(db, { log: () => {} }).reviews('av-a');
  assert.equal(r.count, 1);
});

test('CSV import: semicolon or comma, quotes, Brazilian dates, channel names and per-line errors', () => {
  assert.deepEqual(lerCsv('a;b\r\n"x;1";"diz ""oi""\nlinha 2"\r\n'), [['a', 'b'], ['x;1', 'diz "oi"\nlinha 2']]);
  const ok = avaliacoesDoCsv('﻿Produto,Nome,Nota,Comentário,Data,Canal\nav-a,Ana,5,"Ótima, veio certinha.",02/12/2026,Instagram\n', { hoje: '2026-12-17' });
  assert.deepEqual(ok, { itens: [{ produto: 'av-a', nome: 'Ana', nota: 5, comentario: 'Ótima, veio certinha.', titulo: '', data: '2026-12-02', canal: 'instagram' }], erros: [] });
  const ruim = avaliacoesDoCsv('produto;nome;nota;comentario;data;canal\nAV A;A;7;curto;31/12/2026;fax\n', { hoje: '2026-12-17' });
  assert.equal(ruim.itens.length, 0);
  assert.match(ruim.erros[0], /^Linha 2: .*identificador.*nota.*nome.*comentário.*futuro.*canal/);
  assert.match(avaliacoesDoCsv('nome;nota\nA;5').erros[0], /produto, comentario/);
});

test('AI: spelling fix only, with before/after, server-side fallback on, and rejects rewrites that change the meaning', async () => {
  assert.deepEqual(diferencaPalavras('muito confortavel', 'muito confortável'), [{ tipo: 'igual', texto: 'muito ' }, { tipo: 'removido', texto: 'confortavel' }, { tipo: 'adicionado', texto: 'confortável' }]);
  assert.equal(proporcaoAlterada('Chuteira muito confortavel', 'Chuteira muito confortável'), 0, 'accents do not count');
  assert.ok(proporcaoAlterada('apertou no pé, não gostei', 'Produto excelente, superou as expectativas') > 0.5);

  const pedidos = [];
  const resposta = (json) => ({ stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: JSON.stringify(json) }] });
  let proxima;
  const client = { beta: { messages: { create: async (p) => { pedidos.push(p); return proxima; } } } };
  const ia = createAvaliacoesIA({ client, model: 'claude-opus-5-5' });
  proxima = resposta({ titulo: '', comentario: 'Chuteira muito confortável, recomendo.' });
  const c = await ia.corrigir({ comentario: 'chuteira muito confortavel recomendo' });
  assert.equal(c.mudou, true);
  assert.equal(pedidos[0].model, 'claude-opus-5-5');
  assert.equal(pedidos[0].fallbacks, 'default');
  assert.deepEqual(pedidos[0].betas, ['server-side-fallback-2026-07-01']);
  assert.equal(pedidos[0].output_config.format.type, 'json_schema');
  assert.match(pedidos[0].system, /nunca inventa/);

  proxima = resposta({ titulo: '', comentario: 'Produto excelente, chegou rápido e superou todas as expectativas!' });
  await assert.rejects(ia.corrigir({ comentario: 'apertou no pé e a sola descolou' }), (e) => e instanceof IaError && e.code === 'mudou_demais');
  proxima = { stop_reason: 'refusal', content: [] };
  await assert.rejects(ia.resposta({ nota: 1, comentario: 'x' }), (e) => e.code === 'recusado');
  proxima = resposta({ mensagens: [{ nome: 'Lu', texto: 'chegou certinha', nota: 0 }, { nome: '', texto: '  ', nota: 5 }], observacao: '' });
  const p = await ia.lerPrint({ imagem: 'AAAA', tipo: 'image/jpeg' });
  assert.deepEqual(p.mensagens, [{ nome: 'Lu', texto: 'chegou certinha', nota: null }]);
  assert.equal(pedidos.at(-1).messages[0].content[0].type, 'image');
});
