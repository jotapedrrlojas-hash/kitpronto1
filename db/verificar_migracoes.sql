-- Confere quais migrações (013 em diante) já foram aplicadas no banco. SOMENTE LEITURA: não altera nada.
-- Cole no SQL Editor do Supabase e clique em Run. Cada linha mostra "ok" ou "FALTA RODAR".
-- Rode as que faltam na ordem do número. As anteriores à 013 já são pré-requisito da loja no ar.
select migracao, case when aplicada then 'ok' else 'FALTA RODAR' end as situacao
from (values
  ('013_pix_checkout', exists (select 1 from information_schema.columns where table_schema = 'sports' and table_name = 'payments' and column_name = 'pix_code')),
  ('014_envio', to_regprocedure('public.sc_envio(text, jsonb)') is not null),
  ('015_cupons', to_regclass('sports.coupons') is not null),
  ('016_visao_geral', to_regprocedure('public.sc_pendencias()') is not null),
  ('017_vitrine_premium', to_regprocedure('public.sc_home(text, jsonb)') is not null),
  ('018_painel_v2', to_regprocedure('public.sc_painel_v2(text, jsonb)') is not null),
  ('019_funil', to_regclass('sports.funnel_events') is not null),
  ('020_catalogo_comercial', exists (select 1 from information_schema.columns where table_schema = 'sports' and table_name = 'categories' and column_name = 'department')),
  ('021_experiencia_comercial', to_regprocedure('public.sc_conversao(text, jsonb)') is not null),
  ('022_upload_imagens_painel', to_regprocedure('public.sc_pode_enviar_vitrine()') is not null),
  ('023_marketing_integracoes', to_regprocedure('public.sc_base_produtos()') is not null),
  ('024_fotos_produtos', to_regprocedure('public.sc_fotos_produto(text, jsonb)') is not null),
  ('025_cores_por_modelo', exists (select 1 from information_schema.columns where table_schema = 'sports' and table_name = 'products' and column_name = 'model_key')),
  ('026_importar_produtos', to_regprocedure('public.sc_importar_produtos(text, jsonb)') is not null),
  ('027_preco_estoque_produto', to_regprocedure('public.sc_estoque_produto(text, jsonb)') is not null),
  ('028_editar_lote', to_regprocedure('public.sc_editar_lote(text, jsonb)') is not null),
  ('029_publicar_lote', exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = 'sc_editar_lote' and p.prosrc like '%publicar%')),
  ('030_separar_chuteiras', exists (select 1 from sports.categories where slug = 'bola-campo' and department = 'bolas')),
  ('031_leads_tiktok_ads', to_regclass('sports.leads') is not null),
  ('032_popup_whatsapp', to_regprocedure('public.sc_leads_whatsapp(text, jsonb)') is not null),
  ('033_clientes_receberam', to_regclass('sports.clientes_galeria') is not null),
  ('034_clientes_dos_pedidos', to_regprocedure('sports.salvar_cliente_do_pedido(uuid)') is not null),
  ('035_dados_clientes', to_regprocedure('public.sc_dados_clientes(text, jsonb)') is not null),
  ('036_pedido_manual_whatsapp', to_regprocedure('public.sc_pedido_manual(text, jsonb)') is not null),
  ('037_leads_importar', to_regprocedure('public.sc_leads_importar(jsonb)') is not null),
  ('038_pix_avulso', to_regclass('sports.pix_avulso') is not null),
  ('039_notificacoes_push', to_regclass('sports.push_inscricoes') is not null and to_regclass('sports.push_envios') is not null),
  ('040_meta_conversoes', to_regclass('sports.order_meta_signals') is not null),
  ('041_luvas_tamanhos', position('v_luva' in coalesce((select prosrc from pg_proc where oid = to_regprocedure('public.sc_importar_produtos(text, jsonb)')), '')) > 0),
  ('042_categorias_produtos', to_regprocedure('public.sc_produto_categoria(text, text)') is not null),
  ('043_promocao_principal', to_regclass('sports.public_campaign_promo') is not null),
  ('044_forma_pagamento', to_regprocedure('sports.payment_method(sports.payments)') is not null),
  ('045_upload_seguro', to_regprocedure('public.sc_extensao_arquivo(text)') is not null),
  ('046_selo_compra_verificada', to_regprocedure('sports.selo_compra_verificada()') is not null),
  ('047_limite_tentativas', to_regclass('sports.rate_limits') is not null),
  ('048_lgpd_clientes', to_regprocedure('sports.mascarar_email(text)') is not null),
  ('049_seguranca_acesso', to_regprocedure('public.sc_minha_seguranca()') is not null),
  ('050_trafego_pago', to_regprocedure('public.sc_trafego(text,jsonb)') is not null),
  ('051_relatorios_gerenciais', to_regprocedure('public.sc_relatorios(text,jsonb)') is not null),
  ('052_avaliacoes_reais', to_regprocedure('public.sc_avaliacao_extra(text,jsonb)') is not null),
  ('053_filas_pedidos', to_regprocedure('public.sc_pedidos_fila(text,jsonb)') is not null)
) as m(migracao, aplicada)
order by migracao;
