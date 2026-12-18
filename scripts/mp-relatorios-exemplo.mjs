// SÓ PARA O AMBIENTE LOCAL (scripts/dev-local.mjs): imita as respostas documentadas dos relatórios do Mercado Pago
// para a aba Pagamentos → Mercado Pago poder ser vista sem uma conta real. As linhas saem dos pagamentos pagos do
// banco local, e o painel mostra o selo "Exemplo local". Nunca é usado em produção (server/app.mjs não importa isto).
import { createMpRelatorios } from '../server/mercadopago-relatorios.mjs';

export function mpRelatoriosExemplo(db) {
  const configurado = new Set();
  const gerados = { release_report: [], settlement_report: [] };
  const json = (status, corpo) => new Response(JSON.stringify(corpo), { status, headers: { 'Content-Type': 'application/json' } });
  async function pagos(inicio, fim) {
    const { rows } = await db.query(`SELECT o.id::text AS ref, p.amount_cents, p.paid_at, COALESCE(p.method, 'pix') AS forma FROM sports.payments p JOIN sports.orders o ON o.id = p.order_id
      WHERE p.status = 'paid' AND p.paid_at BETWEEN $1 AND $2 ORDER BY p.paid_at`, [inicio, fim]).catch(() => ({ rows: [] }));
    const av = await db.query(`SELECT 'avulso-' || id AS ref, amount_cents, paid_at, 'pix' AS forma FROM sports.pix_avulso WHERE status = 'paid' AND paid_at BETWEEN $1 AND $2`, [inicio, fim]).catch(() => ({ rows: [] }));
    return [...rows, ...av.rows];
  }
  const v = (c) => (c / 100).toFixed(2);
  async function csv(tipo, item) {
    const linhas = await pagos(item.begin_date, item.end_date);
    if (tipo === 'release_report') {
      const out = ['DATE,SOURCE_ID,EXTERNAL_REFERENCE,RECORD_TYPE,DESCRIPTION,NET_CREDIT_AMOUNT,NET_DEBIT_AMOUNT,GROSS_AMOUNT,MP_FEE_AMOUNT,FINANCING_FEE_AMOUNT,SHIPPING_FEE_AMOUNT,TAXES_AMOUNT,COUPON_AMOUNT,INSTALLMENTS,PAYMENT_METHOD',
        `${item.begin_date},,,initial_available_balance,,1250.00,0.00,,,,,,,,`];
      let saldo = 125000;
      linhas.forEach((l, i) => {
        const taxa = Math.round(l.amount_cents * (l.forma === 'cartao' ? 0.0499 : 0.0099));
        saldo += l.amount_cents - taxa;
        out.push(`${new Date(l.paid_at).toISOString()},${9000000000 + i},${l.ref},release,payment,${v(l.amount_cents - taxa)},0.00,${v(l.amount_cents)},-${v(taxa)},0.00,0.00,0.00,0.00,1,${l.forma === 'cartao' ? 'master' : 'pix'}`);
      });
      out.push(`${item.end_date},,,release,payout,0.00,500.00,,,,,,,,`);
      saldo -= 50000;
      out.push(`${item.end_date},,,total,,${v(saldo)},0.00,,,,,,,,`);
      return out.join('\n');
    }
    const out = ['EXTERNAL_REFERENCE;SOURCE_ID;PAYMENT_METHOD_TYPE;PAYMENT_METHOD;TRANSACTION_TYPE;TRANSACTION_AMOUNT;TRANSACTION_DATE;FEE_AMOUNT;SETTLEMENT_NET_AMOUNT;SETTLEMENT_DATE;REAL_AMOUNT;INSTALLMENTS'];
    linhas.forEach((l, i) => {
      const taxa = Math.round(l.amount_cents * (l.forma === 'cartao' ? 0.0499 : 0.0099));
      const d = new Date(l.paid_at).toISOString();
      out.push(`${l.ref};${9000000000 + i};${l.forma === 'cartao' ? 'credit_card' : 'bank_transfer'};${l.forma === 'cartao' ? 'master' : 'pix'};SETTLEMENT;${v(l.amount_cents)};${d};-${v(taxa)};${v(l.amount_cents - taxa)};${d};${v(l.amount_cents - taxa)};1`);
    });
    out.push(`;8999999999;;;WITHDRAWAL;-500.00;${item.end_date};0.00;-500.00;${item.end_date};-500.00;`);
    return out.join('\n');
  }
  async function fetchExemplo(url, { method = 'GET', body } = {}) {
    const m = /\/v1\/account\/(release_report|settlement_report)(\/.*)?$/.exec(new URL(url).pathname);
    if (!m) return json(404, {});
    const [, tipo, resto = ''] = m;
    if (resto === '/config') {
      if (method === 'POST') { configurado.add(tipo); return json(201, { file_name_prefix: 'exemplo', scheduled: false }); }
      return configurado.has(tipo) ? json(200, { file_name_prefix: 'exemplo', scheduled: false }) : json(404, { message: 'not found' });
    }
    if (resto === '/list') return json(200, gerados[tipo].map(({ csv: _, ...x }) => x));
    if (resto === '' && method === 'POST') {
      const p = JSON.parse(body);
      const criado = new Date().toISOString();
      const nome = `${tipo === 'release_report' ? 'sportschuteiras-liberacoes' : 'sportschuteiras-extrato'}-${criado.slice(0, 19).replace(/[:T]/g, '-')}.csv`;
      gerados[tipo].push({ id: gerados[tipo].length + 1, begin_date: p.begin_date, end_date: p.end_date, file_name: nome, created_from: 'manual', date_created: criado, status: 'processed' });
      return json(202, {});
    }
    const item = gerados[tipo].find((x) => '/' + x.file_name === decodeURIComponent(resto));
    if (!item) return json(404, {});
    return new Response(await csv(tipo, item), { status: 200, headers: { 'Content-Type': 'text/csv' } });
  }
  const cliente = createMpRelatorios({ accessToken: 'exemplo-local', fetch: fetchExemplo, base: 'http://exemplo.local' });
  cliente.exemplo = true;
  return cliente;
}
