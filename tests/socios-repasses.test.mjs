import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

// Um banco com todas as migrações, clonado para cada teste.
let modelo;
const ids = Object.fromEntries(['dono', 'loja', 'financeiro', 'gerente', 'atendimento', 'marketing', 'estoque', 'inativo'].map((p) => [p, randomUUID()]));
before(async () => {
  modelo = new PGlite();
  await modelo.exec("create role anon; create role authenticated; create schema auth; create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;");
  const dir = new URL('../db/migrations/', import.meta.url);
  for (const n of (await readdir(dir)).filter((s) => s.endsWith('.sql')).sort()) await modelo.exec(await readFile(new URL(n, dir), 'utf8'));
  for (const [p, id] of Object.entries(ids)) {
    await modelo.query('insert into sports.admins (subject_id, role, active) values ($1, $2, $3)',
      [id, { dono: 'superadmin', loja: 'store_admin', inativo: 'financeiro' }[p] ?? p, p !== 'inativo']);
  }
  await modelo.exec(`
    INSERT INTO sports.categories (name, slug) VALUES ('Campo S', 'campo-soc') ON CONFLICT DO NOTHING;
    INSERT INTO sports.products (category_id, name, slug, published_at) SELECT id, 'Chuteira', 'soc-a', now() FROM sports.categories WHERE slug = 'campo-soc';
    INSERT INTO sports.variants (product_id, sku, size_label, color_label, price_cents, active, unlimited_stock, cost_cents)
      SELECT id, 'soc-a-40', '40', 'Preta', 300000, true, true, 180000 FROM sports.products WHERE slug = 'soc-a';
    INSERT INTO sports.variants (product_id, sku, size_label, color_label, price_cents, active, unlimited_stock)
      SELECT id, 'soc-a-41', '41', 'Preta', 300000, true, true FROM sports.products WHERE slug = 'soc-a';`);
});
after(() => modelo?.close());

const hojeSP = new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
/** Mês relativo ao atual: mes(0) = atual, mes(-1) = anterior. */
const mes = (n) => { const [a, m] = hojeSP.split('-').map(Number); return new Date(Date.UTC(a, m - 1 + n, 1)).toISOString().slice(0, 7); };
const dia = (n, d = 10) => `${mes(n)}-${String(d).padStart(2, '0')}`;
const instante = (d, h = '12:00:00') => `${d}T${h}-03:00`;

async function cenario(t, { socios = [['Ana', 6000], ['Bruno', 4000]], frete = 0, taxas = [0, 0] } = {}) {
  const db = await modelo.clone();
  t.after(() => db.close());
  await db.query('update sports.ads_config set frete_custo_cents = $1, taxa_pix_bp = $2, taxa_cartao_bp = $3', [frete, ...taxas]);
  const rpc = async (acao, dados = {}, quem = ids.dono) => db.transaction(async (tx) => {
    await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [quem ?? '']);
    await tx.query('set local role authenticated');
    return (await tx.query('select public.sc_socios($1, $2) r', [acao, JSON.stringify(dados)])).rows[0].r;
  });
  const s = {};
  for (const [nome] of socios) s[nome] = (await rpc('salvar_socio', { nome })).id;
  if (socios.length) await rpc('salvar_divisao', { mes: mes(-6), itens: socios.map(([n, bp]) => ({ id: s[n], percentual_bp: bp })) });
  const lancar = async (tipo, valor_cents, d, extra = {}, quem) => { const id = extra.id ?? randomUUID(); await rpc('lancar', { id, tipo, valor_cents, dia: d, ...extra }, quem); return id; };
  /** Venda manual paga (sem taxa de gateway). Valor = total do pedido; custo pelo SKU. */
  const venda = async ({ valor = 300000, d = dia(-1), sku = 'soc-a-40', provedor = 'manual', metodo = 'pix', quando = instante(d) } = {}) => {
    const { rows: [o] } = await db.query("INSERT INTO sports.orders (status, subtotal_cents, shipping_cents, created_at) VALUES ('confirmed', $1, 0, $2) RETURNING id, order_number::text numero", [valor, quando]);
    await db.query(`INSERT INTO sports.order_items (order_id, variant_id, sku_snapshot, product_snapshot, size_snapshot, color_snapshot, quantity, unit_price_cents)
      SELECT $1, id, sku, 'Chuteira', size_label, 'Preta', 1, $2 FROM sports.variants WHERE sku = $3`, [o.id, valor, sku]);
    const { rows: [p] } = await db.query(`INSERT INTO sports.payments (order_id, provider, provider_charge_id, idempotency_key, amount_cents, status, expires_at, paid_at, method)
      VALUES ($1, $2, $3, $4, $5, 'paid', now(), $6, $7) RETURNING id`, [o.id, provedor, randomUUID(), randomUUID(), valor, quando, metodo]);
    return { ...o, pagamento: p.id };
  };
  const estornar = async (v, quando) => {
    await db.query("UPDATE sports.payments SET status = 'refunded' WHERE id = $1", [v.pagamento]);
    await db.query("INSERT INTO sports.payment_events (provider, event_id, payment_id, event_type, received_at) VALUES ('manual', $1, $2, 'refunded', $3)", [randomUUID(), v.pagamento, quando]);
  };
  const pix = async (valor, d = dia(-1)) => (await db.query(`INSERT INTO sports.pix_avulso (amount_cents, description, payer_email, status, paid_at)
    VALUES ($1, 'Venda WhatsApp', 'a@x.test', 'paid', $2) RETURNING id`, [valor, instante(d)])).rows[0].id;
  const resumo = (m = mes(-1), quem) => rpc('resumo', { mes: m }, quem);
  const fechar = async (m = mes(-1), extra = {}) => rpc('fechar', { mes: m, lucro_visto: String((await resumo(m)).apuracao.lucro), ...extra });
  const acerto = async (nome) => (await resumo()).acerto.find((x) => x.nome === nome);
  return { db, rpc, s, lancar, venda, estornar, pix, resumo, fechar, acerto };
}

test('R$ 3.000 em vendas e R$ 1.800 de custo: lucro de R$ 1.200, 60/40 = 720 e 480; com R$ 300 pagos faltam R$ 420', async (t) => {
  const c = await cenario(t);
  await c.venda();
  const r = await c.resumo();
  assert.equal(r.apuracao.receita, 300000);
  assert.equal(r.apuracao.custo_produtos, 180000);
  assert.equal(r.apuracao.lucro, 120000);
  assert.deepEqual([r.apuracao.provisorio, r.apuracao.pendencias], [false, []]);
  assert.deepEqual(r.partes.map((p) => [p.nome, p.valor]), [['Ana', 72000], ['Bruno', 48000]]);
  assert.equal((await c.acerto('Ana')).lucro, 0, 'antes de fechar ninguém tem lucro a receber');
  await c.fechar();
  await c.lancar('repasse', 30000, hojeSP, { socio: c.s.Ana });
  const ana = await c.acerto('Ana'), bruno = await c.acerto('Bruno');
  assert.deepEqual([ana.lucro, ana.repassado, ana.saldo_lucro, ana.a_pagar], [72000, 30000, 42000, 42000]);
  assert.deepEqual([bruno.lucro, bruno.a_pagar], [48000, 48000]);
  await c.lancar('repasse', 12000, hojeSP, { socio: c.s.Ana });
  assert.equal((await c.acerto('Ana')).a_pagar, 30000, 'segundo pagamento parcial');
  await assert.rejects(c.lancar('repasse', 30001, hojeSP, { socio: c.s.Ana }), /passa do lucro a receber \(R\$ 300,00\)/);
  await c.lancar('repasse', 30001, hojeSP, { socio: c.s.Ana, antecipacao: true });
  const adiantado = await c.acerto('Ana');
  assert.deepEqual([adiantado.saldo_lucro, adiantado.a_pagar], [-1, 0]);
});

test('registrar repasse não mexe em pedidos, pagamentos nem Pix', async (t) => {
  const c = await cenario(t);
  await c.venda(); await c.fechar();
  const foto = async () => (await c.db.query("select (select jsonb_agg(p order by id) from sports.payments p) a, (select jsonb_agg(p order by id) from sports.pix_avulso p) b, (select jsonb_agg(o order by id) from sports.orders o) c")).rows[0];
  const antes = await foto();
  await c.lancar('repasse', 10000, hojeSP, { socio: c.s.Ana });
  assert.deepEqual(await foto(), antes);
});

test('aporte não é receita; devolução não passa do investido', async (t) => {
  const c = await cenario(t);
  await c.venda();
  const aporte = await c.lancar('aporte', 500000, dia(-1), { socio: c.s.Ana });
  assert.equal((await c.resumo()).apuracao.lucro, 120000);
  assert.equal((await c.resumo()).apuracao.receita, 300000);
  await assert.rejects(c.lancar('devolucao_aporte', 500001, hojeSP, { socio: c.s.Ana }), /passa do valor investido/);
  await c.lancar('devolucao_aporte', 200000, dia(-1, 20), { socio: c.s.Ana });
  assert.equal((await c.resumo()).apuracao.lucro, 120000);
  assert.equal((await c.acerto('Ana')).investido, 300000);
  await assert.rejects(c.rpc('anular', { id: aporte, motivo: 'lançado errado' }), /já foi devolvida/);
});

test('despesa paga pelo sócio entra uma vez no resultado; reembolso só reduz o pendente', async (t) => {
  const c = await cenario(t);
  await c.venda();
  const desp = await c.lancar('despesa_socio', 20000, dia(-1), { socio: c.s.Bruno, categoria: 'embalagem', observacao: 'Caixas' });
  assert.equal((await c.resumo()).apuracao.lucro, 100000);
  assert.equal((await c.acerto('Bruno')).reembolso_pendente, 20000);
  await c.lancar('reembolso', 15000, dia(-1, 15), { despesa: desp });
  assert.equal((await c.resumo()).apuracao.lucro, 100000, 'o reembolso não conta a despesa de novo');
  assert.equal((await c.acerto('Bruno')).reembolso_pendente, 5000);
  await assert.rejects(c.lancar('reembolso', 5001, hojeSP, { despesa: desp }), /passa do que falta desta despesa \(R\$ 50,00\)/);
  await assert.rejects(c.rpc('anular', { id: desp, motivo: 'lançada errada' }), /já tem reembolso/);
  await c.lancar('reembolso', 5000, hojeSP, { despesa: desp });
  const b = await c.acerto('Bruno');
  assert.deepEqual([b.reembolso_pendente, b.a_pagar], [0, 0]);
  // Estoque e anúncios já entram pelo cálculo automático: só geram o reembolso.
  await c.lancar('despesa_socio', 70000, dia(-1), { socio: c.s.Ana, categoria: 'estoque', observacao: 'Compra de pares' });
  assert.equal((await c.resumo()).apuracao.lucro, 100000);
  assert.equal((await c.acerto('Ana')).reembolso_pendente, 70000);
  await assert.rejects(c.lancar('despesa_empresa', 100, dia(-1), { categoria: 'anuncios', observacao: 'TikTok' }), /já entra no resultado/);
  // Aporte, reembolso, devolução e repasse nunca podem ser marcados como resultado (regra do banco).
  await assert.rejects(c.db.query(`insert into sports.socios_lancamentos (id, tipo, socio_id, valor_cents, dia, entra_no_resultado) values ($1, 'aporte', $2, 1, '2026-01-01', true)`, [randomUUID(), c.s.Ana]), /check/);
});

test('mês com prejuízo: ninguém recebe, o prejuízo é abatido do lucro seguinte', async (t) => {
  const c = await cenario(t);
  await c.venda({ valor: 100000, d: dia(-2) }); // custo 1.800 → prejuízo de 800
  const r = await c.resumo(mes(-2));
  assert.equal(r.apuracao.lucro, -80000);
  assert.deepEqual(r.partes.map((p) => p.valor), [0, 0]);
  await assert.rejects(c.fechar(mes(-2), { reserva_cents: 1 }), /reserva passa do lucro/);
  await c.fechar(mes(-2));
  assert.equal((await c.acerto('Ana')).lucro, 0);
  await c.venda({ d: dia(-1) }); // lucro 1.200 − 800 = 400
  const s = await c.resumo();
  assert.deepEqual([s.prejuizo_anterior, s.disponivel], [80000, 40000]);
  await c.fechar();
  assert.deepEqual([(await c.acerto('Ana')).lucro, (await c.acerto('Bruno')).lucro], [24000, 16000]);
  assert.equal((await c.resumo()).meses[0].prejuizo_final, 0);
});

test('estorno: no mesmo mês abate a venda; de mês fechado entra no mês em que aconteceu', async (t) => {
  const c = await cenario(t);
  const v = await c.venda({ d: dia(-2) });
  await c.venda({ d: dia(-2) });
  await c.fechar(mes(-2));
  await c.estornar(v, instante(dia(-1, 5)));
  await c.venda({ d: dia(-1) });
  await c.venda({ d: dia(-1) });
  const fechado = await c.resumo(mes(-2));
  assert.deepEqual([fechado.apuracao.estornos, fechado.apuracao.lucro], [0, 240000], 'mês fechado não muda');
  const r = await c.resumo();
  assert.equal(r.apuracao.estornos, 300000);
  assert.equal(r.apuracao.vendas_loja, 600000);
  assert.equal(r.apuracao.lucro, 600000 - 300000 - 360000, 'o custo do produto estornado não volta');
  await c.fechar();
  assert.equal((await c.resumo(mes(0))).apuracao.estornos, 0, 'o estorno não repete no mês seguinte');

  const d = await cenario(t);
  const mesmo = await d.venda();
  await d.estornar(mesmo, instante(dia(-1, 20)));
  const a = (await d.resumo()).apuracao;
  assert.deepEqual([a.vendas_loja, a.estornos, a.receita, a.lucro], [300000, 300000, 0, -180000]);
});

test('estorno manual e parcial: não soma com o automático do gateway', async (t) => {
  const c = await cenario(t);
  const v = await c.venda();
  await assert.rejects(c.lancar('estorno', 300001, dia(-1), { pedido: v.numero }), /passa do valor pago/);
  await c.lancar('estorno', 50000, dia(-1, 12), { pedido: v.numero });
  assert.equal((await c.resumo()).apuracao.estornos, 50000);
  await c.estornar(v, instante(dia(-1, 20)));
  assert.equal((await c.resumo()).apuracao.estornos, 300000, 'o automático só completa a diferença');
  await assert.rejects(c.lancar('estorno', 100, dia(-1), { pedido: v.numero }), /já veio do gateway/);
});

test('Pix avulso de um pedido manual não conta como segunda venda', async (t) => {
  const c = await cenario(t);
  const v = await c.venda();
  const p = await c.pix(300000);
  let r = await c.resumo();
  assert.equal(r.apuracao.receita, 600000, 'até classificar, conta como venda, e o resultado é provisório');
  assert.equal(r.apuracao.provisorio, true);
  assert.equal(r.pix[0].sugestao, v.numero, 'sugere o pedido manual de mesmo valor');
  await assert.rejects(c.rpc('classificar_pix', { id: p, situacao: 'pedido', pedido: '99999999' }), /Pedido não encontrado/);
  await c.rpc('classificar_pix', { id: p, situacao: 'pedido', pedido: v.numero });
  r = await c.resumo();
  assert.deepEqual([r.apuracao.receita, r.apuracao.lucro, r.apuracao.provisorio], [300000, 120000, false]);
  assert.equal(r.relatorios, 600000, 'a tela Relatórios continua somando os dois');
  const outro = await c.pix(100);
  await assert.rejects(c.rpc('classificar_pix', { id: outro, situacao: 'pedido', pedido: v.numero }), /faria a venda sumir/);
  await c.rpc('classificar_pix', { id: outro, situacao: 'nao_venda' });
  assert.equal((await c.resumo()).apuracao.receita, 300000);
  const venda = await c.pix(10000);
  await c.rpc('classificar_pix', { id: venda, situacao: 'venda' });
  assert.deepEqual((await c.resumo()).apuracao.pendencias.map((x) => x.chave), ['pix_sem_custo', 'sem_taxa'], 'o Pix avulso passa pelo gateway: sem taxa informada, também avisa');
  await c.rpc('classificar_pix', { id: venda, situacao: 'venda', custo_cents: '4000' });
  assert.equal((await c.resumo()).apuracao.lucro, 120000 + 6000);
  // Pix do pedido devolvido depois: o pagamento manual não muda, então o estorno vem do Pix.
  await c.db.query("update sports.pix_avulso set status = 'refunded', updated_at = $2 where id = $1", [p, instante(dia(-1, 25))]);
  assert.equal((await c.resumo()).apuracao.estornos, 300000);
});

test('custo faltando deixa o resultado provisório e fechar exige confirmação', async (t) => {
  const c = await cenario(t, { frete: null });
  await c.venda({ sku: 'soc-a-41', provedor: 'mercadopago' });
  const r = await c.resumo();
  assert.equal(r.apuracao.provisorio, true);
  assert.deepEqual(r.apuracao.pendencias.map((x) => x.chave), ['sem_custo', 'sem_taxa', 'sem_frete']);
  await assert.rejects(c.fechar(), /provisório/);
  await c.rpc('salvar_mes', { mes: mes(-1), taxas_cents: '2970', frete_cents: '2500' });
  await c.db.query('update sports.variants set cost_cents = 100000 where sku = $1', ['soc-a-41']);
  const ok = await c.resumo();
  assert.deepEqual([ok.apuracao.provisorio, ok.apuracao.lucro], [false, 300000 - 100000 - 2970 - 2500]);
  await assert.rejects(c.rpc('fechar', { mes: mes(-1), lucro_visto: '1' }), /números mudaram/);
  await c.db.query('update sports.variants set cost_cents = null where sku = $1', ['soc-a-41']);
  await c.fechar(mes(-1), { aceitar_provisorio: true });
  assert.equal((await c.resumo()).fechamento.provisorio, true);
  assert.equal((await c.resumo(mes(0))).apuracao.provisorio, true, 'mês em andamento é sempre provisório');
  await assert.rejects(c.fechar(mes(0), { aceitar_provisorio: true }), /depois que terminar/);
});

test('percentuais: só 100%, sem repetir sócio, conferido também pelo banco', async (t) => {
  const c = await cenario(t);
  const div = (itens, m = mes(0)) => c.rpc('salvar_divisao', { mes: m, itens });
  await assert.rejects(div([{ id: c.s.Ana, percentual_bp: 6000 }, { id: c.s.Bruno, percentual_bp: 3999 }]), /somam 99,99%\. Precisam somar 100%/);
  await assert.rejects(div([{ id: c.s.Ana, percentual_bp: 6000 }, { id: c.s.Bruno, percentual_bp: 4001 }]), /somar 100%/);
  await assert.rejects(div([{ id: c.s.Ana, percentual_bp: 5000 }, { id: c.s.Ana, percentual_bp: 5000 }]), /duas vezes/);
  await assert.rejects(div([]), /percentual de cada sócio/);
  await assert.rejects(div([{ id: c.s.Ana, percentual_bp: 0 }, { id: c.s.Bruno, percentual_bp: 10000 }]), /inválido/);
  await assert.rejects(c.db.query('update sports.socios_divisao_itens set percentual_bp = 5000 where socio_id = $1', [c.s.Ana]), /somar 100%/);
  await assert.rejects(c.db.query("insert into sports.socios_divisoes (vigencia) values ('2030-01-01')"), /somar 100%/);
  await assert.rejects(c.rpc('salvar_socio', { id: c.s.Ana, nome: 'Ana', ativo: false }), /está na divisão/);
});

test('mês fechado preserva números e percentuais; correção fica registrada', async (t) => {
  const c = await cenario(t);
  await c.venda();
  await c.fechar(mes(-1), { reserva_cents: 20000 });
  const antes = await c.resumo();
  assert.deepEqual(antes.partes.map((p) => [p.percentual_bp, p.valor]), [[6000, 60000], [4000, 40000]]);
  assert.equal(antes.reserva_total, 20000);

  // Muda tudo em volta: custo, percentuais, nome, venda atrasada.
  await c.db.query("update sports.variants set cost_cents = 1 where sku = 'soc-a-40'");
  await c.rpc('salvar_divisao', { mes: mes(0), itens: [{ id: c.s.Ana, percentual_bp: 1000 }, { id: c.s.Bruno, percentual_bp: 9000 }] });
  await c.rpc('salvar_socio', { id: c.s.Ana, nome: 'Ana Maria' });
  await c.venda({ d: dia(-1, 28) });
  const depois = await c.resumo();
  assert.deepEqual([depois.apuracao, depois.partes, depois.fechamento], [antes.apuracao, antes.partes, antes.fechamento]);
  const atual = (await c.resumo(mes(0))).apuracao;
  assert.deepEqual([atual.vendas_loja, atual.atrasados], [300000, 1], 'a venda atrasada vai para o mês aberto, uma vez só');

  await assert.rejects(c.rpc('salvar_divisao', { mes: mes(-1), itens: [{ id: c.s.Ana, percentual_bp: 10000 }] }), /já foi fechado/);
  await assert.rejects(c.lancar('despesa_empresa', 100, dia(-1), { categoria: 'outras', observacao: 'x' }), /já foi fechado/);
  await assert.rejects(c.rpc('salvar_mes', { mes: mes(-1), taxas_cents: '1' }), /já foi fechado/);
  await assert.rejects(c.fechar(), /já foi fechado|mudaram/);
  for (const sql of ['update sports.socios_fechamentos set lucro_cents = 1', 'delete from sports.socios_fechamento_partes', 'update sports.socios_fechamento_partes set percentual_bp = 1']) {
    await assert.rejects(c.db.query(sql), /não pode ser alterado/);
  }

  await assert.rejects(c.rpc('reabrir', { mes: mes(-1), motivo: '' }), /motivo/);
  await c.rpc('reabrir', { mes: mes(-1), motivo: 'Custo do produto estava errado' });
  const reaberto = await c.resumo();
  assert.equal(reaberto.situacao, 'a_fechar');
  assert.deepEqual(reaberto.versoes.map((v) => [v.lucro, v.motivo]), [[120000, 'Custo do produto estava errado']]);
  assert.equal(reaberto.apuracao.vendas_loja, 600000);
  await c.fechar();
  assert.equal((await c.db.query('select count(*)::int n from sports.socios_fechamentos')).rows[0].n, 2, 'a versão antiga continua guardada');
  const { rows } = await c.db.query("select action, depois from sports.admin_audit where action in ('socios.fechar', 'socios.reabrir') order by id");
  assert.deepEqual(rows.map((r) => r.action), ['socios.fechar', 'socios.reabrir', 'socios.fechar']);
});

test('meses em ordem: não pula mês e só reabre o último', async (t) => {
  const c = await cenario(t);
  await c.venda({ d: dia(-3) });
  await c.fechar(mes(-3));
  await assert.rejects(c.fechar(mes(-1)), /em ordem/);
  await c.fechar(mes(-2));
  await assert.rejects(c.rpc('reabrir', { mes: mes(-3), motivo: 'quero mudar' }), /último mês/);
});

test('mês pelo fuso de Brasília', async (t) => {
  const c = await cenario(t);
  await c.venda({ quando: `${mes(0)}-01T02:30:00Z` }); // 23h30 do último dia do mês anterior
  assert.equal((await c.resumo()).apuracao.vendas_loja, 300000);
  assert.equal((await c.resumo(mes(0))).apuracao.vendas_loja, 0);
});

test('centavo que sobra: a soma das partes é sempre o total', async (t) => {
  const c = await cenario(t, { socios: [['Ana', 3333], ['Bruno', 3333], ['Caio', 3334]] });
  const { rows: [d] } = await c.db.query('select id from sports.socios_divisoes');
  for (const total of [0, 1, 2, 100, 101, 9999, 120001, 99999999999]) {
    const { rows } = await c.db.query('select nome, valor_cents::text v from sports.socios_dividir($1, $2)', [total, d.id]);
    assert.equal(rows.reduce((s, r) => s + Number(r.v), 0), total);
  }
  const { rows } = await c.db.query('select nome, valor_cents::int v from sports.socios_dividir(100, $1)', [d.id]);
  assert.deepEqual(rows.map((r) => [r.nome, r.v]), [['Caio', 34], ['Ana', 33], ['Bruno', 33]]);
});

test('acesso: só a permissão financeira; percentuais e fechamento só para administradores', async (t) => {
  const c = await cenario(t);
  for (const p of ['gerente', 'atendimento', 'marketing', 'estoque', 'inativo']) {
    for (const acao of ['resumo', 'extrato', 'lancar', 'comprovante', 'fechar']) await assert.rejects(c.rpc(acao, {}, ids[p]), (e) => e.code === '42501', `${p} ${acao}`);
  }
  await assert.rejects(c.rpc('resumo', {}, null), (e) => e.code === '42501');
  const acesso = await c.db.transaction(async (tx) => {
    const r = {};
    for (const p of Object.keys(ids).filter((x) => x !== 'inativo')) {
      await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [ids[p]]);
      r[p] = (await tx.query("select public.sc_painel('acesso', '{}') r")).rows[0].r.includes('financeiro');
    }
    return r;
  });
  assert.deepEqual(Object.keys(acesso).filter((p) => acesso[p]), ['dono', 'loja', 'financeiro'], 'a lista da função é a mesma permissão "financeiro" do painel');
  assert.equal((await c.resumo(mes(-1), ids.financeiro)).gestor, false);
  assert.equal((await c.resumo(mes(-1), ids.loja)).gestor, true);
  await c.lancar('aporte', 100, hojeSP, { socio: c.s.Ana }, ids.financeiro);
  for (const [acao, d] of [['salvar_socio', { nome: 'Zeca' }], ['salvar_divisao', { mes: mes(0), itens: [] }], ['fechar', { mes: mes(-1) }], ['reabrir', { mes: mes(-1) }]]) {
    await assert.rejects(c.rpc(acao, d, ids.financeiro), (e) => e.code === '42501', acao);
  }
  for (const papel of ['anon', 'authenticated']) {
    for (const tabela of ['socios', 'socios_lancamentos', 'socios_comprovantes', 'socios_fechamentos']) {
      await assert.rejects(c.db.transaction(async (tx) => { await tx.query('set local role ' + papel); await tx.query('select * from sports.' + tabela); }), /permission denied/);
    }
  }
  await assert.rejects(c.db.transaction(async (tx) => { await tx.query('set local role anon'); await tx.query("select public.sc_socios('resumo')"); }), /permission denied/);
});

test('comprovante: privado, tipo conferido pelo conteúdo e acesso registrado', async (t) => {
  const c = await cenario(t);
  const id = await c.lancar('aporte', 100, hojeSP, { socio: c.s.Ana });
  const pdf = Buffer.from('%PDF-1.4 comprovante de teste ' + 'x'.repeat(200));
  const { id: doc } = await c.rpc('anexar', { id, nome: 'pix <b>.pdf', conteudo: pdf.toString('base64') });
  const r = await c.rpc('comprovante', { id: doc });
  assert.equal(r.tipo, 'application/pdf');
  assert.equal(r.nome, 'pix _b_.pdf');
  assert.deepEqual(Buffer.from(r.conteudo, 'base64'), pdf);
  await assert.rejects(c.rpc('anexar', { id, nome: 'a.pdf', conteudo: Buffer.from('<html><script>alert(1)</script>').toString('base64') }), /PDF, JPG, PNG ou WebP/);
  await assert.rejects(c.rpc('anexar', { id, nome: 'a.pdf', conteudo: '***************** nada' }), /inválido/);
  await assert.rejects(c.rpc('comprovante', { id: doc }, ids.gerente), (e) => e.code === '42501');
  const x = (await c.rpc('extrato')).find((e) => e.id === id);
  assert.deepEqual(Object.keys(x.comprovantes[0]).sort(), ['id', 'nome', 'tipo'], 'o extrato não leva o arquivo nem um endereço');
  const { rows } = await c.db.query("select action, depois from sports.admin_audit where action like 'socios.comprovante%' order by id");
  assert.deepEqual(rows.map((a) => a.action), ['socios.comprovante', 'socios.comprovante_ver']);
  assert.ok(!JSON.stringify(rows).includes(pdf.toString('base64').slice(0, 20)));
});

test('clique repetido não duplica; anulado sai da conta e continua no extrato', async (t) => {
  const c = await cenario(t);
  const id = randomUUID();
  await c.lancar('aporte', 1000, hojeSP, { id, socio: c.s.Ana });
  assert.equal((await c.rpc('lancar', { id, tipo: 'aporte', valor_cents: 1000, dia: hojeSP, socio: c.s.Ana })).repetido, true);
  await assert.rejects(c.lancar('aporte', 2000, hojeSP, { id, socio: c.s.Ana }), /outros dados/);
  assert.equal((await c.acerto('Ana')).investido, 1000);
  await assert.rejects(c.rpc('anular', { id, motivo: '' }), /motivo/);
  await c.rpc('anular', { id, motivo: 'valor digitado errado' });
  assert.equal((await c.acerto('Ana')).investido, 0);
  assert.equal((await c.rpc('extrato', { socio: c.s.Ana }))[0].anulado_motivo, 'valor digitado errado');
  for (const [valor, d, erro] of [[0, hojeSP, /maior que zero/], [-5, hojeSP, /maior que zero/], [1.5, hojeSP, /maior que zero/], [100, '2999-01-01', /futuro/]]) {
    await assert.rejects(c.lancar('aporte', valor, d, { socio: c.s.Ana }), erro);
  }
});

test('mesmas regras de Relatórios: faturamento, custo, taxas, envio e anúncios batem', async (t) => {
  const c = await cenario(t, { frete: 2000, taxas: [99, 499] });
  await c.db.query("insert into sports.ads_gastos_manuais (plataforma, campanha, dia, valor_cents) values ('meta', 'x', $1, 7000)", [dia(-1)]);
  await c.venda({ provedor: 'mercadopago', metodo: 'cartao' });
  await c.venda({ valor: 259990, provedor: 'mercadopago' });
  await c.pix(33333);
  const a = (await c.resumo()).apuracao;
  const fim = new Date(Date.UTC(...mes(0).split('-').map((x, i) => Number(x) - i), 0)).toISOString().slice(0, 10);
  const g = await c.db.transaction(async (tx) => {
    await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [ids.dono]);
    return (await tx.query("select public.sc_relatorios('geral', $1) r", [JSON.stringify({ inicio: dia(-1, 1), fim })])).rows[0].r;
  });
  assert.equal(a.receita, g.pedidos_valor + g.pix_avulso);
  assert.deepEqual([a.custo_produtos, a.taxas, a.frete, a.anuncios], [g.custo_produtos, g.taxas, g.frete, g.anuncios]);
});

test('reversão da 060 remove tudo e a migração roda de novo', async (t) => {
  const c = await cenario(t);
  await c.venda(); await c.fechar();
  await c.db.exec(await readFile(new URL('../db/reverter/060_socios_repasses_down.sql', import.meta.url), 'utf8'));
  const { rows: [r] } = await c.db.query("select (select count(*)::int from pg_class k join pg_namespace n on n.oid = k.relnamespace where n.nspname = 'sports' and k.relname like 'socios%') tabelas, (select count(*)::int from pg_proc where proname like '%socios%') funcoes, (select count(*)::int from sports.payments) pagamentos");
  assert.deepEqual(r, { tabelas: 0, funcoes: 0, pagamentos: 1 });
  await c.db.exec(await readFile(new URL('../db/migrations/060_socios_repasses.sql', import.meta.url), 'utf8'));
});
