// Recuperação por e-mail (migração 059). Google e Gmail são falsos (scripts/gmail-falso.mjs): nenhum e-mail sai daqui.
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';
import { createLeads } from '../server/leads.mjs';
import { LEAD_CONSENT_TEXT, leadForm } from '../server/store-markup.mjs';
import { createGmail, gmailConfig, montarMime, cabecalhoMime, ErroGmail, GMAIL_ESCOPO } from '../server/gmail.mjs';
import { createRecuperacaoEmail, createDescadastro, personalizar, primeiroNome, lerTexto, montarEmail, linkCatalogo } from '../server/recuperacao-email.mjs';
import { createGmailFalso } from '../scripts/gmail-falso.mjs';

const ORIGEM = 'https://loja.example.test';
const PAINEL = 'https://painel.example.test';
const SEGREDO = 'segredo-do-cliente-oauth-falso';
const UA = 'Mozilla/5.0 (Windows NT 10.0) Chrome/130';
const TEXTO = { assunto: 'Oferta da semana', mensagem: 'Oi, {nome}!\n\nTemos novidades no catálogo.' };
const ids = { dono: randomUUID(), gerente: randomUUID(), marketing: randomUUID(), atendimento: randomUUID(), estoque: randomUUID(), inativo: randomUUID() };
const db = new PGlite();
const falso = createGmailFalso();
const gmail = createGmail({ clientId: 'x.apps.googleusercontent.com', clientSecret: SEGREDO, redirectUri: ORIGEM + '/api/gmail/callback', fetchImpl: falso.fetchImpl });
const logs = [];
const servidores = [];
let base, desligado, limitado, semChaves;

const subir = async (opcoes = {}) => {
  const app = express();
  app.set('trust proxy', 1); // cada cadastro do teste vem de um IP: o limite por IP da loja não interfere
  const render = (res, o, status) => res.status(status).type('html').send(o.body);
  app.use(createRecuperacaoEmail({ db, gmail, origem: ORIGEM, allowedOrigins: [PAINEL], painelUrl: PAINEL + '/admin', liberado: true, pausaMs: 0, limiteDia: 50, porMinuto: 1000, log: (...a) => logs.push(a.join(' ')),
    auth: { getUser: async (t) => { const k = t.replace('token-', ''); return ids[k] ? { data: { user: { id: ids[k], email: k + '@equipe.test' } } } : { error: new Error('x') }; } }, ...opcoes }));
  app.use(createLeads({ db, log: () => {} }).router);
  app.use(createDescadastro({ db, render, log: () => {} }));
  const s = await new Promise((ok) => { const x = app.listen(0, '127.0.0.1', () => ok(x)); });
  servidores.push(s);
  return `http://127.0.0.1:${s.address().port}`;
};

before(async () => {
  await db.exec("create role anon; create role authenticated; create schema auth; create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;");
  const dir = new URL('../db/migrations/', import.meta.url);
  for (const nome of (await readdir(dir)).filter((s) => s.endsWith('.sql')).sort()) await db.exec(await readFile(new URL(nome, dir), 'utf8'));
  await db.query(`INSERT INTO sports.admins (subject_id, role, active) VALUES ($1, 'superadmin', true), ($2, 'gerente', true), ($3, 'marketing', true),
    ($4, 'atendimento', true), ($5, 'estoque', true), ($6, 'superadmin', false)`, Object.values(ids));
  [base, desligado, limitado, semChaves] = await Promise.all([subir(), subir({ liberado: false }), subir({ limiteDia: 2 }), subir({ gmail: null, faltam: ['GMAIL_OAUTH_CLIENT_ID'] })]);
});
after(async () => { for (const s of servidores) s.close(); await db.close(); });
beforeEach(async () => {
  await db.exec(`DELETE FROM sports.email_envios; DELETE FROM sports.email_campanhas; DELETE FROM sports.email_descadastros; DELETE FROM sports.leads; DELETE FROM sports.email_aceites;
    DELETE FROM sports.payments; DELETE FROM sports.order_private_details; DELETE FROM sports.orders; DELETE FROM sports.customers; DELETE FROM sports.pix_avulso; DELETE FROM sports.gmail_conexao;`);
  await db.query("INSERT INTO sports.gmail_conexao (token_cifrado, situacao, conectado_em) VALUES ($1, 'conectado', now())", [gmail.cifrar('refresh-falso-123')]);
  Object.assign(falso.estado, { mensagens: [], chamadas: [], proximo: null, refresh: null, escopo: GMAIL_ESCOPO, revogados: [] });
  logs.length = 0;
});

const chamar = async (acao, dados = {}, { quem = 'gerente', url = base, headers = {} } = {}) => {
  const r = await fetch(url + '/api/painel/recuperacao-email', { method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(quem ? { Authorization: 'Bearer token-' + quem } : {}), ...headers }, body: JSON.stringify({ acao, ...dados }) });
  return { status: r.status, json: await r.json() };
};
let ip = 0;
const cadastrar = async (email, extra = {}) => {
  const r = await fetch(base + '/leads', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': UA, 'X-Forwarded-For': `198.51.100.${++ip}` },
    body: JSON.stringify({ email, nome: 'Ana Souza', consentimento: true, origem: 'rodape', pagina: '/catalogo', ...extra }) });
  assert.equal(r.status, 201);
};
const motivos = async (email) => (await db.query('SELECT motivos FROM sports.email_contatos($1)', [email])).rows[0]?.motivos;
const enviar = async (emails, opcoes = {}) => {
  const campanha = opcoes.campanha ?? (await chamar('criar', TEXTO, opcoes)).json.campanha;
  return { campanha, ...(await chamar('enviar', { campanha, emails }, opcoes)) };
};
const tokenDe = (msg) => /\/descadastro\/([\w-]{43})/.exec(msg.listUnsubscribe)[1];

test('aceite: o formulário da loja grava e-mail, data, origem, página e o texto exato', async () => {
  await cadastrar('ana@exemplo.com');
  const { rows: [a] } = await db.query('SELECT email, origem, pagina, texto, aceito_em, lead_id FROM sports.email_aceites');
  assert.equal(a.email, 'ana@exemplo.com');
  assert.deepEqual([a.origem, a.pagina, a.texto], ['rodape', '/catalogo', LEAD_CONSENT_TEXT]);
  assert.ok(a.aceito_em && a.lead_id);
  // O texto gravado é o que aparece na tela.
  const visivel = /class="lead-consent">(.*?)<\/label>/.exec(leadForm())[1].replace(/<[^>]+>/g, '').trim();
  assert.equal(visivel, LEAD_CONSENT_TEXT);
  assert.deepEqual(await motivos('ana@exemplo.com'), []);
});

test('sem prova de aceite: CSV importado, pop-up do WhatsApp e leads antigos ficam de fora', async () => {
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [ids.marketing]);
  await db.query('select public.sc_leads_importar($1::jsonb)', [JSON.stringify({ origem: 'tiktok', consentimento: true, contatos: [{ nome: 'Tik', email: 'tik@exemplo.com', whatsapp: '5511900000001' }] })]);
  assert.ok((await db.query("SELECT consentimento_em FROM sports.leads WHERE email = 'tik@exemplo.com'")).rows[0].consentimento_em, 'a importação preenche consentimento_em');
  assert.deepEqual(await motivos('tik@exemplo.com'), ['sem_aceite']);

  // Pop-up (só WhatsApp) e depois o CSV completa o e-mail: continua sem aceite de e-mail.
  await db.query("SELECT * FROM sports.registrar_lead_whatsapp('5511900000002', '/', null, null, null, null, null, null, null)");
  await db.query('select public.sc_leads_importar($1::jsonb)', [JSON.stringify({ origem: 'tiktok', consentimento: true, contatos: [{ email: 'popup@exemplo.com', whatsapp: '5511900000002' }] })]);
  assert.deepEqual(await motivos('popup@exemplo.com'), ['sem_aceite']);

  await db.query("INSERT INTO sports.leads (email, origem, consentimento_em) VALUES ('antigo@exemplo.com', 'rodape', now() - interval '20 days')");
  assert.deepEqual(await motivos('antigo@exemplo.com'), ['sem_aceite']);
  assert.equal((await enviar(['tik@exemplo.com', 'popup@exemplo.com', 'antigo@exemplo.com'])).json.resultados.every((r) => r.situacao === 'pulado' && r.motivo === 'sem_aceite'), true);
  assert.equal(falso.estado.mensagens.length, 0);

  // Quem veio do CSV e depois marcou o formulário passa a ter prova.
  await cadastrar('tik@exemplo.com');
  assert.deepEqual(await motivos('tik@exemplo.com'), []);
});

test('aceite declarado pela equipe: exige canal, explicação e confirmação, só vale para quem está sem aceite e pode ser desfeito', async () => {
  await db.query("INSERT INTO sports.leads (nome, email, origem, consentimento_em) VALUES ('Tik Silva', 'tik@exemplo.com', 'tiktok', now()), ('Sai', 'saiu@exemplo.com', 'tiktok', now()), ('Fora', 'fora@exemplo.com', 'tiktok', now())");
  await cadastrar('ana@exemplo.com');
  await chamar('descadastrar', { email: 'saiu@exemplo.com' });
  const ok = { emails: ['TIK@exemplo.com', 'tik@exemplo.com', 'ana@exemplo.com', 'saiu@exemplo.com', 'naoexiste@exemplo.com'], canal: 'anuncio', prova: 'Formulário do TikTok: aceito receber ofertas por e-mail', declaro: true };
  for (const ruim of [{ declaro: false }, { declaro: 'true' }, { canal: 'x' }, { canal: 'toString' }, { prova: 'sim' }, { prova: 'x'.repeat(301) }, { emails: [] }, { emails: [1] }, { emails: Array(101).fill('a@b.co') }]) {
    assert.equal((await chamar('registrar_aceite', { ...ok, ...ruim })).status, 400, JSON.stringify(ruim).slice(0, 60));
  }
  assert.equal((await chamar('registrar_aceite', ok, { quem: 'marketing' })).status, 403);
  assert.equal((await chamar('remover_aceite', { email: 'tik@exemplo.com' }, { quem: 'marketing' })).status, 403);
  assert.deepEqual(await motivos('tik@exemplo.com'), ['sem_aceite'], 'nada gravado até aqui');

  assert.equal((await chamar('registrar_aceite', ok)).json.registrados, 2);
  assert.equal((await chamar('registrar_aceite', ok)).json.registrados, 0, 'repetir não duplica');
  assert.deepEqual(await motivos('tik@exemplo.com'), []);
  assert.deepEqual(await motivos('saiu@exemplo.com'), ['descadastrado'], 'o descadastro prevalece');
  assert.deepEqual(await motivos('fora@exemplo.com'), ['sem_aceite'], 'só os escolhidos');
  const c = (await chamar('estado')).json.contatos.find((x) => x.email === 'tik@exemplo.com');
  assert.deepEqual([c.aceite_origem, c.aceite_texto], ['equipe', 'Formulário de anúncio (TikTok, Instagram, Facebook): Formulário do TikTok: aceito receber ofertas por e-mail']);
  assert.ok((await db.query("SELECT 1 FROM sports.admin_audit WHERE action = 'recuperacao_email.registrar_aceite' AND actor_id = $1 AND entity_id = 'anuncio:2'", [ids.gerente])).rows.length);

  // O rodapé não diz que a pessoa autorizou no site; quem marcou o formulário continua com o texto do site.
  await enviar(['tik@exemplo.com', 'ana@exemplo.com']);
  const [tik, ana] = falso.estado.mensagens;
  assert.match(tik.texto, /autorizou receber ofertas da SportsChuteiras por e-mail\./);
  assert.doesNotMatch(tik.texto, /no site/);
  assert.match(ana.texto, /autorizou ofertas por e-mail no site/);

  assert.equal((await chamar('remover_aceite', { email: 'tik@exemplo.com' })).status, 200);
  assert.ok((await motivos('tik@exemplo.com')).includes('sem_aceite'));
  assert.equal((await chamar('remover_aceite', { email: 'ana@exemplo.com' })).status, 404, 'não apaga o aceite do formulário da loja');
});

test('já comprou: mesmo e-mail (maiúsculas), mesmo celular com ou sem 55, Pix avulso e marcado como cliente', async () => {
  for (const e of ['mail@exemplo.com', 'pix@exemplo.com', 'marcado@exemplo.com', 'pendente@exemplo.com']) await cadastrar(e);
  await cadastrar('fone@exemplo.com', { whatsapp: '(11) 98888-7777' });
  const pedido = async (email, fone, pago) => {
    const { rows: [o] } = await db.query("INSERT INTO sports.orders (status, subtotal_cents, shipping_cents) VALUES ('awaiting_payment', 100, 0) RETURNING id");
    await db.query(`INSERT INTO sports.order_private_details (order_id, buyer_name, buyer_email, buyer_phone, postal_code, street, street_number, neighborhood, city, state)
      VALUES ($1, 'X', $2, $3, '01001000', 'R', '1', 'B', 'C', 'SP')`, [o.id, email, fone]);
    if (pago) await db.query(`INSERT INTO sports.payments (order_id, provider, provider_charge_id, idempotency_key, amount_cents, status, expires_at, paid_at)
      VALUES ($1, 'vizzionpay', $2, $3, 100, 'paid', now(), now())`, [o.id, randomUUID(), randomUUID()]);
  };
  await pedido('Mail@Exemplo.com', '21911112222', true);
  await pedido('outro@exemplo.com', '+55 (11) 98888-7777', true);
  await pedido('pendente@exemplo.com', '21933334444', false);
  await db.query("INSERT INTO sports.pix_avulso (amount_cents, description, payer_email, status, paid_at) VALUES (100, 'frete', 'pix@exemplo.com', 'paid', now())");
  await db.query("UPDATE sports.leads SET status = 'cliente' WHERE email = 'marcado@exemplo.com'");
  for (const e of ['mail@exemplo.com', 'fone@exemplo.com', 'pix@exemplo.com', 'marcado@exemplo.com']) assert.deepEqual(await motivos(e), ['ja_comprou'], e);
  assert.deepEqual(await motivos('pendente@exemplo.com'), [], 'pedido não pago não é compra');
  assert.equal((await enviar(['mail@exemplo.com', 'fone@exemplo.com'])).json.resultados.every((r) => r.motivo === 'ja_comprou'), true);
  assert.equal(falso.estado.mensagens.length, 0);
});

test('endereço que viraria dois destinatários ou cabeçalho extra nunca é enviado', async () => {
  await db.query("INSERT INTO sports.email_aceites (email, origem, texto) VALUES ('a,b@exemplo.com', 'rodape', $1), ('\"x\"@exemplo.com', 'rodape', $1)", [LEAD_CONSENT_TEXT]);
  assert.deepEqual(await motivos('a,b@exemplo.com'), ['email_invalido']);
  assert.deepEqual(await motivos('"x"@exemplo.com'), ['email_invalido']);
  const ok = { assunto: 'x', texto: 'x', html: 'x', linkDescadastro: ORIGEM + '/descadastro/x' };
  for (const para of ['a,b@x.com', 'a@x.com\r\nBcc: z@x.com', 'a@x.com, b@x.com', '', null]) assert.throws(() => montarMime({ ...ok, para }), ErroGmail);
  const mime = montarMime({ ...ok, para: 'a@x.com', assunto: 'Promoção\r\nBcc: vitima@x.com' });
  assert.doesNotMatch(mime, /^Bcc:/m);
  for (const l of cabecalhoMime('Ação çãé 😊 '.repeat(9)).split('\r\n')) assert.ok(l.trim().length <= 75);
});

test('envio: um destinatário por mensagem, com nome, UTM e descadastro próprios', async () => {
  await cadastrar('ana@exemplo.com');
  await cadastrar('bia@exemplo.com', { nome: 'Bia http://golpe.example' });
  const { json, campanha } = await enviar(['ana@exemplo.com', 'BIA@exemplo.com']);
  assert.deepEqual(json.resultados.map((r) => r.situacao), ['enviado', 'enviado']);
  const [a, b] = falso.estado.mensagens;
  assert.deepEqual([a.para, b.para], ['ana@exemplo.com', 'bia@exemplo.com']);
  for (const x of [a, b]) {
    assert.equal(x.mime.match(/^To: /gm).length, 1);
    assert.doesNotMatch(x.mime, /^(Cc|Bcc):/mi);
    assert.equal(x.de, 'SportsChuteiras <sportschuteirasofc@gmail.com>');
    assert.equal(x.listUnsubscribePost, 'List-Unsubscribe=One-Click');
    assert.ok(x.html.includes('/descadastro/' + tokenDe(x)) && x.texto.includes('/descadastro/' + tokenDe(x)));
    const link = new URL(/href="([^"]*\/catalogo[^"]*)"/.exec(x.html)[1].replaceAll('&amp;', '&'));
    assert.deepEqual([link.origin, link.pathname, ...['utm_source', 'utm_medium', 'utm_campaign', 'utm_content'].map((k) => link.searchParams.get(k))],
      [ORIGEM, '/catalogo', 'email', 'email', 'recuperacao-email', campanha.slice(0, 8)]);
  }
  assert.notEqual(tokenDe(a), tokenDe(b));
  assert.match(a.texto, /^Oi, Ana!/);
  assert.match(b.texto, /^Oi, Bia!/);
  assert.doesNotMatch(b.html, /golpe/);
  const { rows } = await db.query('SELECT situacao, gmail_id, token_hash FROM sports.email_envios');
  assert.ok(rows.every((r) => r.situacao === 'enviado' && /^msg/.test(r.gmail_id)));
  assert.ok(!rows.some((r) => [tokenDe(a), tokenDe(b)].includes(r.token_hash)), 'o banco guarda só o hash do link');
});

test('sem duplicar: mesma campanha, repetido no pedido, cliques simultâneos e campanha nova em menos de 30 dias', async () => {
  await cadastrar('ana@exemplo.com');
  const { campanha } = await chamar('criar', TEXTO).then((r) => r.json);
  const rs = await Promise.all([1, 2, 3].map(() => chamar('enviar', { campanha, emails: ['ana@exemplo.com', 'Ana@exemplo.com '] })));
  assert.equal(rs.flatMap((r) => r.json.resultados).filter((r) => r.situacao === 'enviado').length, 1);
  assert.equal(falso.estado.mensagens.length, 1);
  assert.equal((await enviar(['ana@exemplo.com'])).json.resultados[0].motivo, 'ja_recebeu');
  await db.exec("UPDATE sports.email_envios SET criado_em = now() - interval '31 days'");
  assert.equal((await enviar(['ana@exemplo.com'], { campanha })).json.resultados[0].motivo, 'ja_recebeu', 'a mesma campanha nunca repete');
  assert.equal((await enviar(['ana@exemplo.com'])).json.resultados[0].situacao, 'enviado');
  await assert.rejects(db.query(`INSERT INTO sports.email_envios (tipo, campanha_id, email, token_hash, criado_por) VALUES ('campanha', $1, 'ana@exemplo.com', repeat('a', 64), $2)`, [campanha, ids.gerente]), { code: '23505' });
});

test('descadastro: abrir o link não descadastra; o botão e o "um clique" sim, e vale para sempre', async () => {
  await cadastrar('ana@exemplo.com');
  await cadastrar('bia@exemplo.com');
  await enviar(['ana@exemplo.com', 'bia@exemplo.com']);
  const [a, b] = falso.estado.mensagens.map(tokenDe);
  const post = (t, corpo) => fetch(`${base}/descadastro/${t}`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: corpo });
  const get = await fetch(`${base}/descadastro/${a}`);
  assert.equal(get.status, 200);
  assert.equal(get.headers.get('x-robots-tag'), 'noindex');
  assert.doesNotMatch(await get.text(), /ana@exemplo/);
  assert.equal((await db.query('SELECT 1 FROM sports.email_descadastros')).rows.length, 0);
  assert.equal((await post(a, '')).status, 200);
  assert.equal((await post(a, '')).status, 200, 'repetir não dá erro');
  assert.equal((await post(b, 'List-Unsubscribe=One-Click')).status, 200);
  assert.deepEqual((await db.query('SELECT email, origem FROM sports.email_descadastros ORDER BY email')).rows, [{ email: 'ana@exemplo.com', origem: 'link' }, { email: 'bia@exemplo.com', origem: 'um_clique' }]);
  assert.equal((await post('x'.repeat(43), '')).status, 404);
  assert.equal((await post('curto', '')).status, 404);

  await db.exec('UPDATE sports.email_envios SET criado_em = now() - interval \'60 days\'');
  await cadastrar('ana@exemplo.com'); // outra pessoa pode digitar o e-mail no formulário: o pedido de saída prevalece
  assert.deepEqual(await motivos('ana@exemplo.com'), ['descadastrado']);
  assert.equal((await enviar(['ana@exemplo.com'])).json.resultados[0].motivo, 'descadastrado');

  await cadastrar('caio@exemplo.com');
  assert.equal((await chamar('descadastrar', { email: ' Caio@Exemplo.com ' })).status, 200);
  assert.deepEqual(await motivos('caio@exemplo.com'), ['descadastrado']);
});

test('descadastro no meio da campanha: o banco confere de novo na hora de enviar', async () => {
  await cadastrar('ana@exemplo.com');
  const { campanha } = (await chamar('criar', TEXTO)).json;
  await chamar('descadastrar', { email: 'ana@exemplo.com' });
  assert.equal((await enviar(['ana@exemplo.com'], { campanha })).json.resultados[0].motivo, 'descadastrado');
  assert.equal(falso.estado.mensagens.length, 0);
});

test('acesso: sem sessão, perfil sem permissão, inativo e outra origem', async () => {
  for (const acao of ['estado', 'historico', 'previa', 'teste', 'criar', 'enviar', 'descadastrar', 'conectar', 'desconectar']) {
    assert.equal((await chamar(acao, TEXTO, { quem: null })).status, 401, acao);
    assert.equal((await chamar(acao, TEXTO, { quem: 'ninguem' })).status, 401, acao);
    for (const quem of ['atendimento', 'estoque', 'inativo']) assert.equal((await chamar(acao, TEXTO, { quem })).status, 403, acao + ' ' + quem);
  }
  for (const quem of ['gerente', 'marketing']) {
    assert.equal((await chamar('conectar', {}, { quem })).status, 403);
    assert.equal((await chamar('desconectar', {}, { quem })).status, 403);
  }
  assert.equal((await chamar('estado', {}, { quem: 'marketing' })).json.conexao.redirecionamento, null);
  assert.equal((await chamar('estado', {}, { headers: { Origin: 'https://outro.example' } })).status, 403);
  assert.equal((await chamar('estado', {}, { headers: { Origin: PAINEL } })).status, 200);
  assert.equal((await chamar('constructor')).status, 400);
  // O navegador não chega às tabelas nem às funções pelo Supabase.
  for (const papel of ['anon', 'authenticated']) {
    await db.exec('set role ' + papel);
    try {
      for (const sql of ['select * from sports.gmail_conexao', 'select * from sports.email_aceites', 'select * from sports.email_contatos()', "select sports.email_descadastrar('x', 'link')"]) await assert.rejects(db.query(sql), { code: '42501' });
    } finally { await db.exec('reset role'); }
  }
  assert.equal(falso.estado.chamadas.length, 0);
});

test('campanha de outra pessoa, lote grande demais e texto inválido são recusados', async () => {
  await cadastrar('ana@exemplo.com');
  const { campanha } = (await chamar('criar', TEXTO)).json;
  assert.equal((await chamar('enviar', { campanha, emails: ['ana@exemplo.com'] }, { quem: 'marketing' })).status, 404);
  assert.equal((await chamar('enviar', { campanha, emails: Array(6).fill('ana@exemplo.com') })).status, 400);
  assert.equal((await chamar('enviar', { campanha, emails: [{ a: 1 }] })).status, 400);
  assert.equal((await chamar('criar', { ...TEXTO, assunto: '' })).status, 400);
  assert.match((await chamar('criar', { ...TEXTO, mensagem: 'Olá {cupom}, tudo bem?' })).json.mensagem, /\{cupom\}/);
});

test('teste vai só para o e-mail de quem está logado e não conta como campanha', async () => {
  const r = await chamar('teste', { ...TEXTO, email: 'vitima@exemplo.com', para: 'vitima@exemplo.com' });
  assert.equal(r.status, 200);
  assert.deepEqual(falso.estado.mensagens.map((x) => x.para), ['gerente@equipe.test']);
  assert.match(falso.estado.mensagens[0].assunto, /^\[Teste\] /);
  const t = tokenDe(falso.estado.mensagens[0]);
  assert.match(await (await fetch(`${base}/descadastro/${t}`, { method: 'POST' })).text(), /e-mail de teste/);
  assert.equal((await db.query('SELECT 1 FROM sports.email_descadastros')).rows.length, 0);
});

test('envio para clientes desligado por padrão: só o teste funciona', async () => {
  await cadastrar('ana@exemplo.com');
  const { campanha } = (await chamar('criar', TEXTO)).json;
  assert.equal((await chamar('criar', TEXTO, { url: desligado })).status, 403);
  assert.equal((await chamar('enviar', { campanha, emails: ['ana@exemplo.com'] }, { url: desligado })).status, 403);
  assert.equal((await chamar('teste', TEXTO, { url: desligado })).status, 200);
  assert.deepEqual(falso.estado.mensagens.map((x) => x.para), ['gerente@equipe.test']);
});

test('falha definitiva fica registrada, não para a fila e pode ser refeita', async () => {
  await cadastrar('ana@exemplo.com');
  await cadastrar('bia@exemplo.com');
  falso.estado.proximo = 400;
  const { json, campanha } = await enviar(['ana@exemplo.com', 'bia@exemplo.com']);
  assert.deepEqual(json.resultados.map((r) => [r.situacao, r.codigo]), [['falhou', 'RECUSADO_400'], ['enviado', undefined]]);
  const h = (await chamar('historico')).json.envios;
  assert.deepEqual(h.map((e) => [e.email, e.situacao]).sort(), [['ana@exemplo.com', 'falhou'], ['bia@exemplo.com', 'enviado']]);
  assert.ok(h.find((e) => e.situacao === 'falhou').explicacao);
  assert.equal((await enviar(['ana@exemplo.com'], { campanha })).json.resultados[0].situacao, 'enviado');
});

test('sem resposta ou erro 5xx do Gmail: fica "incerto" e nunca é reenviado', async () => {
  for (const [email, falha] of [['ana@exemplo.com', 'queda'], ['bia@exemplo.com', 500]]) {
    await cadastrar(email);
    falso.estado.proximo = falha;
    const { json, campanha } = await enviar([email]);
    assert.equal(json.resultados[0].situacao, 'incerto');
    assert.equal((await enviar([email], { campanha })).json.resultados[0].motivo, 'ja_recebeu');
    assert.equal((await enviar([email])).json.resultados[0].motivo, 'ja_recebeu');
  }
  // Função interrompida no meio: a reserva "enviando" também bloqueia e aparece como "incerto".
  await db.exec("UPDATE sports.email_envios SET situacao = 'enviando', criado_em = now() - interval '10 minutes'");
  assert.ok((await chamar('historico')).json.envios.every((e) => e.situacao === 'incerto'));
  assert.deepEqual(await motivos('ana@exemplo.com'), ['ja_recebeu']);
  assert.equal(falso.estado.mensagens.length, 0);
});

test('limites: Gmail cheio para a fila; o teto da loja em 24 h é conferido no banco', async () => {
  for (const e of ['a@exemplo.com', 'b@exemplo.com', 'c@exemplo.com']) await cadastrar(e);
  for (const status of [429, 403]) {
    falso.estado.proximo = status;
    const { json } = await enviar(['a@exemplo.com', 'b@exemplo.com']);
    assert.equal(json.resultados.length, 1);
    assert.deepEqual(json.restantes, ['b@exemplo.com']);
    assert.match(json.parar, /limite/);
  }
  const r = await enviar(['a@exemplo.com', 'b@exemplo.com', 'c@exemplo.com'], { url: limitado });
  assert.deepEqual(r.json.resultados.map((x) => x.motivo ?? x.situacao), ['enviado', 'enviado', 'limite_dia']);
  assert.equal((await chamar('teste', TEXTO, { url: limitado })).status, 429);
});

test('autorização vencida: nada é reservado, a tela avisa e o motivo aparece', async () => {
  await cadastrar('ana@exemplo.com');
  falso.estado.refresh = 'invalid_grant';
  const r = await enviar(['ana@exemplo.com']);
  assert.equal(r.status, 502);
  assert.match(r.json.mensagem, /conectar o Gmail/);
  assert.equal((await chamar('estado')).json.conexao.situacao, 'expirado');
  assert.equal((await db.query('SELECT 1 FROM sports.email_envios')).rows.length, 0);
  assert.deepEqual(await motivos('ana@exemplo.com'), []);
});

test('OAuth: só gmail.send, estado de uso único, token cifrado e nenhum segredo em resposta ou log', async () => {
  await db.exec('DELETE FROM sports.gmail_conexao');
  const conectar = async () => new URL((await chamar('conectar', {}, { quem: 'dono' })).json.url);
  const u = await conectar();
  assert.equal(u.origin + u.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(u.searchParams.get('scope'), 'https://www.googleapis.com/auth/gmail.send');
  assert.deepEqual(['response_type', 'access_type', 'prompt', 'login_hint', 'redirect_uri'].map((k) => u.searchParams.get(k)), ['code', 'offline', 'consent', 'sportschuteirasofc@gmail.com', ORIGEM + '/api/gmail/callback']);
  assert.ok(!u.href.includes(SEGREDO));
  const volta = (p) => fetch(`${base}/api/gmail/callback?${new URLSearchParams(p)}`);
  const state = u.searchParams.get('state');
  assert.equal((await volta({ code: 'x', state: 'x'.repeat(43) })).status, 400, 'estado desconhecido');
  const ok = await volta({ code: 'codigo', state });
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get('content-security-policy'), /default-src 'none'/);
  const corpo = await ok.text();
  assert.equal((await volta({ code: 'codigo', state })).status, 400, 'o estado vale uma vez');
  const { rows: [c] } = await db.query('SELECT * FROM sports.gmail_conexao');
  assert.equal(c.situacao, 'conectado');
  assert.ok(!JSON.stringify(c).includes('refresh-falso-123'));
  assert.equal(gmail.decifrar(c.token_cifrado), 'refresh-falso-123');
  const estado = JSON.stringify((await chamar('estado', {}, { quem: 'dono' })).json);
  for (const s of ['refresh-falso-123', 'acesso-falso', SEGREDO, c.token_cifrado]) assert.ok(![estado, corpo, logs.join()].some((x) => x.includes(s)));

  // Cancelou, estado vencido, permissão a mais (recusa e revoga) e código ruim: a conexão anterior continua.
  assert.equal((await volta({ error: 'access_denied', state: (await conectar()).searchParams.get('state') })).status, 400);
  const velho = (await conectar()).searchParams.get('state');
  await db.exec("UPDATE sports.gmail_conexao SET estado_expira = now() - interval '1 second'");
  assert.equal((await volta({ code: 'codigo', state: velho })).status, 400);
  falso.estado.escopo = GMAIL_ESCOPO + ' https://www.googleapis.com/auth/gmail.readonly';
  assert.equal((await volta({ code: 'codigo', state: (await conectar()).searchParams.get('state') })).status, 502);
  assert.deepEqual(falso.estado.revogados, ['refresh-falso-123']);
  assert.equal((await volta({ code: 'codigo-ruim', state: (await conectar()).searchParams.get('state') })).status, 502);
  assert.equal((await chamar('estado')).json.conexao.situacao, 'conectado');

  assert.equal((await chamar('desconectar', {}, { quem: 'dono' })).status, 200);
  assert.equal((await db.query('SELECT token_cifrado FROM sports.gmail_conexao')).rows[0].token_cifrado, null);
  const sem = (await chamar('estado', {}, { url: semChaves })).json;
  assert.deepEqual([sem.conexao.situacao, sem.conexao.faltam], ['sem_chaves', ['GMAIL_OAUTH_CLIENT_ID']]);
  assert.equal((await chamar('conectar', {}, { quem: 'dono', url: semChaves })).status, 409);
  assert.deepEqual(gmailConfig({}).faltam, ['GMAIL_OAUTH_CLIENT_ID', 'GMAIL_OAUTH_CLIENT_SECRET']);
});

test('lead apagado (LGPD): somem o aceite e o e-mail dos envios; o descadastro e o link continuam', async () => {
  await cadastrar('ana@exemplo.com');
  await cadastrar('bia@exemplo.com');
  await enviar(['ana@exemplo.com']);
  await chamar('descadastrar', { email: 'bia@exemplo.com' });
  await db.query("DELETE FROM sports.leads WHERE email IN ('ana@exemplo.com', 'bia@exemplo.com')");
  assert.equal((await db.query('SELECT 1 FROM sports.email_aceites')).rows.length, 0);
  assert.deepEqual((await db.query('SELECT email, lead_id, situacao FROM sports.email_envios')).rows, [{ email: null, lead_id: null, situacao: 'enviado' }]);
  assert.equal((await fetch(`${base}/descadastro/${tokenDe(falso.estado.mensagens[0])}`, { method: 'POST' })).status, 200);
  await cadastrar('bia@exemplo.com');
  assert.deepEqual(await motivos('bia@exemplo.com'), ['descadastrado']);
});

test('estado do painel: totais, motivos e aceite; texto com nome, sem nome e HTML escapado', async () => {
  await cadastrar('ana@exemplo.com');
  await db.query("INSERT INTO sports.leads (email, origem, consentimento_em, status) VALUES ('x@exemplo.com', 'tiktok', now(), 'descartado')");
  const { json } = await chamar('estado');
  assert.deepEqual([json.total, json.elegiveis, json.motivos], [2, 1, { sem_aceite: 1, descartado: 1 }]);
  assert.deepEqual([json.contatos[0].email, json.contatos[0].aceite_texto], ['ana@exemplo.com', LEAD_CONSENT_TEXT]);

  assert.equal(personalizar('{nome}, sua chuteira\nOi, {nome}!', ''), 'Sua chuteira\nOi!');
  assert.equal(personalizar('Oi, {nome}!', 'ANA Maria'), 'Oi, ANA!');
  assert.deepEqual(['www.golpe.com', '<b>', '$&', 'João Pedro', null].map(primeiroNome), ['', '', '', 'João', '']);
  assert.equal(lerTexto({ assunto: 'Oi\r\nBcc: x', mensagem: 'mensagem longa' }).assunto, 'Oi Bcc: x');
  const m = montarEmail({ ...TEXTO, mensagem: '<script>x</script> & cia', origem: ORIGEM, linkDescadastro: ORIGEM + '/descadastro/x' });
  assert.doesNotMatch(m.html, /<script/);
  assert.match(m.html, /&lt;script&gt;/);
  assert.match(linkCatalogo(ORIGEM), /^https:\/\/loja\.example\.test\/catalogo\?utm_source=email/);
  assert.equal((await chamar('previa', TEXTO)).json.assunto, TEXTO.assunto);
  assert.equal(falso.estado.chamadas.length, 0, 'ver a tela e a prévia não chama o Google');
});

test('migração 059 pode rodar de novo, é reversível e, sem ela, loja e painel continuam de pé', async () => {
  const up = await readFile(new URL('../db/migrations/059_recuperacao_email.sql', import.meta.url), 'utf8');
  const down = await readFile(new URL('../db/reverter/059_recuperacao_email_down.sql', import.meta.url), 'utf8');
  await db.exec(up);
  await db.exec(down);
  assert.equal((await db.query("SELECT to_regclass('sports.email_envios') AS t")).rows[0].t, null);
  assert.equal((await chamar('estado')).status, 409);
  const { rows: [l] } = await db.query("SELECT sports.registrar_lead('Ana', 'ana@exemplo.com', null, 'rodape', '/', null, null, null) id");
  await db.query('DELETE FROM sports.leads WHERE id = $1', [l.id]);
  await cadastrar('z@exemplo.com'); // a loja continua cadastrando sem a 059
  await db.exec(up);
  assert.equal((await chamar('estado')).status, 200);
});
