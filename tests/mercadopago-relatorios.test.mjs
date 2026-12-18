import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createMpRelatorios, lerCsv, centavos, periodoUtc, resumoLiberacoes, resumoExtrato, referenciaLoja, resumoArquivo, CONFIG_PADRAO } from '../server/mercadopago-relatorios.mjs';
import { createPainelRoutes } from '../server/painel-api.mjs';

const PEDIDO = '11111111-2222-4333-8444-555555555555', AVULSO = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

// Cabeçalhos copiados dos exemplos da documentação oficial (Liberações com vírgula, Dinheiro em conta com ponto e vírgula).
const LIBERACOES = [
  'DATE,SOURCE_ID,EXTERNAL_REFERENCE,RECORD_TYPE,DESCRIPTION,NET_CREDIT_AMOUNT,NET_DEBIT_AMOUNT,GROSS_AMOUNT,MP_FEE_AMOUNT,FINANCING_FEE_AMOUNT,SHIPPING_FEE_AMOUNT,TAXES_AMOUNT,COUPON_AMOUNT,INSTALLMENTS,PAYMENT_METHOD',
  '2026-12-01T00:00:00.000-03:00,,,initial_available_balance,,1000.00,0.00,,,,,,,,',
  `2026-12-02T10:00:00.000-03:00,123,${PEDIDO},release,payment,190.10,0.00,200.00,-9.90,0.00,0.00,0.00,0.00,1,master`,
  `2026-12-03T10:00:00.000-03:00,124,avulso-${AVULSO},release,payment,49.51,0.00,50.00,-0.49,0.00,0.00,0.00,0.00,1,pix`,
  '2026-12-04T10:00:00.000-03:00,125,,release,"payout, saque",0.00,300.00,,,,,,,,',
  '2026-12-05T00:00:00.000-03:00,,,total,,939.61,0.00,,,,,,,,',
].join('\r\n');
const EXTRATO = [
  'EXTERNAL_REFERENCE;SOURCE_ID;USER_ID;PAYMENT_METHOD_TYPE;PAYMENT_METHOD;SITE;TRANSACTION_TYPE;TRANSACTION_AMOUNT;TRANSACTION_CURRENCY;TRANSACTION_DATE;FEE_AMOUNT;SETTLEMENT_NET_AMOUNT;SETTLEMENT_CURRENCY;SETTLEMENT_DATE;REAL_AMOUNT;COUPON_AMOUNT;METADATA;MKP_FEE_AMOUNT;FINANCING_FEE_AMOUNT;SHIPPING_FEE_AMOUNT;TAXES_AMOUNT;INSTALLMENTS;ORDER_ID;SHIPPING_ID;SHIPMENT_MODE;PACK_ID',
  `${PEDIDO};123;9;credit_card;master;MLB;SETTLEMENT;200.00;BRL;2026-12-02T10:00:00.000-03:00;-9.90;190.10;BRL;2026-12-02T10:00:00.000-03:00;190.10;0.00;"{""a"":1}";0.00;0.00;0.00;0.00;1;;;;`,
  `outra-loja;126;9;bank_transfer;pix;MLB;SETTLEMENT;80.00;BRL;2026-12-03T10:00:00.000-03:00;-0.79;79.21;BRL;2026-12-03T10:00:00.000-03:00;79.21;0.00;;0.00;0.00;0.00;0.00;1;;;;`,
  ';127;9;;;MLB;WITHDRAWAL;-300.00;BRL;2026-12-04T10:00:00.000-03:00;0.00;-300.00;BRL;2026-12-04T10:00:00.000-03:00;-300.00;0.00;;0.00;0.00;0.00;0.00;;;;;',
].join('\n');

test('CSV, centavos, período e referência da loja', () => {
  const l = lerCsv(LIBERACOES);
  assert.equal(l.length, 5);
  assert.equal(l[3].DESCRIPTION, 'payout, saque', 'aspas com vírgula dentro');
  const e = lerCsv('\uFEFF' + EXTRATO);
  assert.equal(e[0].METADATA, '{"a":1}', 'aspas duplas escapadas e separador ;');
  assert.equal(e[2].TRANSACTION_TYPE, 'WITHDRAWAL');
  assert.deepEqual(['190.10', '-9.90', '1.234,56', '', 'x', '1,234.50'].map(centavos), [19010, -990, 123456, 0, 0, 123450]);
  assert.deepEqual(periodoUtc('2026-11-01', '2026-11-30'), { begin_date: '2026-11-01T03:00:00Z', end_date: '2026-12-01T02:59:59Z' });
  assert.throws(() => periodoUtc('2026-01-01', '2026-03-15'), /60 dias/);
  assert.throws(() => periodoUtc('2026-11-30', '2026-11-01'), /depois/);
  assert.throws(() => periodoUtc('ontem', '2026-11-01'));
  assert.deepEqual(referenciaLoja(PEDIDO.toUpperCase()), { pedido: PEDIDO });
  assert.deepEqual(referenciaLoja('avulso-' + AVULSO), { avulso: AVULSO });
  assert.equal(referenciaLoja('MOCK-1'), null);
  assert.equal(resumoArquivo({ file_name: '../etc/passwd' }).arquivo, null, 'nome de arquivo estranho não vira caminho');
});

test('resumos: saldo inicial + liberado − saídas confere com a linha total; extrato por tipo', () => {
  const r = resumoLiberacoes(lerCsv(LIBERACOES));
  assert.deepEqual(r.resumo, { saldo_inicial: 100000, liberado: 23961, saidas: 30000, tarifas: 1039, saldo_calculado: 93961, total_relatorio: 93961, saldo_disponivel: null, quantidade: 3 });
  assert.equal(r.itens[0].tarifa, 990);
  const x = resumoExtrato(lerCsv(EXTRATO));
  assert.equal(x.resumo.bruto, 200_00 + 80_00 - 300_00);
  assert.equal(x.resumo.tarifa, 990 + 79);
  assert.equal(x.resumo.liquido, 19010 + 7921 - 30000);
  assert.deepEqual(x.resumo.por_tipo.WITHDRAWAL, { quantidade: 1, bruto: -30000, tarifa: 0, liquido: -30000 });
  assert.equal(x.resumo.por_tipo.SETTLEMENT.quantidade, 2);
});

test('cliente: caminhos e corpos da documentação, token só no cabeçalho, erros com mensagem', async () => {
  const chamadas = [];
  const respostas = {
    'GET /v1/account/release_report/config': () => new Response('{}', { status: 404 }),
    'POST /v1/account/release_report/config': () => new Response('{}', { status: 201 }),
    'GET /v1/account/settlement_report/list': () => Response.json([{ id: 1, file_name: 'a-2026.csv', begin_date: '2026-11-01T03:00:00Z', end_date: '2026-12-01T02:59:59Z', created_from: 'manual', date_created: '2026-12-01T10:00:00Z' },
      { id: 2, file_name: 'b-2026.csv', date_created: '2026-12-02T10:00:00Z', status: 'pending' }]),
    'POST /v1/account/settlement_report': () => new Response('', { status: 202 }),
    'GET /v1/account/settlement_report/a-2026.csv': () => new Response(EXTRATO),
    'GET /v1/account/release_report/list': () => new Response('{}', { status: 403 }),
  };
  const fetch = async (url, init) => {
    const u = new URL(url); const k = `${init.method} ${u.pathname}`;
    chamadas.push({ k, auth: init.headers.Authorization, corpo: init.body ? JSON.parse(init.body) : null, busca: u.search });
    return (respostas[k] ?? (() => new Response('{}', { status: 500 })))();
  };
  const mp = createMpRelatorios({ accessToken: 'APP_USR-segredo', fetch, base: 'https://mp.test' });
  assert.equal(createMpRelatorios({ accessToken: '' }), null);
  assert.equal(await mp.config('release_report'), null, '404 = ainda não configurado');
  await mp.configurar('release_report');
  assert.deepEqual(chamadas.at(-1).corpo, CONFIG_PADRAO.release_report);
  const lista = await mp.listar('settlement_report');
  assert.deepEqual(lista.map((x) => [x.arquivo, x.situacao]), [['b-2026.csv', 'pending'], ['a-2026.csv', 'processed']]);
  await mp.gerar('settlement_report', '2026-11-01', '2026-11-30');
  assert.deepEqual(chamadas.at(-1).corpo, { begin_date: '2026-11-01T03:00:00Z', end_date: '2026-12-01T02:59:59Z' });
  assert.match(await mp.baixar('settlement_report', 'a-2026.csv'), /^EXTERNAL_REFERENCE;/);
  await assert.rejects(mp.baixar('settlement_report', '../x.csv'), /inválido/);
  await assert.rejects(mp.listar('release_report'), (e) => e.status === 403 && /permissão/.test(e.message));
  await assert.rejects(mp.listar('payments'), /inválido/);
  assert.ok(chamadas.every((c) => c.auth === 'Bearer APP_USR-segredo' && !c.busca.includes('segredo')), 'token nunca vai na URL');
});

test('rota do painel: perfil, sem token, ler com pedido e Pix avulso ligados, auditoria', async (t) => {
  const ids = { 'token-dono': '00000000-0000-4000-8000-000000000001', 'token-atendimento': '00000000-0000-4000-8000-000000000002' };
  const papeis = { [ids['token-dono']]: 'superadmin', [ids['token-atendimento']]: 'atendimento' };
  const auditoria = [];
  const db = { query: async (sql, params = []) => {
    if (/FROM sports\.admins/.test(sql)) return { rows: papeis[params[0]] ? [{ role: papeis[params[0]] }] : [] };
    if (/INSERT INTO sports\.admin_audit/.test(sql)) { auditoria.push(params.slice(1)); return { rows: [] }; }
    if (/FROM sports\.orders/.test(sql)) return { rows: params[0].includes(PEDIDO) ? [{ id: PEDIDO, numero: '1042' }] : [] };
    if (/FROM sports\.pix_avulso/.test(sql)) return { rows: [{ id: AVULSO, description: 'Venda WhatsApp' }] };
    throw Error('sql inesperado: ' + sql);
  } };
  const auth = { getUser: async (tk) => (ids[tk] ? { data: { user: { id: ids[tk] } } } : { error: Error('x') }) };
  let mp = null;
  const app = express();
  app.use(createPainelRoutes({ db, auth, express, mpRelatorios: () => mp }));
  const server = app.listen(0); t.after(() => server.close());
  const post = async (tk, body) => { const r = await fetch(`http://127.0.0.1:${server.address().port}/api/painel/mercadopago`, { method: 'POST', headers: { Authorization: 'Bearer ' + tk, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return [r.status, await r.json()]; };

  assert.equal((await post('token-atendimento', { acao: 'listar', tipo: 'extrato' }))[0], 403, 'atendimento não vê o saldo da empresa');
  const [st, sem] = await post('token-dono', { acao: 'listar', tipo: 'extrato' });
  assert.equal(st, 503); assert.match(sem.mensagem, /MERCADOPAGO_ACCESS_TOKEN/);

  mp = createMpRelatorios({ accessToken: 'APP_USR-x', base: 'https://mp.test', fetch: async (url, init) => {
    const p = new URL(url).pathname;
    if (p.endsWith('/config')) return Response.json({});
    if (p.endsWith('/list')) return Response.json([{ file_name: 'l.csv', date_created: '2026-12-05T10:00:00Z' }]);
    if (p.endsWith('/l.csv')) return new Response(LIBERACOES);
    if (init.method === 'POST') return new Response('', { status: 409 });
    return new Response('', { status: 404 });
  } });
  assert.equal((await post('token-dono', { acao: 'listar', tipo: 'pagamentos' }))[0], 400);
  const [, lista] = await post('token-dono', { acao: 'listar', tipo: 'liberacoes' });
  assert.deepEqual([lista.configurado, lista.relatorios[0].arquivo], [true, 'l.csv']);
  const [s2, lido] = await post('token-dono', { acao: 'ler', tipo: 'liberacoes', arquivo: 'l.csv' });
  assert.equal(s2, 200);
  assert.equal(lido.resumo.saldo_calculado, 93961);
  assert.deepEqual(lido.itens.map((i) => [i.pedido, i.avulso, i.da_loja]), [['1042', null, true], [null, 'Venda WhatsApp', true], [null, null, false]]);
  const [s3, dup] = await post('token-dono', { acao: 'gerar', tipo: 'liberacoes', inicio: '2026-11-01', fim: '2026-11-30' });
  assert.equal(s3, 409); assert.match(dup.mensagem, /sendo gerado/);
  assert.equal(auditoria.length, 0, 'pedido recusado não é auditado');
});
