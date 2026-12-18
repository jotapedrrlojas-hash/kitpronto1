import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { randomUUID, randomBytes, createECDH, createHmac, createDecipheriv, createPublicKey, verify } from 'node:crypto';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';
import { vapidConfig, generateVapidKeys, createWebPush, parseSubscription, encryptPayload, vapidJwt } from '../server/web-push.mjs';
import { createNotificacoesPainel, tiposDoPerfil, TIPOS } from '../server/notificacoes-painel.mjs';

// ------------------------------------------------------------------ navegador simulado (receptor RFC 8291)
/** Aparelho falso: par ECDH + segredo de autenticação, como o navegador gera em pushManager.subscribe(). */
function aparelho(nome) {
  const ecdh = createECDH('prime256v1'); ecdh.generateKeys();
  const auth = randomBytes(16);
  return { ecdh, auth, json: { endpoint: 'https://fcm.googleapis.com/fcm/send/' + nome, keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } } };
}
/** Decifra como o navegador (HKDF feito à mão com HMAC, independente do código do servidor). */
function decifrar(body, { ecdh, auth }) {
  const salt = body.subarray(0, 16), idlen = body[20], asPublic = body.subarray(21, 21 + idlen), dados = body.subarray(21 + idlen);
  assert.equal(body.readUInt32BE(16), 4096);
  const hmac = (k, ...partes) => createHmac('sha256', k).update(Buffer.concat(partes)).digest();
  const prkKey = hmac(auth, ecdh.computeSecret(asPublic));
  const ikm = hmac(prkKey, Buffer.from('WebPush: info\0'), ecdh.getPublicKey(), asPublic, Buffer.from([1]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0'), Buffer.from([1])).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0'), Buffer.from([1])).subarray(0, 12);
  const d = createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(dados.subarray(-16));
  const claro = Buffer.concat([d.update(dados.subarray(0, -16)), d.final()]);
  assert.equal(claro.at(-1), 2, 'delimitador do último registro');
  return JSON.parse(claro.subarray(0, -1).toString());
}

const chaves = generateVapidKeys();
const vapid = vapidConfig({ VAPID_PUBLIC_KEY: chaves.publicKey, VAPID_PRIVATE_KEY: chaves.privateKey, VAPID_SUBJECT: 'mailto:loja@example.test' });

test('web push: VAPID keys, JWT ES256 and RFC 8291 encryption the browser can read', () => {
  assert.equal(vapidConfig({}), null);
  assert.match(vapidConfig({ VAPID_PUBLIC_KEY: chaves.publicKey }).error, /VAPID_PRIVATE_KEY/);
  assert.match(vapidConfig({ VAPID_PUBLIC_KEY: chaves.publicKey, VAPID_PRIVATE_KEY: chaves.privateKey, VAPID_SUBJECT: 'loja' }).error, /mailto/);
  assert.match(vapidConfig({ VAPID_PUBLIC_KEY: chaves.publicKey, VAPID_PRIVATE_KEY: generateVapidKeys().privateKey, VAPID_SUBJECT: 'mailto:a@b.co' }).error, /par/);
  assert.equal(vapid.publicKey, chaves.publicKey);

  const jwt = vapidJwt(vapid, 'https://fcm.googleapis.com', 1_800_000_000);
  const [h, c, s] = jwt.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(c, 'base64url')), { aud: 'https://fcm.googleapis.com', exp: 1_800_000_000 + 12 * 3600, sub: 'mailto:loja@example.test' });
  const pub = Buffer.from(chaves.publicKey, 'base64url');
  const chavePublica = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') }, format: 'jwk' });
  assert.ok(verify('sha256', Buffer.from(h + '.' + c), { key: chavePublica, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')));

  const a = aparelho('x');
  const sub = parseSubscription(a.json);
  const corpo = encryptPayload(sub, JSON.stringify({ titulo: 'Olá ⚽', corpo: 'R$ 1,00' }));
  assert.deepEqual(decifrar(corpo, a), { titulo: 'Olá ⚽', corpo: 'R$ 1,00' });
  assert.throws(() => encryptPayload(sub, 'x'.repeat(4000)), /grande/);
});

test('web push: only real push services are accepted as endpoints (no requests to internal addresses)', () => {
  const a = aparelho('y').json;
  assert.ok(parseSubscription(a));
  assert.ok(parseSubscription({ ...a, endpoint: 'https://web.push.apple.com/QGx' }));
  assert.ok(parseSubscription({ ...a, endpoint: 'https://updates.push.services.mozilla.com/wpush/v2/abc' }));
  for (const endpoint of ['http://fcm.googleapis.com/fcm/send/x', 'https://127.0.0.1/x', 'https://fcm.googleapis.com.evil.test/x', 'https://evil.test/fcm.googleapis.com',
    'https://fcm.googleapis.com:8443/x', 'https://user:pw@fcm.googleapis.com/x']) assert.equal(parseSubscription({ ...a, endpoint }), null, endpoint);
  assert.equal(parseSubscription({ ...a, keys: { ...a.keys, p256dh: 'A'.repeat(87) } }), null, 'not a P-256 point');
  assert.equal(parseSubscription({ ...a, keys: { ...a.keys, auth: 'curto' } }), null);
  assert.equal(parseSubscription(null), null);
});

// ------------------------------------------------------------------ servidor com banco real (PGlite)
const db = new PGlite();
const ids = { a: randomUUID(), b: randomUUID(), mkt: randomUUID(), off: randomUUID() };
const tokens = { 'tok-a': ids.a, 'tok-b': ids.b, 'tok-mkt': ids.mkt, 'tok-off': ids.off };
const aparelhos = { a: aparelho('admin-a'), b: aparelho('admin-b'), mkt: aparelho('marketing'), off: aparelho('inativo') };
const recebidos = []; // { endpoint, headers, msg }
const respostas = new Map(); // endpoint → status HTTP do serviço de push
const fakePush = async (url, options) => {
  const dev = Object.values(aparelhos).find((d) => d.json.endpoint === url);
  recebidos.push({ endpoint: url, headers: options.headers, msg: dev ? decifrar(Buffer.from(options.body), dev) : null });
  return { status: respostas.get(url) ?? 201 };
};
let agora = new Date('2026-12-13T18:00:00Z'); // 15h em São Paulo
const logs = [];
const notif = createNotificacoesPainel({ db, push: createWebPush({ vapid, fetchImpl: fakePush }), verifyToken: async (t) => tokens[t] ?? null,
  allowedOrigins: ['https://painel.example.test'], cronSecret: 's'.repeat(32), now: () => agora, log: (...a) => logs.push(a) });
let server, base;

before(async () => {
  await db.exec("create role anon; create role authenticated; create schema auth; create function auth.uid() returns uuid language sql as $$select null::uuid$$;");
  for (const f of (await readdir(new URL('../db/migrations/', import.meta.url))).filter((n) => n.endsWith('.sql')).sort()) {
    await db.exec(await readFile(new URL('../db/migrations/' + f, import.meta.url), 'utf8'));
  }
  await db.exec(await readFile(new URL('../db/migrations/039_notificacoes_push.sql', import.meta.url), 'utf8')); // pode repetir
  await db.query(`INSERT INTO sports.admins (subject_id, role, active) VALUES ($1, 'superadmin', true), ($2, 'store_admin', true), ($3, 'marketing', true), ($4, 'gerente', false)`,
    [ids.a, ids.b, ids.mkt, ids.off]);
  const app = express().use(notif.router);
  await new Promise((ok) => { server = app.listen(0, '127.0.0.1', ok); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server?.close(); await db.close(); });

const call = async (path, { token = 'tok-a', body, headers = {} } = {}) => {
  const r = await fetch(base + '/api/painel/notificacoes' + path, { method: body ? 'POST' : 'GET',
    headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => null), headers: r.headers };
};

test('permissions: session required, inactive admins refused, each profile sees only its types', async () => {
  assert.equal((await call('/estado', { token: null })).status, 401);
  assert.equal((await call('/estado', { token: 'tok-falso' })).status, 401);
  assert.equal((await call('/estado', { token: 'tok-off' })).status, 403);
  assert.equal((await call('/estado', { headers: { Origin: 'https://evil.test' } })).status, 403);
  const cors = await call('/estado', { headers: { Origin: 'https://painel.example.test' } });
  assert.equal(cors.headers.get('access-control-allow-origin'), 'https://painel.example.test');
  const e = (await call('/estado')).json;
  assert.equal(e.configurado, true);
  assert.equal(e.migracao, true);
  assert.equal(e.chavePublica, chaves.publicKey);
  assert.deepEqual(e.tipos.map((t) => t.id), Object.keys(TIPOS));
  assert.deepEqual((await call('/estado', { token: 'tok-mkt' })).json.tipos.map((t) => t.id), ['lead', 'avaliacao', 'trafego']);
  assert.deepEqual(tiposDoPerfil('estoque'), []);
  assert.deepEqual(tiposDoPerfil('atendimento'), ['venda', 'pagamento', 'revisao', 'lead', 'avaliacao']);
});

test('subscribe: validates the subscription, stores per admin, keeps one row per device and filters types by profile', async () => {
  assert.equal((await call('/inscrever', { body: { inscricao: { ...aparelhos.a.json, endpoint: 'https://127.0.0.1/x' } } })).status, 400);
  const r = await call('/inscrever', { body: { inscricao: aparelhos.a.json, aparelho: 'Android · Chrome <b>' } });
  assert.equal(r.status, 201);
  assert.deepEqual(r.json.tipos, Object.keys(TIPOS), 'no choice = everything the profile can receive');
  assert.equal(r.json.aparelho, 'Android · Chrome b');
  assert.equal((await call('/inscrever', { body: { inscricao: aparelhos.a.json } })).status, 200, 'same device again = update');
  assert.equal((await call('/inscrever', { token: 'tok-b', body: { inscricao: aparelhos.b.json, tipos: ['venda', 'resumo', 'inventado'] } })).json.tipos.join(), 'venda,resumo');
  const m = await call('/inscrever', { token: 'tok-mkt', body: { inscricao: aparelhos.mkt.json, tipos: ['venda', 'lead'] } });
  assert.deepEqual(m.json.tipos, ['lead'], 'marketing cannot pick sales');
  await db.query("INSERT INTO sports.push_inscricoes (admin_id, endpoint, p256dh, auth, tipos) VALUES ($1, $2, $3, $4, '{venda,pagamento,lead}')",
    [ids.off, aparelhos.off.json.endpoint, aparelhos.off.json.keys.p256dh, aparelhos.off.json.keys.auth]);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM sports.push_inscricoes')).rows[0].n, 4);
  const est = (await call('/estado', { token: 'tok-b' })).json;
  assert.equal(est.aparelhos.length, 1, 'each admin only sees their own devices');
  assert.equal((await db.query("SELECT count(*)::int AS n FROM sports.admin_audit WHERE action = 'notificacoes.ativar'")).rows[0].n, 3);

  // Preferências: só tipos do perfil e só o próprio aparelho.
  assert.equal((await call('/preferencias', { body: { endpoint: aparelhos.a.json.endpoint, tipos: ['venda', 'pagamento', 'revisao', 'lead', 'resumo'] } })).status, 200);
  assert.equal((await call('/preferencias', { token: 'tok-b', body: { endpoint: aparelhos.a.json.endpoint, tipos: ['venda'] } })).status, 404);
  assert.equal((await call('/preferencias', { body: { endpoint: aparelhos.a.json.endpoint } })).status, 400);
});

test('"Enviar teste": encrypted, VAPID-signed push only to the device that asked', async () => {
  recebidos.length = 0;
  const r = await call('/teste', { body: { endpoint: aparelhos.a.json.endpoint } });
  assert.equal(r.status, 200);
  assert.equal(r.json.enviados, 1);
  assert.equal(recebidos.length, 1);
  const [p] = recebidos;
  assert.equal(p.endpoint, aparelhos.a.json.endpoint);
  assert.match(p.headers.Authorization, new RegExp(`^vapid t=[\\w-]+\\.[\\w-]+\\.[\\w-]+, k=${chaves.publicKey}$`));
  assert.equal(p.headers['Content-Encoding'], 'aes128gcm');
  assert.equal(p.headers.TTL, String(24 * 3600));
  assert.equal(p.msg.titulo, '✅ Notificações ativadas');
  assert.equal(p.msg.url, '#/notificacoes');
  assert.equal((await call('/teste', { token: 'tok-mkt', body: { resumo: 'tarde' } })).status, 403, 'marketing does not get revenue summaries');
  assert.equal((await call('/teste', { body: { resumo: 'madrugada' } })).status, 400);
});

async function pedidoPago({ total = 34990, pagoEm, numero = null, pix = true, produto = 'Chuteira Campo Teste', tam = '41' }) {
  const { rows: [o] } = await db.query('INSERT INTO sports.orders (status, subtotal_cents, shipping_cents, created_at) VALUES ($1, $2, 0, $3) RETURNING id, order_number::text AS numero',
    [pagoEm ? 'confirmed' : 'awaiting_payment', total, pagoEm ?? agora.toISOString()]);
  const { rows: [v] } = await db.query('SELECT id FROM sports.variants WHERE sku = $1', ['SKU-' + tam]);
  await db.query(`INSERT INTO sports.order_items (order_id, variant_id, sku_snapshot, product_snapshot, size_snapshot, color_snapshot, quantity, unit_price_cents)
    VALUES ($1, $2, $3, $4, $5, 'Preta', 1, $6)`, [o.id, v.id, 'SKU-' + tam, produto, tam, total]);
  await db.query(`INSERT INTO sports.payments (order_id, provider, provider_charge_id, idempotency_key, amount_cents, status, expires_at, paid_at, pix_code)
    VALUES ($1, 'mercadopago', $2, $3, $4, $5, $6, $7, $8)`,
  [o.id, 'ch-' + o.numero, randomUUID(), total, pagoEm ? 'paid' : 'pending', new Date(agora.getTime() + 30 * 60_000).toISOString(), pagoEm ?? null, pix ? '000201PIX' : null]);
  return { ...o, numero: numero ?? o.numero };
}

test('events: paid sale reaches every admin who wants it, once; dead devices are removed; failures never throw', async () => {
  await db.exec(`INSERT INTO sports.categories (slug, name) VALUES ('campo', 'Campo');
    INSERT INTO sports.products (category_id, slug, name) SELECT id, 'chuteira-campo-teste', 'Chuteira Campo Teste' FROM sports.categories WHERE slug = 'campo';
    INSERT INTO sports.variants (product_id, sku, size_label, color_label, price_cents) SELECT id, 'SKU-41', '41', 'Preta', 34990 FROM sports.products WHERE slug = 'chuteira-campo-teste';
    INSERT INTO sports.variants (product_id, sku, size_label, color_label, price_cents) SELECT id, 'SKU-42', '42', 'Preta', 34990 FROM sports.products WHERE slug = 'chuteira-campo-teste';`);
  const o = await pedidoPago({ pagoEm: '2026-12-13T14:00:00Z' });
  recebidos.length = 0;
  respostas.set(aparelhos.b.json.endpoint, 410); // o celular do admin B desinstalou o app
  const r = await notif.evento({ tipo: 'venda', orderId: o.id });
  assert.deepEqual(r, { enviados: 1, falhas: 0, removidas: 1 });
  assert.deepEqual(recebidos.map((x) => x.endpoint).sort(), [aparelhos.a.json.endpoint, aparelhos.b.json.endpoint].sort(), 'marketing and inactive admin get nothing');
  const msg = recebidos.find((x) => x.endpoint === aparelhos.a.json.endpoint).msg;
  assert.equal(msg.titulo, '💰 Venda paga · R$ 349,90');
  assert.equal(msg.corpo, `Pedido #${o.numero} · Pix\nChuteira Campo Teste (41)\nHoje: 1 venda · R$ 349,90`);
  assert.equal(msg.url, '#/pedidos');
  assert.equal(recebidos[0].headers.Urgency, 'high');
  assert.equal((await db.query('SELECT count(*)::int AS n FROM sports.push_inscricoes WHERE admin_id = $1', [ids.b])).rows[0].n, 0, '410 removes the subscription');
  assert.ok((await db.query('SELECT ultimo_envio_em FROM sports.push_inscricoes WHERE admin_id = $1', [ids.a])).rows[0].ultimo_envio_em);

  recebidos.length = 0;
  assert.deepEqual(await notif.evento({ tipo: 'venda', orderId: o.id }), { enviados: 0, falhas: 0, duplicado: true }, 'webhook repeated: no second push');
  assert.equal(recebidos.length, 0);
  const hist = (await call('/estado')).json.historico;
  assert.equal(hist[0].titulo, '💰 Venda paga · R$ 349,90');
  assert.equal(hist[0].enviados, 1);
  assert.equal((await call('/estado', { token: 'tok-mkt' })).json.historico.length, 0, 'marketing does not see sales history');

  // Pagamento gerado e lead.
  const pendente = await pedidoPago({ total: 19990, tam: '42' });
  recebidos.length = 0;
  await notif.evento({ tipo: 'pagamento', orderId: pendente.id, metodo: 'pix' });
  assert.equal(recebidos.length, 1);
  assert.equal(recebidos[0].msg.titulo, '🧾 Pix gerado · R$ 199,90');
  assert.match(recebidos[0].msg.corpo, new RegExp(`^Pedido #${pendente.numero} aguardando pagamento`));
  recebidos.length = 0;
  assert.equal(await notif.evento({ tipo: 'lead', id: 7, novo: false }), null, 'returning contact: no push');
  const { rows: [lead] } = await db.query("INSERT INTO sports.leads (whatsapp, origem, consentimento_em, criado_em) VALUES ('5511912345678', 'popup', now(), $1) RETURNING id", [new Date(agora.getTime() - 60_000).toISOString()]);
  await notif.evento({ tipo: 'lead', id: lead.id, novo: true, origem: 'popup', campanha: 'black-friday', pagina: '/produto/x' });
  assert.deepEqual(recebidos.map((x) => x.endpoint).sort(), [aparelhos.a.json.endpoint, aparelhos.mkt.json.endpoint].sort());
  assert.equal(recebidos[0].msg.titulo, '📲 Novo lead no WhatsApp');
  assert.equal(recebidos[0].msg.corpo, 'Pop-up 15% OFF · campanha black-friday · /produto/x\nLeads hoje: 1');
  assert.ok(!JSON.stringify(recebidos).includes('912345678'), 'no phone number in the push');

  // Banco fora do ar ou serviço de push sem resposta: o evento termina sem erro.
  const quebrado = createNotificacoesPainel({ db: { query: async () => { throw Object.assign(new Error('x'), { code: 'ECONNREFUSED' }); } }, push: null, verifyToken: async () => null, log: () => {} });
  assert.equal(await quebrado.evento({ tipo: 'venda', orderId: o.id }), null);
  respostas.set(aparelhos.a.json.endpoint, 500);
  const falha = await notif.notificar({ tipo: 'venda', titulo: 't', corpo: 'c' });
  assert.equal(falha.falhas, 1);
  respostas.delete(aparelhos.a.json.endpoint);
});

test('daily summary: real numbers, goal and tip; cron needs CRON_SECRET and runs once per shift', async () => {
  // Ontem 10h (mesmo horário de antes das 15h) e 7 dias anteriores.
  await pedidoPago({ total: 10000, pagoEm: '2026-12-12T13:00:00Z', produto: 'Outra' });
  await pedidoPago({ total: 70000, pagoEm: '2026-12-08T13:00:00Z', produto: 'Outra' });
  await db.query("INSERT INTO sports.funnel_events (day, event, visitor, product_slug) VALUES ('2026-12-13', 'page_view', 'aaaaaaaaaaaaaaaa', NULL), ('2026-12-13', 'page_view', 'bbbbbbbbbbbbbbbb', NULL), ('2026-12-13', 'view_item', 'aaaaaaaaaaaaaaaa', 'chuteira-campo-teste')");
  const r = await notif.montarResumo('tarde');
  assert.equal(r.chave, 'resumo:2026-12-13:tarde');
  assert.equal(r.titulo, '🌤️ Parcial da tarde: 1 venda · R$ 349,90');
  assert.deepEqual({ vendas: r.dados.vendas, receita: r.dados.receita, antes: r.dados.antes, pendentes: r.dados.pendentes, leads: r.dados.leads, visitantes: r.dados.visitantes, meta: r.dados.meta },
    { vendas: 1, receita: 34990, antes: 10000, pendentes: 1, leads: 1, visitantes: 2, meta: 15000 });
  assert.equal(r.corpo, [
    '↗️ +R$ 249,90 vs ontem no mesmo horário · ticket médio R$ 349,90',
    '⏳ 1 aguardando pagamento (R$ 199,90) · 📦 3 a preparar',
    '📲 1 lead · 👀 2 visitantes (50% conversão)',
    '🔥 Mais vendido: Chuteira Campo Teste · 👁️ Mais visto: Chuteira Campo Teste',
    '🏆 Meta do dia batida (R$ 150,00)!',
    '💡 Chame no WhatsApp quem gerou pagamento e não concluiu: são R$ 199,90 parados.'].join('\n'));
  const manha = await notif.montarResumo('manha');
  assert.equal(manha.titulo, '☀️ Bom dia! Ontem: 1 venda · R$ 100,00', 'morning = yesterday, whole day');
  assert.match(manha.corpo, /🎯 Meta de hoje: R\$ 150,00/);

  const cron = (turno, secret) => fetch(`${base}/api/cron/resumo-painel/${turno}`, { headers: secret ? { Authorization: 'Bearer ' + secret } : {} });
  assert.equal((await cron('tarde')).status, 401);
  assert.equal((await cron('tarde', 'errado')).status, 401);
  assert.equal((await cron('madrugada', 's'.repeat(32))).status, 404);
  recebidos.length = 0;
  const ok = await cron('tarde', 's'.repeat(32));
  assert.equal(ok.status, 200);
  assert.deepEqual(recebidos.map((x) => x.endpoint), [aparelhos.a.json.endpoint], 'only admins who chose "resumo"');
  assert.equal(recebidos[0].msg.titulo, '🌤️ Parcial da tarde: 1 venda · R$ 349,90');
  assert.equal(recebidos[0].headers.TTL, String(6 * 3600));
  recebidos.length = 0;
  assert.equal((await (await cron('tarde', 's'.repeat(32))).json()).duplicado, true, 'Vercel retry does not send twice');
  assert.equal(recebidos.length, 0);

  // "Receber o resumo agora" no painel: só para quem pediu, sem travar o agendado.
  const agoraMesmo = await call('/teste', { body: { endpoint: aparelhos.a.json.endpoint, resumo: 'noite' } });
  assert.equal(agoraMesmo.status, 200);
  assert.equal(recebidos[0].msg.titulo, '🌙 Fechamento do dia: 1 venda · R$ 349,90');
});

test('remove: an admin can turn off only their own devices', async () => {
  const { rows: [mkt] } = await db.query('SELECT id FROM sports.push_inscricoes WHERE admin_id = $1', [ids.mkt]);
  assert.equal((await call('/remover', { body: { id: mkt.id } })).json.removidos, 0);
  assert.equal((await call('/remover', { token: 'tok-mkt', body: { id: mkt.id } })).json.removidos, 1);
  assert.equal((await call('/remover', { body: { endpoint: aparelhos.a.json.endpoint } })).json.removidos, 1);
  assert.equal((await call('/teste', { body: {} })).status, 502, 'nothing left to receive');
});

test('vercel.json schedules the three summaries (São Paulo 9h, 15h and 21h) next to the existing cron', async () => {
  const config = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'));
  assert.deepEqual(config.crons.filter((c) => c.path.startsWith('/api/cron/resumo-painel/')),
    [{ path: '/api/cron/resumo-painel/manha', schedule: '0 12 * * *' }, { path: '/api/cron/resumo-painel/tarde', schedule: '0 18 * * *' }, { path: '/api/cron/resumo-painel/noite', schedule: '0 0 * * *' }]);
  assert.ok(config.crons.some((c) => c.path === '/api/cron/tiktok-ads'));
  const painel = JSON.parse(await readFile(new URL('../admin-web/vercel.json', import.meta.url), 'utf8'));
  assert.ok(painel.headers.some((h) => h.source === '/admin/sw.js' && h.headers.some((x) => x.key === 'Service-Worker-Allowed' && x.value === '/admin')));
  const manifest = JSON.parse(await readFile(new URL('../admin-web/manifest.webmanifest', import.meta.url), 'utf8'));
  assert.equal(manifest.display, 'standalone');
  assert.ok(['192x192', '512x512'].every((s) => manifest.icons.some((i) => i.sizes === s)));
});

test('leads: the store form triggers the panel push only for a new contact, and a failing notifier never blocks the signup', async () => {
  const { createLeads } = await import('../server/leads.mjs');
  const eventos = [];
  const leads = createLeads({ db, log: () => {}, notify: (ev) => { eventos.push(ev); throw new Error('push fora do ar'); } });
  const id = await leads.record({ nome: 'Ana', email: 'ana.push@example.test', whatsapp: null, origem: 'rodape', pagina: '/' }, { campaign: 'lancamento' });
  await leads.record({ nome: 'Ana', email: 'ana.push@example.test', whatsapp: null, origem: 'rodape', pagina: '/' });
  assert.deepEqual(eventos, [{ tipo: 'lead', id, novo: true, origem: 'rodape', campanha: 'lancamento', pagina: '/' }]);
});

test('panel shows why push is off (missing or invalid variable names, never values)', async () => {
  assert.match(vapidConfig({ VAPID_PUBLIC_KEY: chaves.publicKey, VAPID_PRIVATE_KEY: chaves.privateKey }).error, /falta VAPID_SUBJECT neste deploy/);
  assert.match(vapidConfig({ VAPID_SUBJECT: 'mailto:a@b.co' }).error, /falta VAPID_PUBLIC_KEY e VAPID_PRIVATE_KEY/);
  const desligado = createNotificacoesPainel({ db, push: null, pushMotivo: 'VAPID_SUBJECT precisa ser mailto:email@dominio ou https://endereço.', verifyToken: async (t) => tokens[t] ?? null });
  const app = express().use(desligado.router);
  const s = app.listen(0, '127.0.0.1');
  await new Promise((ok) => s.once('listening', ok));
  try {
    const r = await fetch(`http://127.0.0.1:${s.address().port}/api/painel/notificacoes/estado`, { headers: { Authorization: 'Bearer tok-a' } }).then((x) => x.json());
    assert.equal(r.configurado, false);
    assert.match(r.motivo, /VAPID_SUBJECT precisa ser mailto/);
    assert.ok(!JSON.stringify(r).includes(chaves.privateKey));
  } finally { s.close(); }
});

test('server errors reach the panel with a code (no internal message), and the full message only in the log', async () => {
  const registros = [];
  const falho = createNotificacoesPainel({ db: { query: async (sql) => {
    if (/FROM sports.admins/.test(sql)) return { rows: [{ role: 'superadmin' }] };
    if (/to_regclass/.test(sql)) return { rows: [{ ok: true }] };
    throw Object.assign(new Error('permission denied for table push_inscricoes'), { code: '42501' });
  } }, push: createWebPush({ vapid, fetchImpl: fakePush }), verifyToken: async (t) => tokens[t] ?? null, log: (...a) => registros.push(a) });
  const s = express().use(falho.router).listen(0, '127.0.0.1');
  await new Promise((ok) => s.once('listening', ok));
  try {
    const r = await fetch(`http://127.0.0.1:${s.address().port}/api/painel/notificacoes/inscrever`, { method: 'POST',
      headers: { Authorization: 'Bearer tok-a', 'Content-Type': 'application/json' }, body: JSON.stringify({ inscricao: aparelho('erro').json }) });
    assert.equal(r.status, 500);
    const j = await r.json();
    assert.equal(j.codigo, '42501');
    assert.match(j.erro, /erro 42501/);
    assert.ok(!j.erro.includes('permission denied'));
    assert.deepEqual(registros.at(-1), ['notificacoes.rota', '/inscrever', '42501', 'permission denied for table push_inscricoes']);
  } finally { s.close(); }
});
