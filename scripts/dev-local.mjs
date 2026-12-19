/**
 * Ambiente LOCAL de desenvolvimento e conferência visual da loja (não é usado em produção).
 *
 *   node scripts/dev-local.mjs          → http://127.0.0.1:3030 (loja) e http://127.0.0.1:3030/admin (painel)
 *
 * - Banco: PGlite em memória com TODAS as migrações de db/migrations + checkout-supabase.sql + o catálogo
 *   exportado em catalogo-supabase/catalogo.sql, se existir; sem ele, o catálogo inicial de db/seed (3 kits).
 *   Nada é gravado no Supabase.
 * - Fotos: lidas de catalogo-supabase/fotos e reduzidas com sharp (mesma rota /img da loja).
 * - Pagamento: NENHUM gateway é configurado; o checkout mostra as telas, mas não gera cobrança.
 * - Painel: os arquivos reais de admin-web, com as chamadas ao Supabase redirecionadas para este
 *   servidor (RPCs reais executadas no PGlite como um superadministrador local). Login local:
 *   qualquer senha com o e-mail admin@local.test. Só existe neste processo.
 * - Conteúdo de exemplo (avaliações e uma campanha) é criado só aqui e marcado como "exemplo local".
 */
// Frete e remetente de EXEMPLO (os mesmos dos testes), carregados antes do store-config: a loja não tem padrão no código.
import '../tests/ambiente.mjs';
import express from 'express';
import { readFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { randomUUID, randomBytes, createHmac } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import sharp from 'sharp';
import { createStorefront } from '../server/storefront.mjs';
import { createLojaCheckout } from '../server/loja-checkout.mjs';
import { IMAGE_WIDTHS, imageKey } from '../server/imagens.mjs';
import { integrationStatus, reportIntegrations } from '../server/integracoes.mjs';
import { createRastrocodeClient } from '../server/rastrocode.mjs';
import { createRastrocodePainel } from '../server/rastrocode-painel.mjs';
import { createPixAvulsoPainel } from '../server/pix-avulso-painel.mjs';
import { cpfKey } from '../server/cpf-cripto.mjs';
import { createPainelRoutes } from '../server/painel-api.mjs';
import { createMpRelatorios } from '../server/mercadopago-relatorios.mjs';
import { createGmail } from '../server/gmail.mjs';
import { createRecuperacaoEmail } from '../server/recuperacao-email.mjs';
import { createGmailFalso } from './gmail-falso.mjs';
import { mpRelatoriosExemplo } from './mp-relatorios-exemplo.mjs';
import { mercadoPagoSettings, createMercadoPagoCardClient } from '../server/mercadopago-card.mjs';
import { createInstallments, maxInstallments } from '../server/parcelas.mjs';
import { vapidConfig, generateVapidKeys, createWebPush } from '../server/web-push.mjs';
import { createNotificacoesPainel } from '../server/notificacoes-painel.mjs';
import { createAvaliacoesPainel } from '../server/avaliacoes-painel.mjs';
import { avaliacoesIaConfig, createAvaliacoesIA, createAnthropicClient } from '../server/avaliacoes-ia.mjs';

const root = new URL('../', import.meta.url);
const PORT = Number(process.env.PORT) || 3030;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const ADMIN_EMAIL = 'admin@local.test';
const withSamples = !process.argv.includes('--sem-exemplos');

const db = new PGlite();
await db.exec("create role anon; create role authenticated; create schema auth; create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;");
const dir = new URL('db/migrations/', root);
for (const nome of (await readdir(dir)).filter((s) => s.endsWith('.sql')).sort()) await db.exec(await readFile(new URL(nome, dir), 'utf8'));
for (const extra of ['db/checkout-supabase.sql', 'catalogo-supabase/catalogo.sql']) {
  const file = new URL(extra, root);
  if (existsSync(file)) await db.exec(await readFile(file, 'utf8'));
}
// Sem catálogo exportado: usa o catálogo inicial do Kit Pronto (db/seed) e publica os kits SÓ neste banco local,
// para a vitrine ter o que mostrar. As etiquetas continuam sem preço (a caixa do checkout não aparece).
if (!existsSync(new URL('catalogo-supabase/catalogo.sql', root))) {
  await db.exec(await readFile(new URL('db/seed/kitpronto-produtos.sql', root), 'utf8'));
  await db.exec("UPDATE sports.products SET published_at = now() - interval '1 day' WHERE slug IN ('kit-essencial', 'kit-completo', 'kit-premium')");
}
const adminId = randomUUID();
await db.query("INSERT INTO sports.admins (subject_id, role) VALUES ($1, 'superadmin')", [adminId]);

if (withSamples) {
  // Exemplos SOMENTE do ambiente local, para ver as telas preenchidas. Nunca rodar em produção.
  const { rows } = await db.query("SELECT id, slug FROM sports.products WHERE published_at IS NOT NULL ORDER BY slug LIMIT 3");
  const nota = 'Exemplo do ambiente local (não é avaliação real).';
  const samples = [
    [rows[0], 'Exemplo local A.', 5, 'Exemplo: encaixe firme', 'Texto de exemplo do ambiente local para conferir o layout das avaliações.', 'approved', true],
    [rows[0], 'Exemplo local B.', 4, 'Exemplo: confortável', 'Outro texto de exemplo, só para visualizar a distribuição de notas.', 'approved', false],
    [rows[1], 'Exemplo local C.', 3, '', 'Exemplo pendente de moderação no painel.', 'pending', false],
    [rows[2], 'Exemplo local D.', 5, 'Exemplo pendente', 'Mais um exemplo pendente para a fila de moderação.', 'pending', false],
  ];
  for (const [p, name, rating, title, comment, status, verified] of samples) {
    await db.query(`INSERT INTO sports.product_reviews (product_id, public_name, rating, title, comment, status, verified_purchase, source, authorization_note)
      VALUES ($1, $2, $3, $4, $5, $6, $7, 'admin', $8)`, [p.id, name, rating, title, comment, status, verified, nota]);
  }
  await db.query(`INSERT INTO sports.promotions (name, percent, starts_at, ends_at, category_slug, product_slugs, show_countdown)
    VALUES ('Exemplo local: semana do society', 15, now() - interval '1 hour', now() + interval '3 days', 'society', '{}', true)`);
  await db.query('SELECT sports.sync_promotions()');
  // Migração 035 (exemplo local): cliente fictício com dois pedidos, para ver a tela Clientes e o endereço no pedido.
  for (const [status, dias, cidade] of [['delivered', 12, 'Campinas'], ['confirmed', 1, 'Santos']]) {
    const { rows: [o] } = await db.query(`INSERT INTO sports.orders (status, subtotal_cents, shipping_cents, created_at) VALUES ($1, 29990, 0, now() - make_interval(days => $2)) RETURNING id`, [status, dias]);
    await db.query(`INSERT INTO sports.order_private_details (order_id, buyer_name, buyer_email, buyer_phone, postal_code, street, street_number, complement, neighborhood, city, state)
      VALUES ($1, 'Cliente Exemplo Local', 'cliente@example.test', '11912345678', '11010000', 'Rua de Exemplo', '100', 'Apto 1', 'Centro', $2, 'SP')`, [o.id, cidade]);
    await db.query('SELECT sports.salvar_cliente_do_pedido($1)', [o.id]);
  }
  // Migração 052 (exemplo local): pedido entregue com link de avaliação (/avaliar/<token>), destaque e resposta da loja.
  await db.exec(`
    INSERT INTO sports.order_items (order_id, variant_id, sku_snapshot, product_snapshot, size_snapshot, color_snapshot, quantity, unit_price_cents)
      SELECT o.id, v.id, v.sku, p.name, v.size_label, v.color_label, 1, 29990 FROM sports.orders o
      JOIN LATERAL (SELECT v.* FROM sports.variants v JOIN sports.products p ON p.id = v.product_id WHERE p.published_at IS NOT NULL ORDER BY p.slug LIMIT 1) v ON true
      JOIN sports.products p ON p.id = v.product_id WHERE o.status = 'delivered' AND NOT EXISTS (SELECT 1 FROM sports.order_items i WHERE i.order_id = o.id);
    UPDATE sports.orders SET status = 'shipped' WHERE status = 'delivered' AND created_at < now() - interval '10 days';
    UPDATE sports.orders SET status = 'delivered' WHERE status = 'shipped' AND created_at < now() - interval '10 days';
    UPDATE sports.product_reviews SET canal = 'whatsapp', destaque = true, posicao = 1,
      resposta_loja = 'Exemplo de resposta da loja (ambiente local).', resposta_em = now() WHERE public_name = 'Exemplo local B.';`);
  // Migração 020 (exemplo local): 4 chuteiras na coleção Premium e uma regra "chuteira + brinde" com um brinde
  // fictício em rascunho (fora da vitrine), só para ver menu, faixa Premium, carrinho e pedido com brinde.
  await db.exec(`
    INSERT INTO sports.collection_products (collection_slug, product_id, position)
      SELECT 'premium', id, row_number() OVER (ORDER BY slug) FROM (SELECT id, slug FROM sports.products WHERE published_at IS NOT NULL ORDER BY slug DESC LIMIT 4) p;
    INSERT INTO sports.products (category_id, slug, name, description)
      SELECT id, 'exemplo-local-garrafa', 'Garrafa (exemplo local)', 'Produto fictício do ambiente local.' FROM sports.categories WHERE slug = 'garrafas-hidratacao';
    INSERT INTO sports.variants (product_id, sku, size_label, color_label, price_cents, unlimited_stock)
      SELECT id, 'EXEMPLO-GARRAFA', 'Único', 'Azul', 4900, false FROM sports.products WHERE slug = 'exemplo-local-garrafa';
    INSERT INTO sports.inventory (variant_id, on_hand) SELECT id, 5 FROM sports.variants WHERE sku = 'EXEMPLO-GARRAFA';
    INSERT INTO sports.campaigns (name, headline, benefit, gift_variant_id, scope, scope_value, starts_at, ends_at)
      SELECT 'Exemplo local: chuteira + garrafa', 'Exemplo local: compre uma chuteira e ganhe uma garrafa', 'gift', id, 'department', 'chuteiras', now() - interval '1 hour', now() + interval '7 days'
      FROM sports.variants WHERE sku = 'EXEMPLO-GARRAFA';
    -- Exemplo local do "Leve mais, pague menos" (página do produto): 2 itens com 15% e 3 itens com 25% no carrinho.
    INSERT INTO sports.campaigns (name, benefit, value, scope, min_quantity, starts_at, ends_at) VALUES
      ('Exemplo local: leve 2', 'percent', 15, 'all', 2, now() - interval '1 hour', now() + interval '7 days'),
      ('Exemplo local: leve 3', 'percent', 25, 'all', 3, now() - interval '1 hour', now() + interval '7 days');`);
  // Migração 038 (exemplo local): dois Pix avulsos pagos e um pendente, para ver o Pix avulso no Dashboard.
  await db.exec(`
    INSERT INTO sports.pix_avulso (amount_cents, description, payer_name, payer_email, status, paid_at) VALUES
      (4990, 'Exemplo local: diferença de troca', 'Cliente exemplo', 'exemplo@local.test', 'paid', now() - interval '2 days'),
      (2500, 'Exemplo local: frete expresso', 'Cliente exemplo', 'exemplo@local.test', 'paid', now() - interval '3 hours'),
      (9990, 'Exemplo local: pendente', NULL, 'exemplo@local.test', 'pending', NULL);
    INSERT INTO sports.pix_avulso (provider, received_key, amount_cents, description, payer_name, status, paid_at) VALUES
      ('manual', 'email', 18990, 'Exemplo local: Pix na chave de e-mail', 'Cliente exemplo', 'paid', now() - interval '1 day');`);
  // Migração 031 (exemplo local): números fictícios de duas campanhas do TikTok, só para ver a tela de Campanhas.
  // Em produção estes dados vêm exclusivamente da API do TikTok (server/tiktok-ads.mjs).
  await db.exec(`
    INSERT INTO sports.ads_campanhas_dia (plataforma, campanha_id, dia, campanha_nome, status, gasto_centavos, impressoes, cliques, conversoes, compras)
    SELECT 'tiktok', '100000000000001', d::date, 'Exemplo local society', 'ENABLE', 4500 + (extract(day from d)::int * 37) % 2500, 12000, 240, 3, 1
      FROM generate_series(current_date - 13, current_date, interval '1 day') d;
    INSERT INTO sports.ads_campanhas_dia (plataforma, campanha_id, dia, campanha_nome, status, gasto_centavos, impressoes, cliques, conversoes, compras)
    SELECT 'tiktok', '100000000000002', d::date, 'Exemplo local remarketing', 'DISABLE', 1800, 5000, 90, 1, 0
      FROM generate_series(current_date - 6, current_date, interval '1 day') d;
    INSERT INTO sports.ads_sincronizacao (plataforma, ok, mensagem, campanhas) VALUES ('tiktok', true, 'Exemplo do ambiente local (não são dados do TikTok).', 2);
    INSERT INTO sports.campanhas (nome, origem, meio, plataforma, utm_campaign, destino)
      VALUES ('Exemplo local society', 'tiktok', 'cpc', 'tiktok', 'exemplo-local-society', '/');`);
  // Migração 050 (exemplo local): a campanha society por anúncio, custos e três vendas atribuídas, para ver Tráfego pago.
  // Em produção o gasto vem só da API do TikTok e as vendas, dos pedidos reais com UTM.
  await db.exec(`
    INSERT INTO sports.ads_anuncios_dia (plataforma, conta_id, anuncio_id, dia, anuncio_nome, conjunto_id, conjunto_nome, campanha_id, campanha_nome, status, gasto_centavos, impressoes, cliques)
    SELECT 'tiktok', '7000000000001', a.id, d::date, a.nome, a.conj, a.conj_nome, '100000000000001', 'Exemplo local society', 'ENABLE', a.gasto, a.imp, a.cli
      FROM generate_series(current_date - 13, current_date, interval '1 day') d,
      (VALUES ('200000000000011', 'Vídeo depoimento', '300000000000001', 'Público amplo', 3000, 8000, 160),
              ('200000000000012', 'Vídeo unboxing', '300000000000001', 'Público amplo', 1500, 4000, 80)) a(id, nome, conj, conj_nome, gasto, imp, cli);
    UPDATE sports.ads_config SET taxa_pix_bp = 99, taxa_cartao_bp = 499, imposto_bp = 600, alerta_gasto_sem_venda_cents = 5000, alerta_roas_min = 1.5;
    UPDATE sports.variants SET cost_cents = price_cents * 45 / 100 WHERE product_id IN (SELECT id FROM sports.products WHERE published_at IS NOT NULL ORDER BY slug LIMIT 3);`);
  for (const [status, dias, anuncio] of [['confirmed', 1, '200000000000011'], ['delivered', 4, '200000000000011'], ['awaiting_payment', 0, '200000000000012']]) {
    const { rows: [o] } = await db.query(`INSERT INTO sports.orders (status, subtotal_cents, shipping_cents, created_at) VALUES ($1, 29990, 1990, now() - make_interval(days => $2)) RETURNING id`, [status, dias]);
    await db.query(`INSERT INTO sports.order_items (order_id, variant_id, sku_snapshot, product_snapshot, size_snapshot, color_snapshot, quantity, unit_price_cents)
      SELECT $1, v.id, v.sku, p.name, v.size_label, v.color_label, 1, 29990 FROM sports.variants v JOIN sports.products p ON p.id = v.product_id
      WHERE p.published_at IS NOT NULL ORDER BY p.slug LIMIT 1`, [o.id]);
    await db.query(`INSERT INTO sports.order_attribution (order_id, utm_source, utm_medium, utm_campaign, utm_content, ad_id, clicked_at)
      VALUES ($1, 'tiktok', 'cpc', 'exemplo-local-society', 'Exemplo', $2, now() - make_interval(days => $3))`, [o.id, anuncio, dias]);    // Migração 051 (exemplo local): pagamento dos pedidos aprovados, para ver Relatórios (hora, tamanho, origem, lucro).
    if (status !== 'awaiting_payment') await db.query(`INSERT INTO sports.payments (order_id, provider, provider_charge_id, idempotency_key, amount_cents, status, expires_at, paid_at, method)
      SELECT id, 'manual', 'local-pix-' || id, gen_random_uuid(), total_cents, 'paid', now(), created_at + interval '10 minutes', 'pix' FROM sports.orders WHERE id = $1`, [o.id]);
  }
  // Migração 053 (exemplo local): Pix em aberto, Pix expirado, falha de envio e um pedido aceito pela RastroCode sem postagem.
  await db.exec(`
    INSERT INTO sports.payments (order_id, provider, provider_charge_id, idempotency_key, amount_cents, status, expires_at, method)
      SELECT id, 'mercadopago', 'local-aberto-' || id, gen_random_uuid(), total_cents, 'pending', now() + interval '20 minutes', 'pix'
      FROM sports.orders WHERE status = 'awaiting_payment' AND created_at > now() - interval '1 day' AND NOT EXISTS (SELECT 1 FROM sports.payments p WHERE p.order_id = sports.orders.id) LIMIT 1;
    WITH o AS (INSERT INTO sports.orders (status, subtotal_cents, shipping_cents, created_at) VALUES ('awaiting_payment', 34990, 0, now() - interval '2 hours') RETURNING id, total_cents)
      INSERT INTO sports.payments (order_id, provider, provider_charge_id, idempotency_key, amount_cents, status, expires_at, method)
      SELECT id, 'mercadopago', 'local-expirado-' || id, gen_random_uuid(), total_cents, 'pending', now() - interval '90 minutes', 'pix' FROM o;
    WITH o AS (INSERT INTO sports.orders (status, subtotal_cents, shipping_cents, created_at) VALUES ('confirmed', 27990, 0, now() - interval '5 hours') RETURNING id)
      INSERT INTO sports.shipping_dispatches (order_id, state, last_error_code) SELECT id, 'rejected', 'HTTP_422' FROM o;
    WITH o AS (INSERT INTO sports.orders (status, subtotal_cents, shipping_cents, created_at) VALUES ('preparing', 31990, 0, now() - interval '1 day') RETURNING id)
      INSERT INTO sports.shipments (order_id, service_label, carrier, estimated_business_days, tracking_code, aceito_em)
      SELECT id, 'Frete grátis', 'RastroCode', 10, 'RC000123456BR', now() - interval '3 hours' FROM o;`);
  // Migração 059 (exemplo local): um contato para cada situação da Recuperação por e-mail. Endereços .test não existem.
  await db.exec(`
    INSERT INTO sports.leads (nome, email, whatsapp, origem, pagina, consentimento_em, status) VALUES
      ('Ana Exemplo', 'ana@local.test', NULL, 'rodape', '/catalogo', now(), 'novo'),
      (NULL, 'semnome@local.test', NULL, 'home', '/', now(), 'novo'),
      ('Falha Exemplo', 'falha@local.test', NULL, 'rodape', '/', now(), 'novo'),
      ('Incerto Exemplo', 'incerto@local.test', NULL, 'produto', '/', now(), 'novo'),
      ('Saiu Exemplo', 'saiu@local.test', NULL, 'rodape', '/', now(), 'novo'),
      ('Cliente exemplo', 'exemplo@local.test', NULL, 'rodape', '/', now(), 'novo'),
      ('TikTok Exemplo', 'tiktok@local.test', '5511900000001', 'tiktok', NULL, now(), 'novo');
    INSERT INTO sports.email_aceites (email, lead_id, origem, pagina, texto)
      SELECT email, id, origem, pagina, 'Autorizo a Kit Pronto a me enviar ofertas por e-mail ou WhatsApp. Veja a Política de Privacidade.'
      FROM sports.leads WHERE email LIKE '%@local.test' AND origem <> 'tiktok';
    INSERT INTO sports.email_descadastros (email, origem) VALUES ('saiu@local.test', 'link');`);
  // Ruptura de exemplo: duas numerações de um produto com estoque controlado (uma esgotada, uma com 1 par).
  await db.exec(`
    WITH v AS (SELECT v.id, row_number() OVER (ORDER BY v.size_label) n FROM sports.variants v
               WHERE v.product_id = (SELECT id FROM sports.products WHERE published_at IS NOT NULL ORDER BY slug LIMIT 1 OFFSET 5) LIMIT 2)
    UPDATE sports.variants x SET unlimited_stock = false FROM v WHERE x.id = v.id;
    INSERT INTO sports.inventory (variant_id, on_hand)
      SELECT v.id, CASE WHEN row_number() OVER (ORDER BY v.size_label) = 1 THEN 0 ELSE 1 END FROM sports.variants v
      WHERE v.product_id = (SELECT id FROM sports.products WHERE published_at IS NOT NULL ORDER BY slug LIMIT 1 OFFSET 5) AND NOT v.unlimited_stock
    ON CONFLICT (variant_id) DO UPDATE SET on_hand = excluded.on_hand, reserved = 0;`);
}

const app = express();
app.disable('x-powered-by');

// Fotos locais com a mesma rota de redimensionamento da loja.
const fotos = new URL('catalogo-supabase/fotos/', root);
const cache = new Map();
const enviados = new Map(); // uploads do painel local (somem ao reiniciar)
if (withSamples) {
  // Galeria de clientes (migração 033), SOMENTE exemplo local: fotos do catálogo no lugar de fotos de clientes.
  const { rows } = await db.query("SELECT p.slug, p.storage_key FROM (SELECT DISTINCT ON (pr.id) pr.slug, i.storage_key FROM sports.products pr JOIN sports.product_images i ON i.product_id = pr.id WHERE pr.published_at IS NOT NULL ORDER BY pr.id, i.position) p ORDER BY p.slug LIMIT 6");
  const lugares = [['Exemplo', 'Recife', 'PE'], ['Exemplo', 'Curitiba', 'PR'], ['Exemplo', 'Belém', 'PA'], ['Exemplo', 'Goiânia', 'GO'], ['Exemplo', 'Natal', 'RN'], ['Exemplo', 'Campinas', 'SP']];
  for (const [n, r] of rows.entries()) {
    try {
      const buf = await readFile(new URL(r.storage_key, fotos));
      const meta = await sharp(buf).metadata();
      const key = `clientes/exemplo-local-${n}.webp`;
      enviados.set(key, buf);
      const [nome, cidade, uf] = lugares[n];
      const { rows: [g] } = await db.query(`INSERT INTO sports.clientes_galeria (nome, cidade, uf, mes, tipo, arquivo, largura, altura, legenda, status, destaque, posicao)
        VALUES ($1, $2, $3, date_trunc('month', now())::date, 'foto', $4, $5, $6, 'Exemplo do ambiente local (não é cliente real).', 'publicado', $7, $8) RETURNING id`,
      [nome, cidade, uf, key, meta.width, meta.height, n < 2, n]);
      await db.query('INSERT INTO sports.clientes_galeria_produtos (item_id, product_id) SELECT $1, id FROM sports.products WHERE slug = $2', [g.id, r.slug]);
    } catch { /* foto local ausente: segue sem o exemplo */ }
  }
}
if (withSamples) {
  // Migração 060 (exemplo local): dois sócios fictícios (60/40), um mês fechado de R$ 3.000 − R$ 1.800 e o mês seguinte em aberto.
  const como = async (acao, dados) => db.transaction(async (tx) => {
    await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [adminId]);
    return (await tx.query('select public.sc_socios($1, $2) r', [acao, JSON.stringify(dados)])).rows[0].r;
  });
  const { rows: [m] } = await db.query(`SELECT to_char(x - interval '2 months', 'YYYY-MM') antes, to_char(x - interval '1 month', 'YYYY-MM') passado, to_char(x, 'YYYY-MM-DD') hoje
    FROM (SELECT date_trunc('month', now() AT TIME ZONE 'America/Sao_Paulo') x) t`);
  const { rows: [v] } = await db.query('UPDATE sports.variants SET cost_cents = 180000 WHERE id = (SELECT id FROM sports.variants ORDER BY sku LIMIT 1) RETURNING id, sku');
  const venda = async (valor, dia, estornada) => {
    const { rows: [o] } = await db.query("INSERT INTO sports.orders (status, subtotal_cents, shipping_cents, created_at) VALUES ('confirmed', $1, 0, $2) RETURNING id, order_number::text numero", [valor, dia]);
    await db.query(`INSERT INTO sports.order_items (order_id, variant_id, sku_snapshot, product_snapshot, size_snapshot, color_snapshot, quantity, unit_price_cents)
      VALUES ($1, $2, $3, 'Exemplo local', '40', 'Preta', 1, $4)`, [o.id, v.id, v.sku, valor]);
    const { rows: [p] } = await db.query(`INSERT INTO sports.payments (order_id, provider, provider_charge_id, idempotency_key, amount_cents, status, expires_at, paid_at, method)
      VALUES ($1, 'manual', $2, $3, $4, 'paid', now(), $5, 'pix') RETURNING id`, [o.id, randomUUID(), randomUUID(), valor, dia]);
    if (estornada) {
      await db.query("UPDATE sports.payments SET status = 'refunded' WHERE id = $1", [p.id]);
      await db.query("INSERT INTO sports.payment_events (provider, event_id, payment_id, event_type, received_at) VALUES ('manual', $1, $2, 'refunded', $3)", [randomUUID(), p.id, estornada]);
    }
    return o.numero;
  };
  if (v) {
    await venda(300000, m.antes + '-10T12:00:00-03:00');
    await venda(300000, m.passado + '-08T12:00:00-03:00');
    await venda(320000, m.passado + '-12T12:00:00-03:00');
    await venda(330000, m.passado + '-22T12:00:00-03:00');
    await venda(290000, m.passado + '-15T12:00:00-03:00', m.passado + '-20T12:00:00-03:00');
    await db.query("INSERT INTO sports.pix_avulso (amount_cents, description, payer_email, status, paid_at) VALUES (320000, 'Exemplo local: venda pelo WhatsApp', 'cliente@example.test', 'paid', $1)", [m.passado + '-12T15:00:00-03:00']);
    const a = (await como('salvar_socio', { nome: 'Sócio Exemplo A' })).id, b = (await como('salvar_socio', { nome: 'Sócio Exemplo B' })).id;
    await como('salvar_divisao', { mes: m.antes, itens: [{ id: a, percentual_bp: 6000 }, { id: b, percentual_bp: 4000 }] });
    await como('lancar', { id: randomUUID(), tipo: 'aporte', socio: a, valor_cents: 500000, dia: m.antes + '-02', observacao: 'Exemplo: capital inicial' });
    await como('lancar', { id: randomUUID(), tipo: 'aporte', socio: b, valor_cents: 300000, dia: m.antes + '-02', observacao: 'Exemplo: capital inicial' });
    const r = await como('resumo', { mes: m.antes });
    await como('fechar', { mes: m.antes, lucro_visto: String(r.apuracao.lucro), aceitar_provisorio: true, reserva_cents: 0 });
    await como('lancar', { id: randomUUID(), tipo: 'repasse', socio: a, valor_cents: 30000, dia: m.passado + '-05', observacao: 'Exemplo: primeira parte' });
    const despesa = randomUUID();
    await como('lancar', { id: despesa, tipo: 'despesa_socio', socio: b, valor_cents: 20000, dia: m.passado + '-06', categoria: 'embalagem', observacao: 'Exemplo: caixas e fitas' });
    await como('lancar', { id: randomUUID(), tipo: 'reembolso', despesa, valor_cents: 5000, dia: m.passado + '-18' });
  }
}
app.get('/img/:w/*key', async (req, res) => {
  const width = Number(req.params.w);
  const key = imageKey(req.params.key);
  if (!IMAGE_WIDTHS.includes(width) || !key) return res.status(404).end();
  // Imagens enviadas pelo painel neste processo (banners/ e avaliacoes/), guardadas só em memória.
  if (enviados.has(key)) {
    const id = 'up/' + width + '/' + key;
    if (!cache.has(id)) cache.set(id, await sharp(enviados.get(key)).resize({ width, withoutEnlargement: true }).webp({ quality: 80 }).toBuffer());
    return res.type('image/webp').set('Cache-Control', 'no-store').send(cache.get(id));
  }
  if (key.includes('/')) return res.status(404).end();
  const id = width + '/' + key;
  try {
    if (!cache.has(id)) cache.set(id, await sharp(await readFile(new URL(key, fotos))).resize({ width, withoutEnlargement: true }).webp({ quality: 74 }).toBuffer());
    res.type('image/webp').set('Cache-Control', 'public, max-age=3600').send(cache.get(id));
  } catch { res.status(404).end(); }
});

// Painel real (admin-web) apontando para este servidor.
const adminDir = new URL('admin-web/', root);
app.get(['/admin', '/admin/'], async (_req, res) => {
  const html = (await readFile(new URL('index.html', adminDir), 'utf8'))
    .replace(/connect-src [^;]+;/, "connect-src 'self';");
  res.type('html').send(html);
});
// Mesmo host em que o painel foi aberto (127.0.0.1 ou localhost), para o CSP connect-src 'self' aceitar.
const localOrigin = (req) => (req.get('host') === `localhost:${PORT}` ? `http://localhost:${PORT}` : ORIGIN);
app.get('/admin/conexao.js', (req, res) => res.type('application/javascript').send(
  `export const endpoint=${JSON.stringify(localOrigin(req) + '/local-supabase')};\nexport const loja=${JSON.stringify(localOrigin(req))};\nexport const key="local";\nexport const nome="Kit Pronto (local)";\n`));
app.get('/admin/:file', async (req, res) => {
  if (!/^[a-z0-9-]+\.(m?js|css|ico|png|webmanifest)$/.test(req.params.file)) return res.status(404).end();
  const ext = req.params.file.split('.').pop();
  if (req.params.file === 'sw.js') res.set('Service-Worker-Allowed', '/admin');
  const binario = ext === 'ico' || ext === 'png';
  try { res.type({ css: 'text/css', ico: 'image/x-icon', png: 'image/png', webmanifest: 'application/manifest+json' }[ext] || 'application/javascript').send(await readFile(new URL(req.params.file, adminDir), binario ? undefined : 'utf8')); }
  catch { res.status(404).end(); }
});
const api = express.Router();
api.use(express.json({ limit: '6mb' })); // comprovante de até 3 MB em base64 (migração 060)
// Simula a sessão do Supabase: login, renovação (o refresh token muda a cada uso) e saída local/global.
// LOCAL_TOKEN_SEGUNDOS curto (ex.: 150) permite ver a renovação automática do painel.
// Token local: "local-<id>" (só senha, aal1) ou "local-<id>.aal2" (senha + código do app autenticador).
const refreshValidos = new Map(); // refresh token -> aal
const sessaoLocal = (token) => { const m = /^local-([0-9a-f-]{36})(\.aal2)?$/.exec(token ?? ''); return m && m[1] === adminId ? { sub: adminId, aal: m[2] ? 'aal2' : 'aal1' } : null; };
const sessaoDe = (req) => sessaoLocal((req.get('authorization') ?? '').replace(/^Bearer /, ''));
const novaSessao = (res, aal = 'aal1') => {
  const refresh = 'r-' + randomUUID();
  refreshValidos.set(refresh, aal);
  res.json({ access_token: 'local-' + adminId + (aal === 'aal2' ? '.aal2' : ''), refresh_token: refresh, expires_in: Number(process.env.LOCAL_TOKEN_SEGUNDOS) || 3600,
    user: { id: adminId, email: ADMIN_EMAIL } });
};
api.post('/auth/v1/token', (req, res) => {
  if (req.query.grant_type === 'refresh_token') {
    const aal = refreshValidos.get(req.body?.refresh_token);
    if (!aal) return res.status(400).json({ message: 'Invalid Refresh Token' });
    refreshValidos.delete(req.body.refresh_token);
    return novaSessao(res, aal);
  }
  if (req.body?.email !== ADMIN_EMAIL) return res.status(400).json({ message: 'Use ' + ADMIN_EMAIL });
  novaSessao(res);
});
api.post('/auth/v1/logout', (req, res) => { if (req.query.scope === 'global') refreshValidos.clear(); res.status(204).end(); });
// MFA (TOTP) como no Supabase Auth: cadastrar, desafio, conferir o código (TOTP de verdade, RFC 6238) e remover.
const fatores = new Map(); // id -> { secret, status }
const desafios = new Map(); // id -> factorId
const base32 = (buf) => { const a = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = '', out = ''; for (const b of buf) bits += b.toString(2).padStart(8, '0'); for (let i = 0; i + 5 <= bits.length; i += 5) out += a[parseInt(bits.slice(i, i + 5), 2)]; return out; };
const deBase32 = (s) => { const a = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = ''; for (const c of s) bits += a.indexOf(c).toString(2).padStart(5, '0'); const out = []; for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2)); return Buffer.from(out); };
const totp = (secret, passo) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(passo)); const h = createHmac('sha1', deBase32(secret)).update(b).digest(); const o = h[19] & 15; return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0'); };
const codigoOk = (secret, code) => { const p = Math.floor(Date.now() / 30000); return [p - 1, p, p + 1].some((x) => totp(secret, x) === String(code)); };
api.get('/auth/v1/user', (req, res) => {
  if (!sessaoDe(req)) return res.status(401).json({ message: 'invalid JWT' });
  res.json({ id: adminId, email: ADMIN_EMAIL, factors: [...fatores].map(([id, f]) => ({ id, factor_type: 'totp', status: f.status, friendly_name: f.nome })) });
});
api.put('/auth/v1/user', (req, res) => {
  if (!sessaoDe(req)) return res.status(401).json({ message: 'invalid JWT' });
  if (String(req.body?.password ?? '').length < 8) return res.status(422).json({ message: 'Password should be at least 8 characters.' });
  console.log('[local] senha alterada (simulação).');
  res.json({ id: adminId, email: ADMIN_EMAIL });
});
api.post('/auth/v1/recover', (req, res) => {
  if (req.body?.email === ADMIN_EMAIL) console.log(`[local] e-mail de recuperação: ${ORIGIN}/admin/#access_token=local-${adminId}&type=recovery&expires_in=3600`);
  res.json({});
});
api.post('/auth/v1/factors', (req, res) => {
  if (!sessaoDe(req)) return res.status(401).json({ message: 'invalid JWT' });
  const id = randomUUID(), secret = base32(randomBytes(20));
  fatores.set(id, { secret, status: 'unverified', nome: String(req.body?.friendly_name ?? 'App') });
  const uri = `otpauth://totp/KitPronto:${encodeURIComponent(ADMIN_EMAIL)}?secret=${secret}&issuer=KitPronto`;
  console.log('[local] segredo 2FA:', secret);
  res.json({ id, type: 'totp', totp: { secret, uri, qr_code: 'data:image/svg+xml;utf-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="180" height="180"><rect width="180" height="180" fill="#fff"/><text x="90" y="95" text-anchor="middle" font-size="12">QR local</text></svg>') } });
});
api.post('/auth/v1/factors/:id/challenge', (req, res) => {
  if (!sessaoDe(req) || !fatores.has(req.params.id)) return res.status(404).json({ message: 'Factor not found' });
  const id = randomUUID(); desafios.set(id, req.params.id);
  res.json({ id, expires_at: Math.floor(Date.now() / 1000) + 300 });
});
api.post('/auth/v1/factors/:id/verify', (req, res) => {
  const f = fatores.get(req.params.id);
  if (!sessaoDe(req) || !f || desafios.get(req.body?.challenge_id) !== req.params.id) return res.status(404).json({ message: 'Challenge not found' });
  desafios.delete(req.body.challenge_id);
  if (!codigoOk(f.secret, req.body?.code)) return res.status(422).json({ message: 'Invalid TOTP code entered' });
  f.status = 'verified';
  novaSessao(res, 'aal2');
});
api.delete('/auth/v1/factors/:id', (req, res) => {
  const s = sessaoDe(req);
  if (!s) return res.status(401).json({ message: 'invalid JWT' });
  if (fatores.get(req.params.id)?.status === 'verified' && s.aal !== 'aal2') return res.status(403).json({ message: 'AAL2 required' });
  fatores.delete(req.params.id);
  res.json({ id: req.params.id });
});
api.post('/rest/v1/rpc/:fn', async (req, res) => {
  const fn = req.params.fn;
  const sessao = sessaoDe(req);
  if (!/^sc_[a-z0-9_]+$/.test(fn) || !sessao) return res.status(401).json({ message: 'Sessão local inválida.' });
  const entries = Object.entries(req.body ?? {});
  if (!entries.every(([k]) => /^[a-z_]+$/.test(k))) return res.status(400).end();
  const args = entries.map(([k], i) => `${k} => $${i + 1}`).join(', ');
  const values = entries.map(([, v]) => v === null || v === undefined ? null : typeof v === 'object' ? JSON.stringify(v) : String(v));
  try {
    const result = await db.transaction(async (tx) => {
      await tx.query("select set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claims', $2, true), set_config('request.path', $3, true)",
        [adminId, JSON.stringify(sessao), '/rpc/' + fn]);
      await tx.query('set local role authenticated');
      await tx.query('select public.sc_pre_request()'); // como o db_pre_request do PostgREST (migração 049)
      return (await tx.query(`select to_jsonb(public.${fn}(${args})) as r`, values)).rows[0].r;
    });
    res.json(result);
  } catch (error) {
    res.status(error.code === '42501' ? 403 : 400).json({ code: error.code === 'P0001' ? 'P0001' : error.code, message: error.message });
  }
});
// Storage local em memória: mesmas regras do bucket real (pastas banners/, avaliacoes/ e fotos/<produto>/, JPG/PNG/WebP até 5 MB).
const autorizado = (req) => (req.get('authorization') ?? '').replace(/^Bearer local-/, '') === adminId;
api.post('/storage/v1/object/list/produtos', (req, res) => {
  if (!autorizado(req)) return res.status(401).end();
  const prefix = String(req.body?.prefix ?? '').replace(/\/+$/, '') + '/';
  res.json([...enviados.keys()].filter((k) => k.startsWith(prefix)).reverse().map((k) => ({ name: k.slice(prefix.length) })));
});
const tiposEnviados = new Map();
app.post('/local-supabase/storage/v1/object/produtos/*name', express.raw({ type: ['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/quicktime'], limit: '50mb' }), (req, res) => {
  const key = imageKey(req.params.name);
  if (!autorizado(req)) return res.status(401).end();
  const video = /^clientes\/[^/]+\.(mp4|mov)$/.test(key ?? '');
  if (!key || !(video || /^(banners|avaliacoes|clientes|fotos\/[a-z0-9-]+)\/[^/]+\.(jpg|png|webp)$/.test(key)) || !Buffer.isBuffer(req.body) || !req.body.length
    || (!video && req.body.length > 5 * 1024 * 1024)) return res.status(400).json({ message: 'Arquivo inválido.' });
  tiposEnviados.set(key, req.get('content-type'));
  if (enviados.has(key)) return res.status(409).json({ message: 'Já existe.' });
  enviados.set(key, req.body);
  res.json({ Key: 'produtos/' + key });
});
// Galeria de clientes (migração 033): remover arquivo e servir vídeo enviado (no Supabase, o bucket público serve direto).
app.delete('/local-supabase/storage/v1/object/produtos/*name', (req, res) => {
  const key = imageKey(req.params.name);
  if (!autorizado(req)) return res.status(401).end();
  if (!key?.startsWith('clientes/')) return res.status(403).end();
  enviados.delete(key);
  res.json({ message: 'ok' });
});
app.get('/local-media/*key', (req, res) => {
  const key = imageKey(req.params.key);
  if (!key || !enviados.has(key)) return res.status(404).end();
  res.type(tiposEnviados.get(key) || 'application/octet-stream').set('Cache-Control', 'no-store').send(enviados.get(key));
});
app.use('/local-supabase', api);
// CPF (rota do painel) com chave aleatória deste processo: os CPFs locais somem ao reiniciar.
const chaveCpfLocal = cpfKey({ CPF_ENCRYPTION_KEY: randomUUID() + randomUUID() });
// Pagamentos → Mercado Pago: com MERCADOPAGO_ACCESS_TOKEN no .env usa a conta real; sem ele, um exemplo local marcado na tela.
const mpRelatoriosLocal = process.env.MERCADOPAGO_ACCESS_TOKEN?.trim() ? createMpRelatorios({ accessToken: process.env.MERCADOPAGO_ACCESS_TOKEN.trim() }) : mpRelatoriosExemplo(db);
app.use(createPainelRoutes({ db, express, cpfKey: chaveCpfLocal, pagamentos: () => loja, mpRelatorios: () => mpRelatoriosLocal,
  auth: { getUser: async (tk) => (sessaoLocal(tk) ? { data: { user: { id: adminId } } } : { error: new Error('sessão local inválida') }) } }));

// Recuperação por e-mail (migração 059): Google e Gmail FALSOS. "Conectar" volta direto para a loja local e os e-mails
// ficam só em memória, em /local-gmail. Nenhuma mensagem sai do computador.
const gmailFalso = createGmailFalso();
const gmailLocal = createGmail({ clientId: 'local.apps.googleusercontent.com', clientSecret: randomUUID(), redirectUri: ORIGIN + '/api/gmail/callback', fetchImpl: gmailFalso.fetchImpl });
gmailLocal.urlAutorizacao = (estado) => `${ORIGIN}/api/gmail/callback?code=codigo-local&state=${estado}`;
app.use(createRecuperacaoEmail({ db, gmail: gmailLocal, origem: ORIGIN, allowedOrigins: [ORIGIN, `http://localhost:${PORT}`], painelUrl: ORIGIN + '/admin#/recuperacao-email', liberado: true, pausaMs: 200,
  auth: { getUser: async (tk) => (sessaoLocal(tk) ? { data: { user: { id: adminId, email: ADMIN_EMAIL } } } : { error: new Error('sessão local inválida') }) } }));
app.get('/local-gmail', (_req, res) => res.json(gmailFalso.estado.mensagens.map(({ para, assunto, de, listUnsubscribe, texto }) => ({ para, assunto, de, listUnsubscribe, texto }))));

// Aba Rastreio (RastroCode): sem RASTROCODE_API_KEY no ambiente, a tela mostra "Sem chave" e nada é enviado.
app.use(createRastrocodePainel({
  db, allowedOrigins: [ORIGIN, `http://localhost:${PORT}`], cpfKey: chaveCpfLocal,
  client: createRastrocodeClient({ apiKey: process.env.RASTROCODE_API_KEY?.trim(), baseUrl: process.env.RASTROCODE_API_BASE_URL || 'https://app.rastrocode.site' }),
  verifyToken: async (token) => sessaoLocal(token)?.sub ?? null,
}));

// Notificações push (migração 039): chaves VAPID do .env ou, sem elas, um par novo só deste processo
// (as inscrições locais somem ao reiniciar). O envio é real, pelo serviço de push do navegador.
const chavesLocais = process.env.VAPID_PUBLIC_KEY ? null : generateVapidKeys();
const vapidLocal = vapidConfig(chavesLocais ? { VAPID_PUBLIC_KEY: chavesLocais.publicKey, VAPID_PRIVATE_KEY: chavesLocais.privateKey, VAPID_SUBJECT: 'mailto:dev@local.test' } : process.env);
const notificacoes = createNotificacoesPainel({ db, push: vapidLocal && !vapidLocal.error ? createWebPush({ vapid: vapidLocal }) : null,
  allowedOrigins: [ORIGIN, `http://localhost:${PORT}`], cronSecret: process.env.CRON_SECRET || '',
  verifyToken: async (token) => sessaoLocal(token)?.sub ?? null });
app.use(notificacoes.router);
const notify = (ev) => notificacoes.evento(ev);

// Avaliações (Fase 5): IA só com ANTHROPIC_API_KEY no .env (chamadas reais, cobradas). Sem WhatsApp local: o cron só registra "desligado".
const iaLocal = avaliacoesIaConfig(process.env);
app.use(createAvaliacoesPainel({ db, express, allowedOrigins: [ORIGIN, `http://localhost:${PORT}`], cronSecret: process.env.CRON_SECRET || '', origem: ORIGIN,
  ia: iaLocal && !iaLocal.error ? createAvaliacoesIA({ client: createAnthropicClient(iaLocal), model: iaLocal.model }) : null, iaMotivo: iaLocal?.error ?? null,
  verifyToken: async (token) => sessaoLocal(token)?.sub ?? null }));

let loja;
// Cartão Mercado Pago com credenciais de TESTE (node --env-file-if-exists=.env scripts/dev-local.mjs). Sem as chaves, sem cartão.
const mpLocal = mercadoPagoSettings({ ...process.env, APP_ORIGIN: ORIGIN });
const cardLocal = mpLocal.error ? null : createMercadoPagoCardClient(mpLocal);
if (cardLocal) console.log('Cartão e Pix de teste: Mercado Pago (credenciais do .env).');
// Gerar Pix no painel: mesmo cliente de teste do Mercado Pago (sem as chaves, a tela mostra "Sem chave").
app.use(createPixAvulsoPainel({ db, client: cardLocal, allowedOrigins: [ORIGIN, `http://localhost:${PORT}`],
  verifyToken: async (token) => sessaoLocal(token)?.sub ?? null, log: (...a) => console.error(...a) }));
app.use(createStorefront({
  db, productMediaBaseUrl: 'https://fotos.local.invalid/produtos/', videoBaseUrl: ORIGIN + '/local-media/', notify,
  checkout: ({ render, thumb, proof }) => (loja = createLojaCheckout({ db, gateways: {}, origin: ORIGIN, render, thumb, proof, cpfKey: chaveCpfLocal, card: cardLocal, notify,
    onPaid: (orderId) => notify({ tipo: 'venda', orderId }),
    installments: cardLocal ? createInstallments({ publicKey: mpLocal.publicKey, max: maxInstallments() }) : null })),
}));

// Status das integrações (tela Integrações do painel): ambiente local, sem gateway nem chaves.
await reportIntegrations(db, integrationStatus({ env: { PRODUCT_MEDIA_BASE_URL: 'local' }, checkout: { error: 'ambiente local sem gateway de pagamento' }, stripe: {}, cpf: chaveCpfLocal }));

app.listen(PORT, '127.0.0.1', () => {
  console.log(`Loja local: ${ORIGIN}  ·  Painel local: ${ORIGIN}/admin (e-mail ${ADMIN_EMAIL})`);
  console.log('Ambiente local: banco em memória, sem gateway de pagamento, exemplos marcados como "exemplo local".');
});
