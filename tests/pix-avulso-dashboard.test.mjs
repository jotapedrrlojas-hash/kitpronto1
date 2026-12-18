import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import express from 'express';
import { createPixAvulsoPainel, parsePeriodo } from '../server/pix-avulso-painel.mjs';
import { somarSerie, misturarPagos } from '../admin-web/pix-dashboard.mjs';

const ADMIN = '11111111-1111-4111-8111-111111111111';
async function servidor(t, role = 'financeiro') {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`CREATE SCHEMA sports;
    CREATE TABLE sports.admins (subject_id uuid PRIMARY KEY, role text, active boolean DEFAULT true);
    CREATE TABLE sports.pix_avulso (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), provider text DEFAULT 'mercadopago', amount_cents int, description text, payer_name text, status text, paid_at timestamptz, created_at timestamptz DEFAULT now());`);
  await db.query('INSERT INTO sports.admins VALUES ($1, $2, true)', [ADMIN, role]);
  const pix = (cents, status, paid, desc = 'Troca') => db.query('INSERT INTO sports.pix_avulso (amount_cents, description, payer_name, status, paid_at) VALUES ($1, $2, $3, $4, $5)', [cents, desc, 'Ana', status, paid]);
  await pix(10000, 'paid', '2026-12-10T15:00:00Z');           // 10/12 em Brasília
  await pix(5000, 'paid', '2026-12-11T02:30:00Z', 'Frete');  // 23h30 de 10/12 em Brasília
  await pix(7000, 'paid', '2026-12-12T13:00:00Z', 'Sinal');
  await pix(9900, 'refunded', '2026-12-12T13:00:00Z');       // reembolsado não conta
  await pix(3000, 'pending', null);
  await pix(2000, 'paid', '2026-12-08T13:00:00Z');           // período anterior
  const app = express();
  app.use(createPixAvulsoPainel({ db, client: null, verifyToken: async (tk) => (tk === 'ok' ? ADMIN : null) }));
  const srv = app.listen(0);
  t.after(() => srv.close());
  const get = async (q, token = 'ok') => {
    const r = await fetch(`http://127.0.0.1:${srv.address().port}/api/painel/pix-avulso/resumo?${q}`, { headers: { Authorization: 'Bearer ' + token } });
    return { status: r.status, body: await r.json() };
  };
  return { get };
}

test('Dashboard: resumo dos Pix avulsos pagos no período (horário de Brasília, sem reembolsados)', async (t) => {
  const { get } = await servidor(t);
  const { status, body } = await get('inicio=2026-12-10&fim=2026-12-12&agrupamento=day');
  assert.equal(status, 200);
  assert.equal(body.recebido, 22000);
  assert.equal(body.quantidade, 3);
  assert.equal(body.anterior, 2000, 'período anterior de mesmo tamanho: 07 a 09/12');
  assert.deepEqual(body.serie, [{ periodo: '2026-12-10', recebido: 15000, pagamentos: 2 }, { periodo: '2026-12-12', recebido: 7000, pagamentos: 1 }]);
  assert.deepEqual(body.ultimos.map((u) => u.descricao), ['Sinal', 'Frete', 'Troca', 'Troca']);
  assert.equal((await get('inicio=2026-12-12&fim=2026-12-10')).status, 400);
  assert.equal((await get('inicio=2026-12-10&fim=2026-12-12', 'x')).status, 401);
});

test('Dashboard: perfil sem acesso à receita não lê o resumo; financeiro lê mas não gera Pix', async (t) => {
  assert.equal((await (await servidor(t, 'marketing')).get('inicio=2026-12-10&fim=2026-12-12')).status, 403);
  assert.deepEqual(parsePeriodo({ inicio: '2026-01-01', fim: '2027-02-01' }), null, 'até 367 dias');
});

test('Dashboard: série e últimos pagamentos juntam pedidos e Pix avulsos', () => {
  assert.deepEqual(somarSerie([{ periodo: '2026-12-10T00:00:00', recebido: '100', pagamentos: 1 }, { periodo: '2026-12-11', recebido: 50, pagamentos: 1 }],
    [{ periodo: '2026-12-10', recebido: 25, pagamentos: 1 }, { periodo: '2026-12-09', recebido: 5, pagamentos: 1 }]),
  [{ periodo: '2026-12-09', recebido: 5, pagamentos: 1 }, { periodo: '2026-12-10', recebido: 125, pagamentos: 2 }, { periodo: '2026-12-11', recebido: 50, pagamentos: 1 }]);
  const m = misturarPagos([{ numero: '10', pago: '2026-12-10T10:00:00Z' }, { numero: '9', pago: '2026-12-09T10:00:00Z' }],
    [{ descricao: 'Troca', nome: 'Ana', centavos: 100, pago: '2026-12-09T20:00:00Z' }], 2);
  assert.deepEqual(m.map((r) => r.numero), ['10', 'Troca']);
  assert.equal(m[1].avulso, true);
});
