/**
 * Controle de migrações (Fase 11): quais arquivos de db/migrations já rodaram no banco de produção.
 *
 * As migrações são aplicadas à mão no SQL Editor do Supabase e nunca houve registro do que rodou. Por isso
 * cada uma é DETECTADA pelo que ela cria (função, tabela, coluna), sem depender de tabela de versão. Isto
 * funciona para as que já rodaram no passado e não precisa de migração nova. Somente leitura.
 *
 * Esta lista é a fonte única: db/verificar_migracoes.sql tem as mesmas checagens (o teste confere) e
 * tests/migracoes-controle.test.mjs aplica as migrações uma a uma e confere que cada checagem só fica
 * verdadeira depois do seu arquivo.
 */
import { readFile, readdir } from 'node:fs/promises';

/** [arquivo sem .sql, o que libera, checagem em SQL (boolean) ou null quando a migração só ajusta dados e não deixa rastro]. Da 013 em diante; as anteriores são a base da loja no ar. */
export const MIGRACOES = [
  ['013_pix_checkout', 'Pix no checkout', "exists (select 1 from information_schema.columns where table_schema = 'sports' and table_name = 'payments' and column_name = 'pix_code')"],
  ['014_envio', 'Registrar envio e rastreio pelo painel', "to_regprocedure('public.sc_envio(text, jsonb)') is not null"],
  ['015_cupons', 'Cupons de desconto', "to_regclass('sports.coupons') is not null"],
  ['016_visao_geral', 'Visão geral do painel', "to_regprocedure('public.sc_pendencias()') is not null"],
  ['017_vitrine_premium', 'Avaliações, editor da página inicial e promoções com período', "to_regprocedure('public.sc_home(text, jsonb)') is not null"],
  ['018_painel_v2', 'Consultas do painel novo', "to_regprocedure('public.sc_painel_v2(text, jsonb)') is not null"],
  ['019_funil', 'Funil de conversão', "to_regclass('sports.funnel_events') is not null"],
  ['020_catalogo_comercial', 'Departamentos, coleções e brindes no carrinho', "exists (select 1 from information_schema.columns where table_schema = 'sports' and table_name = 'categories' and column_name = 'department')"],
  ['021_experiencia_comercial', 'Atributos por tipo de produto e combos', "to_regprocedure('public.sc_conversao(text, jsonb)') is not null"],
  ['022_upload_imagens_painel', 'Envio de imagens pelo painel', "to_regprocedure('public.sc_pode_enviar_vitrine()') is not null"],
  ['023_marketing_integracoes', 'Seletor de produtos e campanhas com UTM', "to_regprocedure('public.sc_base_produtos()') is not null"],
  ['024_fotos_produtos', 'Fotos dos produtos pelo painel', "to_regprocedure('public.sc_fotos_produto(text, jsonb)') is not null"],
  ['025_cores_por_modelo', 'Cores do mesmo modelo', "exists (select 1 from information_schema.columns where table_schema = 'sports' and table_name = 'products' and column_name = 'model_key')"],
  ['026_importar_produtos', 'Importar produtos por pastas', "to_regprocedure('public.sc_importar_produtos(text, jsonb)') is not null"],
  ['027_preco_estoque_produto', 'Preço e estoque de qualquer numeração', "to_regprocedure('public.sc_estoque_produto(text, jsonb)') is not null"],
  ['028_editar_lote', 'Editar vários produtos', "to_regprocedure('public.sc_editar_lote(text, jsonb)') is not null"],
  ['029_publicar_lote', 'Publicar vários produtos de uma vez', "exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'sc_editar_lote' and p.prosrc like '%publicar%')"],
  ['030_separar_chuteiras', 'Aba Chuteiras só com chuteiras', null],
  ['031_leads_tiktok_ads', 'Leads e métricas do TikTok Ads', "to_regclass('sports.leads') is not null"],
  ['032_popup_whatsapp', 'Pop-up de WhatsApp e Leads WhatsApp', "to_regprocedure('public.sc_leads_whatsapp(text, jsonb)') is not null"],
  ['033_clientes_receberam', 'Galeria "Quem comprou, recebeu"', "to_regclass('sports.clientes_galeria') is not null"],
  ['034_clientes_dos_pedidos', 'Clientes a partir dos pedidos', "to_regprocedure('sports.salvar_cliente_do_pedido(uuid)') is not null"],
  ['035_dados_clientes', 'Dados e histórico dos clientes', "to_regprocedure('public.sc_dados_clientes(text, jsonb)') is not null"],
  ['036_pedido_manual_whatsapp', 'Pedido manual do WhatsApp', "to_regprocedure('public.sc_pedido_manual(text, jsonb)') is not null"],
  ['037_leads_importar', 'Importar leads em massa', "to_regprocedure('public.sc_leads_importar(jsonb)') is not null"],
  ['038_pix_avulso', 'Pix avulso (Gerar Pix)', "to_regclass('sports.pix_avulso') is not null"],
  ['039_notificacoes_push', 'Notificações push do painel', "to_regclass('sports.push_inscricoes') is not null"],
  ['040_meta_conversoes', 'API de Conversões da Meta', "to_regclass('sports.order_meta_signals') is not null"],
  ['041_luvas_tamanhos', 'Luvas com tamanho de luva', "exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'sc_importar_produtos' and p.prosrc ~* 'luva')"],
  ['042_categorias_produtos', 'Luvas e camisas com tamanhos certos', "to_regprocedure('sports.tamanhos_da_categoria(uuid)') is not null"],
  ['043_promocao_principal', 'Promoção principal da loja', "to_regclass('sports.public_campaign_promo') is not null"],
  ['044_forma_pagamento', 'Forma de pagamento (Pix ou cartão)', "to_regprocedure('sports.payment_method(sports.payments)') is not null"],
  ['045_upload_seguro', 'Fase 1: envio de arquivos seguro', "to_regprocedure('public.sc_extensao_arquivo(text)') is not null"],
  ['046_selo_compra_verificada', 'Fase 1: selo de compra verificada automático', "to_regprocedure('sports.selo_compra_verificada()') is not null"],
  ['047_limite_tentativas', 'Fase 1: limite de tentativas', "to_regclass('sports.rate_limits') is not null"],
  ['048_lgpd_clientes', 'Fase 1: dados de clientes (LGPD)', "to_regprocedure('sports.mascarar_email(text)') is not null"],
  ['049_seguranca_acesso', 'Fase 2: 2FA e controle de acesso', "to_regprocedure('public.sc_minha_seguranca()') is not null"],
  ['050_trafego_pago', 'Fase 3: tráfego pago', "to_regprocedure('public.sc_trafego(text,jsonb)') is not null"],
  ['051_relatorios_gerenciais', 'Fase 4: relatórios gerenciais', "to_regprocedure('public.sc_relatorios(text,jsonb)') is not null"],
  ['052_avaliacoes_reais', 'Fase 5: avaliações reais', "to_regprocedure('public.sc_avaliacao_extra(text,jsonb)') is not null"],
  ['053_filas_pedidos', 'Fase 6: filas de pedidos e transações', "to_regprocedure('public.sc_pedidos_fila(text,jsonb)') is not null"],
  ['054_importacao_conferencia', 'Fase 8: importação com conferência', "to_regprocedure('public.sc_importar_conferencia(text,jsonb)') is not null"],
  ['055_vitrine_campanhas', 'Fase 9: /oferta separada e custo por pedido', "to_regprocedure('public.sc_custos_campanha(jsonb)') is not null"],
  ['056_cupom_por_cliente', 'Fase 12: cupom com limite por cliente', "to_regprocedure('sports.apply_order_coupon(uuid,text,text[])') is not null"],
  ['057_carrinho_abandonado', 'Fase 13: carrinho abandonado com consentimento', "to_regprocedure('public.sc_recuperacao(text,jsonb)') is not null"],
  ['058_dashboard_rapido', 'Dashboard rápido: uma chamada por período', "to_regprocedure('public.sc_dashboard(date,date,text)') is not null"],
  ['059_recuperacao_email', 'Recuperação por e-mail (Gmail)', "to_regclass('sports.email_envios') is not null"],
  ['060_socios_repasses', 'Financeiro: sócios e repasses', "to_regprocedure('public.sc_socios(text,jsonb)') is not null"],
  ['061_pix_recebido_manual', 'Registrar Pix recebido por fora do painel', "exists (select 1 from information_schema.columns where table_schema = 'sports' and table_name = 'pix_avulso' and column_name = 'received_key')"],
  ['062_apagar_pedidos', 'Apagar pedidos de teste', "to_regprocedure('public.sc_pedidos_apagar(text,jsonb)') is not null"],
  ['063_kitpronto', 'Kit Pronto: kits por série, etiquetas e nome da criança', "exists (select 1 from information_schema.columns where table_schema = 'sports' and table_name = 'order_private_details' and column_name = 'child_name')"],
];

const NOME = /^\d{3}_[a-z0-9_]+$/;

/** Uma consulta só, somente leitura: { arquivo: true|false }. */
export async function conferirMigracoes(db) {
  let r;
  try {
    ({ rows: [r] } = await db.query('select ' + MIGRACOES.map(([, , checagem], i) => `(${checagem ?? 'null::boolean'}) as m${i}`).join(', ')));
  } catch {
    // Uma checagem com erro (banco muito antigo) não derruba as outras: confere uma a uma.
    r = {};
    for (const [i, [, , checagem]] of MIGRACOES.entries()) {
      r[`m${i}`] = checagem ? await db.query(`select (${checagem}) as ok`).then((x) => x.rows[0]?.ok, () => false) : null;
    }
  }
  const lista = MIGRACOES.map(([arquivo, titulo, checagem], i) => ({ arquivo, numero: arquivo.slice(0, 3), titulo, so_dados: !checagem, aplicada: r[`m${i}`] === true }));
  // Migração só de dados: considerada rodada quando alguma posterior já rodou (as fases sempre foram em ordem).
  for (const [i, m] of lista.entries()) if (m.so_dados) m.aplicada = lista.slice(i + 1).some((x) => !x.so_dados && x.aplicada);
  return lista;
}

/** Estado para a tela: o que falta, na ordem, e as que rodaram pulando alguma anterior (fora de ordem). */
export function resumoMigracoes(lista) {
  const faltam = lista.filter((m) => !m.aplicada);
  const primeira = faltam[0]?.arquivo ?? null;
  const foraDeOrdem = primeira ? lista.filter((m) => m.aplicada && m.arquivo > primeira).map((m) => m.arquivo) : [];
  return { total: lista.length, aplicadas: lista.length - faltam.length, faltam: faltam.map((m) => m.arquivo), proxima: primeira, fora_de_ordem: foraDeOrdem };
}

/** Conteúdo do arquivo (para copiar e colar no SQL Editor). pasta: URL de db/migrations ou db/reverter. */
export async function lerArquivo(pasta, arquivo, sufixo = '.sql') {
  if (!NOME.test(String(arquivo)) || !MIGRACOES.some(([n]) => n === arquivo)) return null;
  try { return await readFile(new URL(arquivo + sufixo, pasta), 'utf8'); } catch { return null; }
}

/** Arquivos de reversão existentes (db/reverter/NNN_nome_down.sql). */
export async function reversoes(pasta) {
  try { return new Set((await readdir(pasta)).filter((n) => n.endsWith('_down.sql')).map((n) => n.replace(/_down\.sql$/, ''))); } catch { return new Set(); }
}
