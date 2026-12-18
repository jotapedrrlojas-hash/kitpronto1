/**
 * Status das integrações para a tela "Integrações" do painel (migração 023).
 * O servidor da loja é o único que enxerga as variáveis de ambiente; ele grava aqui só o que é seguro mostrar:
 * ligado/desligado, modo (teste/produção), motivo em texto e IDs públicos. Nenhuma chave ou token sai daqui.
 */
import { site, rastrocode, analytics, consentMode, shippingOptions } from './store-config.mjs';
import { tiktokAdsConfig } from './tiktok-ads.mjs';
import { tiktokEventsConfig } from './tiktok-eventos.mjs';

const item = (id, nome, grupo, estado, detalhe, extra = {}) => ({ id, nome, grupo, estado, detalhe, ...extra });

/**
 * @param o.env       variáveis de ambiente
 * @param o.checkout  resultado de checkoutSettings(env) ({ gateways } ou { error })
 * @param o.stripe    resultado de stripeSettings(env) ({ publishableKey, webhookSecret } ou { error })
 * @param o.schemaOk  banco com as migrações do checkout
 */
export function integrationStatus({ env = process.env, checkout = {}, stripe = {}, mercadopago = {}, schemaOk = true, cpf = null, whatsapp = null, metaCapi = null } = {}) {
  // Mesma ordem de preferência do checkout (server/loja-checkout.mjs): o primeiro é o principal.
  const nomes = { mercadopago: 'Mercado Pago', vizzionpay: 'VizzionPay', omegapay: 'OmegaPay (até R$ 200)', paradise: 'Paradise' };
  const outros = ['vizzionpay', 'omegapay', 'paradise'].filter((g) => checkout.gateways?.[g]);
  const mpPix = mercadopago.publicKey && !mercadopago.error && checkout.pixMercadoPago && checkout.pixMercadoPago !== 'desligado';
  const gateways = !mpPix ? outros : checkout.pixMercadoPago === 'reserva' ? [...outros, 'mercadopago'] : ['mercadopago', ...outros];
  const pix = checkout.error ? item('pix', 'Pix', 'Pagamentos', 'desligado', 'Checkout desligado: ' + checkout.error + '.')
    : !schemaOk ? item('pix', 'Pix', 'Pagamentos', 'atencao', 'Gateway configurado, mas o banco não tem as migrações do checkout (004, 006 e 013).')
    : item('pix', 'Pix', 'Pagamentos', 'ligado', 'Gateway principal: ' + nomes[gateways[0]] + (gateways.length > 1 ? ' (reserva: ' + gateways.slice(1).map((g) => nomes[g]).join(', ') + ')' : '') + '. Confirmação automática pelo aviso (webhook) do gateway.');
  const mode = stripe.publishableKey?.startsWith('pk_live_') ? 'produção' : 'teste';
  const mpLigado = !checkout.error && mercadopago.publicKey && !mercadopago.error;
  const cartao = mpLigado
    ? item('cartao', 'Cartão de crédito (Mercado Pago)', 'Pagamentos', mercadopago.webhookSecret ? 'ligado' : 'atencao',
      mercadopago.webhookSecret ? 'Ligado, com confirmação automática (webhook assinado).'
        : 'Ligado, sem MERCADOPAGO_WEBHOOK_SECRET: os avisos são aceitos sem assinatura (o pagamento é sempre relido na API do Mercado Pago).')
    : checkout.error ? item('cartao', 'Cartão de crédito (Stripe)', 'Pagamentos', 'desligado', 'Depende do checkout Pix estar ligado.')
    : stripe.error ? item('cartao', 'Cartão de crédito (Stripe)', 'Pagamentos', 'desligado', 'Desligado: ' + stripe.error + '.')
    : !stripe.webhookSecret ? item('cartao', 'Cartão de crédito (Stripe)', 'Pagamentos', 'atencao', `Ligado em modo ${mode}, sem STRIPE_WEBHOOK_SECRET: o pagamento só é confirmado quando o cliente abre a página do pedido.`, { modo: mode })
    : item('cartao', 'Cartão de crédito (Stripe)', 'Pagamentos', 'ligado', `Ligado em modo ${mode}, com confirmação automática (webhook).`, { modo: mode });
  const pixel = (id, nome, valor, ajuda) => valor
    ? item(id, nome, 'Anúncios e medição', 'ligado', 'ID definido na variável de ambiente do servidor.', { valor, origem: 'env' })
    : item(id, nome, 'Anúncios e medição', 'desligado', ajuda, { origem: '' });
  return {
    versao: 1,
    itens: [
      pix, cartao,
      item('frete', 'Frete', 'Entrega', 'ligado', shippingOptions.map((o) => `${o.name}: ${o.cents ? 'R$ ' + (o.cents / 100).toFixed(2).replace('.', ',') : 'grátis'}, ${o.prazo}`).join(' · ') + '. Tabela fixa da loja.'),
      rastrocode.apiKey ? item('rastreio', 'Rastreamento (Rastrocode)', 'Entrega', 'ligado', 'Chave configurada no servidor. Envie os pedidos pagos em Vendas → Rastreio (RastroCode); o código de rastreio é registrado no pedido.')
        : item('rastreio', 'Rastreamento (Rastrocode)', 'Entrega', 'desligado', 'Falta RASTROCODE_API_KEY no servidor.'),
      pixel('meta', 'Pixel da Meta (Facebook e Instagram Ads)', analytics.metaPixel, 'Cole o ID do pixel abaixo para medir as vendas dos anúncios da Meta.'),
      pixel('tiktok', 'Pixel do TikTok Ads', analytics.tiktokPixel, 'Cole o ID do pixel abaixo para medir as vendas dos anúncios do TikTok.'),
      pixel('ga4', 'Google Analytics 4', analytics.ga4, 'Opcional. Cole o ID de medição (G-…) abaixo.'),
      !metaCapi ? item('meta_capi', 'Meta: API de Conversões (servidor)', 'Anúncios e medição', 'desligado', 'Opcional. Gere o token no Gerenciador de Eventos (mesmo pixel do campo acima), cadastre META_CONVERSIONS_TOKEN na Vercel e publique a loja de novo.')
        : metaCapi.error ? item('meta_capi', 'Meta: API de Conversões (servidor)', 'Anúncios e medição', 'atencao', metaCapi.error)
        : item('meta_capi', 'Meta: API de Conversões (servidor)', 'Anúncios e medição', 'ligado', 'Token configurado. Visualização de produto, carrinho, início de checkout e compra paga também saem do servidor para o mesmo pixel (só de quem aceitou os cookies), sem contar duas vezes.' + (metaCapi.testCode ? ' Modo de teste ligado (META_TEST_EVENT_CODE): remova depois de conferir.' : '')),
      item('cookies', 'Aviso de cookies (LGPD)', 'Anúncios e medição', 'ligado',
        consentMode === 'off' ? 'Desligado por configuração (COOKIE_CONSENT=off).' : 'Os pixels só carregam depois que o visitante aceita a medição.'),
      tiktokEventsItem(env),
      tiktokAdsItem(env),
      item('leads', 'Cadastro de leads (sem login)', 'Anúncios e medição', 'ligado', 'Formulário "Receba ofertas" no rodapé da loja. Os contatos aparecem em Marketing → Leads.'),
      item('utm', 'Campanhas (UTM)', 'Anúncios e medição', 'ligado', 'A loja guarda a campanha do link do anúncio por 30 dias e grava no pedido.'),
      env.PRODUCT_MEDIA_BASE_URL ? item('imagens', 'Imagens dos produtos (Supabase Storage)', 'Loja', 'ligado', 'Fotos servidas pela própria loja, redimensionadas.')
        : item('imagens', 'Imagens dos produtos (Supabase Storage)', 'Loja', 'desligado', 'Falta PRODUCT_MEDIA_BASE_URL no servidor: a loja mostra produtos sem foto.'),
      site.whatsapp ? item('whatsapp', 'WhatsApp de atendimento', 'Loja', 'ligado', 'Botão de atendimento ativo na loja.', { valor: '+' + site.whatsapp })
        : item('whatsapp', 'WhatsApp de atendimento', 'Loja', 'desligado', 'Falta WHATSAPP_NUMBER no servidor (DDI + DDD + número).'),
      site.company.email ? item('email', 'E-mail de atendimento', 'Loja', 'ligado', 'Mostrado nas páginas de contato e políticas.', { valor: site.company.email })
        : item('email', 'E-mail de atendimento', 'Loja', 'desligado', 'Falta COMPANY_EMAIL no servidor.'),
      !whatsapp ? item('whatsapp_api', 'WhatsApp: confirmação de pagamento (API oficial da Meta)', 'Loja', 'desligado', 'Para enviar a confirmação automática, cadastre na Vercel WHATSAPP_CLOUD_TOKEN e WHATSAPP_PHONE_NUMBER_ID e publique a loja de novo.')
        : whatsapp.error ? item('whatsapp_api', 'WhatsApp: confirmação de pagamento (API oficial da Meta)', 'Loja', 'atencao', 'Configuração incompleta: ' + whatsapp.error + '.')
        : item('whatsapp_api', 'WhatsApp: confirmação de pagamento (API oficial da Meta)', 'Loja', 'ligado', 'Token e número configurados no servidor. Ligue a mensagem e informe o modelo aprovado abaixo.', { valor: 'Número ' + whatsapp.phoneNumberId }),
      Buffer.isBuffer(cpf) ? item('cpf', 'CPF dos clientes (criptografado)', 'Loja', 'ligado', 'O CPF de cada pedido é gravado criptografado e aparece no pedido para administrador, gerente e atendimento.')
        : cpf?.error ? item('cpf', 'CPF dos clientes (criptografado)', 'Loja', 'atencao', cpf.error + '. O CPF não está sendo gravado.')
        : item('cpf', 'CPF dos clientes (criptografado)', 'Loja', 'desligado', 'Falta CPF_ENCRYPTION_KEY (32+ caracteres) no servidor: o CPF vai só para o gateway e não fica salvo.'),
      env.ANTHROPIC_API_KEY ? item('ia_avaliacoes', 'IA das avaliações (Anthropic)', 'Loja', 'ligado', 'Correção de ortografia, leitura de prints, sugestão de resposta e resumo no painel. A IA nunca escreve avaliação.')
        : item('ia_avaliacoes', 'IA das avaliações (Anthropic)', 'Loja', 'desligado', 'Opcional. Para usar a IA em Avaliações, cadastre ANTHROPIC_API_KEY na Vercel e publique a loja de novo.'),
      item('catalogo', 'Catálogo (Google Drive)', 'Loja', 'atencao', 'Sem sincronização automática: os produtos são cadastrados no painel ou importados por CSV.'),
    ],
  };
}

function tiktokEventsItem(env) {
  const c = tiktokEventsConfig(env), nome = 'TikTok: Events API (servidor)';
  if (!c) return item('tiktok_eventos', nome, 'Anúncios e medição', 'desligado', 'Opcional. No TikTok Events Manager, abra o pixel → Configurações → gere o token da Events API, cadastre TIKTOK_EVENTS_ACCESS_TOKEN na Vercel e publique a loja de novo.');
  if (c.error) return item('tiktok_eventos', nome, 'Anúncios e medição', 'atencao', c.error);
  return item('tiktok_eventos', nome, 'Anúncios e medição', 'ligado', 'Token configurado. Visualização de produto, carrinho, início de checkout e compra paga também saem do servidor para o mesmo pixel (só de quem aceitou os cookies).' +
    (c.testCode ? ' Modo de teste ligado (TIKTOK_EVENTS_TEST_CODE): os eventos aparecem em Test Events. Apague a variável depois de conferir.' : ''));
}

function tiktokAdsItem(env) {
  const c = tiktokAdsConfig(env);
  if (!c) return item('tiktok_ads', 'TikTok Ads (métricas das campanhas)', 'Anúncios e medição', 'desligado', 'Para ver gasto, cliques e conversões das campanhas no painel, cadastre na Vercel TIKTOK_ADS_ACCESS_TOKEN e TIKTOK_ADS_ADVERTISER_ID (e CRON_SECRET para a atualização diária).');
  if (c.error) return item('tiktok_ads', 'TikTok Ads (métricas das campanhas)', 'Anúncios e medição', 'atencao', c.error);
  return item('tiktok_ads', 'TikTok Ads (métricas das campanhas)', 'Anúncios e medição', 'ligado',
    'Conta de anúncios ' + c.advertiserId + '. Atualização ' + (env.CRON_SECRET ? 'diária automática e' : 'pelo botão "Atualizar agora" (sem CRON_SECRET não há atualização diária)') + (env.CRON_SECRET ? ' pelo botão "Atualizar agora".' : '.'), { valor: c.advertiserId });
}

/** Grava o status no banco (tabela da migração 023). Sem a migração, não faz nada. */
export async function reportIntegrations(db, status) {
  const { rows: [r] } = await db.query("SELECT to_regclass('sports.integration_status') IS NOT NULL AS ok");
  if (!r?.ok) return false;
  await db.query('UPDATE sports.integration_status SET status = $1::jsonb, reported_at = now() WHERE singleton', [JSON.stringify(status)]);
  return true;
}
