# SportsChuteiras — checklist de lançamento

Atualizado em 06/12/2026. Nada aqui foi preenchido com dados inventados: enquanto um item estiver em aberto, a loja oculta o elemento ou mostra aviso neutro.

## 1. Banco (Supabase → SQL Editor, uma vez cada, nesta ordem)
- [ ] `db/migrations/014_envio.sql` — registrar envio e rastreio pelo painel.
- [ ] `db/migrations/015_cupons.sql` — cupons (o campo só aparece na finalização depois disso).
- [ ] `db/migrations/016_visao_geral.sql` — bloco "Precisa de atenção agora" na visão geral.
Todas são aditivas (só criam funções/tabelas). Mesmo assim, confira que o backup diário do Supabase está ativo antes de rodar.

- [ ] `db/migrations/031_leads_tiktok_ads.sql` — leads do formulário "Receba ofertas" (rodapé da loja) e métricas do TikTok Ads no painel. Sem ela, o formulário responde "indisponível" e as telas pedem a migração.

- [ ] Fase 1 de segurança (17/12/2026), nesta ordem: `045_upload_seguro.sql`, `046_selo_compra_verificada.sql`, `047_limite_tentativas.sql`, `048_lgpd_clientes.sql`. Cada uma tem reversão em `db/reverter/`. Atenção na 046: avaliações com o selo marcado à mão, sem pedido ligado, perdem o selo (a reversão devolve).
- [ ] Fase 2 de acesso (17/12/2026): rodar `049_seguranca_acesso.sql` **depois** da 048 (reversão em `db/reverter/049_seguranca_acesso_down.sql`). Ela liga o `pgrst.db_pre_request` do PostgREST (bloqueio do 2FA no banco). Antes de exigir 2FA de alguém:
  - Supabase → Authentication → **Multi-Factor** → TOTP ligado (já vem ligado nos projetos novos).
  - Supabase → Authentication → URL Configuration → **Redirect URLs**: adicionar `https://sportchuteira-admin-web.vercel.app/admin/` (link do "Esqueci minha senha").
  - Supabase → Authentication → **SMTP** próprio (o e-mail padrão do Supabase manda poucos e-mails por hora e cai no spam).
  - Supabase → Authentication → Email Templates → "Reset password": deixar o link padrão (`{{ .ConfirmationURL }}`).
  - No painel: ativar o seu 2FA em Configurações → Segurança da conta e só então marcar os perfis que precisam de 2FA.
  - Decidir a matriz de perfis em `docs/PERFIS-E-PERMISSOES.md`.
- [ ] Fase 3 de tráfego pago (17/12/2026): rodar `050_trafego_pago.sql` **depois** da 049 (reversão em `db/reverter/050_trafego_pago_down.sql`). Depois:
  - Painel → Marketing → **Tráfego pago** → Custos e alertas: preencher taxa do Pix e do cartão, imposto, custos fixos e o custo de cada produto (sem custo, o lucro aparece maior).
  - Gerar de novo o link dos anúncios do TikTok em Marketing → Campanhas e trocar no Ads Manager: o link novo leva `utm_id=__CID__` (ID do anúncio), que liga cada venda ao anúncio certo. Conferir na prévia de URL do TikTok que `__CID__` vira um número.
  - Vercel: `TIKTOK_EVENTS_ACCESS_TOKEN` (Events Manager → pixel → Configurações → Events API) para a Events API. Para conferir, usar por alguns minutos `TIKTOK_EVENTS_TEST_CODE` e olhar Test Events; depois apagar a variável.
  - Vercel (opcional): várias contas de anúncio em `TIKTOK_ADS_ADVERTISER_ID`, separadas por vírgula.
  - Conexão por OAuth (botão "Conectar TikTok") e Meta/Google/Kwai por API: dependem de app aprovado em cada plataforma (criado por você). Até lá, use o token atual do TikTok e o gasto manual para as outras.
- [ ] Fase 4 de relatórios (17/12/2026): rodar `051_relatorios_gerenciais.sql` **depois** da 050 (só cria funções; reversão em `db/reverter/051_relatorios_gerenciais_down.sql`).
- [ ] Fase 5 de avaliações (17/12/2026): rodar `052_avaliacoes_reais.sql` **depois** da 051 (reversão em `db/reverter/052_avaliacoes_reais_down.sql`). Opcional: `ANTHROPIC_API_KEY` na Vercel para a IA das avaliações; para o envio automático do link de avaliação, aprovar na Meta um modelo "Utilidade" com {{1}} primeiro nome e {{2}} link, e ligar em Avaliações → Pedidos de avaliação.
- [ ] Fase 6 de pedidos e pagamentos (17/12/2026): rodar `053_filas_pedidos.sql` **depois** da 052 (reversão em `db/reverter/053_filas_pedidos_down.sql`). Depois dela, pedido aceito pela RastroCode fica em "Aceito, falta postar" até alguém marcar a postagem em Pedidos; o cliente só vê o código depois disso. Taxas em Tráfego pago → Custos alimentam a taxa estimada de Vendas → Pagamentos → Transações.
- [ ] Fase 8 de importação (17/12/2026): rodar `054_importacao_conferencia.sql` **depois** da 053 (reversão em `db/reverter/054_importacao_conferencia_down.sql`). Depois dela, rascunhos importados aparecem com "estoque não conferido" até alguém conferir em Produtos → Numerações e preços.
- [ ] Fase 9 de relatórios e vitrine (18/12/2026): rodar `055_vitrine_campanhas.sql` **depois** da 054 (reversão em `db/reverter/055_vitrine_campanhas_down.sql`). Libera "Publicar só a /oferta" e o custo por pedido pago em Campanhas.
- [ ] Fase 10 (18/12/2026): abrir Vendas → Pagamentos → Saldo Mercado Pago na produção, clicar "Ativar relatório" nas duas abas e gerar um período. Se aparecer 401/403, o access token não tem permissão de relatórios (usar o token de produção da conta dona). Sem migração.
- [ ] Fase 11 (18/12/2026): depois de publicar, abrir Configurações → Banco de dados e conferir a lista "Rode nesta ordem" — ela substitui colar o db/verificar_migracoes.sql. Sem migração.
- [ ] Fase 12 (18/12/2026): rodar `056_cupom_por_cliente.sql` **depois** da 055 (reversão em `db/reverter/056_cupom_por_cliente_down.sql`). Libera "Usos por cliente" e "Quem usou" em Cupons.
- [ ] Fase 13 (18/12/2026): rodar `057_carrinho_abandonado.sql` **depois** da 056 (reversão em `db/reverter/057_carrinho_abandonado_down.sql`). Libera "pode me lembrar" na finalização e "Saíram antes do pedido" em Pedidos não pagos.
- [ ] Dashboard rápido (18/12/2026): rodar `058_dashboard_rapido.sql` **depois** da 057 (só cria funções e dois índices; reversão em `db/reverter/058_dashboard_rapido_down.sql`). Sem ela o painel funciona com as chamadas antigas em paralelo, mais devagar nos períodos longos.
- [ ] Sócios e repasses (18/12/2026): rodar `060_socios_repasses.sql` depois da 058 (só cria tabelas e funções próprias; reversão em `db/reverter/060_socios_repasses_down.sql`, que **apaga** os lançamentos). Sem ela, a tela avisa que falta a migração e o resto do painel segue igual.
- [ ] Fase 13: incluir na Política de Privacidade que, com a opção marcada, nome, contato e itens do carrinho ficam guardados por até 30 dias para lembrete (texto jurídico é decisão da loja).
- [ ] Recuperação por e-mail (18/12/2026): rodar `059_recuperacao_email.sql` (reversão em `db/reverter/059_recuperacao_email_down.sql`), criar o cliente OAuth no Google Cloud e cadastrar `GMAIL_OAUTH_CLIENT_ID` e `GMAIL_OAUTH_CLIENT_SECRET` na Vercel. Passo a passo em `docs/RECUPERACAO-EMAIL.md`. O envio para clientes só liga com `EMAIL_RECUPERACAO_ENVIO=ligado`.
- [ ] Fase 13 (opcional): modelo de WhatsApp aprovado pela Meta para lembrete automático de carrinho.
  - O lucro do Dashboard e dos Relatórios usa os custos e taxas de Tráfego pago → Custos e alertas: sem eles, o lucro aparece maior.
  - Carrinho abandonado **antes** de criar o pedido exige guardar o contato na finalização com consentimento (decisão sua sobre o texto do aviso). Hoje a tela "Pedidos não pagos" cobre quem criou o pedido e não pagou.

## 2. Pagamentos
- [ ] **VizzionPay (gateway principal, qualquer valor):** cadastrar na Vercel `VIZZIONPAY_PUBLIC_KEY`, `VIZZIONPAY_SECRET_KEY` e `VIZZIONPAY_WEBHOOK_TOKEN` (32+ caracteres aleatórios) e fazer redeploy. A tela Integrações do painel passa a mostrar "Gateway principal: VizzionPay".
- [ ] Fazer **um Pix real de valor baixo e um acima de R$ 200** (VizzionPay) e confirmar que o pedido muda sozinho para "Pagamento confirmado" e aparece na visão geral do painel.
- [ ] Depois de confirmar a VizzionPay, remover da Vercel as variáveis `PARADISE_*` (a API dela responde HTTP 400) e, se quiser, as `OMEGAPAY_*`. Enquanto existirem, só são usadas se a VizzionPay não estiver configurada.
- [ ] Revogar a Secret Key da Paradise que foi exposta em conversa e gerar uma nova (só na Vercel).

## 3. Dados da empresa (variáveis na Vercel → Settings → Environment Variables)
| Item | Variável | Enquanto vazio |
|---|---|---|
| WhatsApp oficial (DDI+DDD+número) | `WHATSAPP_NUMBER` | Botão não aparece; páginas dizem "canal em configuração" |
| Razão social | `COMPANY_LEGAL_NAME` | "Dados empresariais em preenchimento" nas políticas |
| CNPJ | `COMPANY_CNPJ` | Idem |
| Endereço | `COMPANY_ADDRESS` | Idem |
| E-mail oficial | `COMPANY_EMAIL` | Contato mostra só WhatsApp/horário |
| Encarregado LGPD | `DPO_EMAIL` | Privacidade orienta o canal de atendimento |
| Horário de atendimento | `SUPPORT_HOURS` | "Segunda a sexta, das 9h às 18h" — **confirme** |
| Redes sociais | `SOCIAL_INSTAGRAM_URL`, `SOCIAL_TIKTOK_URL` | Não aparecem no rodapé |
| Medição | `GA4_MEASUREMENT_ID`, `META_PIXEL_ID`, `TIKTOK_PIXEL_ID` | Nenhuma medição e nenhum aviso de cookies |
- [ ] Remover `DELIVERY_ESTIMATE` da Vercel se ainda existir (o texto padrão já reflete frete grátis até 10 dias / expresso até 3 dias).

## 3.1 TikTok Ads no painel (opcional, recomendado se anuncia no TikTok)
- [ ] Em business-api.tiktok.com/portal, criar um app com acesso à Marketing API (leitura de relatórios e campanhas), autorizar a conta de anúncios e gerar o Access Token de longo prazo.
- [ ] Na Vercel (projeto da loja): `TIKTOK_ADS_ACCESS_TOKEN`, `TIKTOK_ADS_ADVERTISER_ID` (só números) e `CRON_SECRET` (32+ caracteres aleatórios). Redeploy.
- [ ] Painel → Marketing → Campanhas e anúncios → "Atualizar agora". Depois disso, atualiza sozinho todo dia às 6h (horário de Brasília).
- [ ] Nos anúncios do TikTok, usar o link gerado em "Nova campanha" (plataforma TikTok Ads) para as vendas e leads entrarem na campanha certa.

## 4. Catálogo
- [ ] Descrições e características (piso, material) dos produtos — hoje ausentes no cadastro; a página só mostra o que existe.
- [ ] Confirmar procedência/licença das fotos, preços e estoque por numeração.
- [ ] Ao trocar uma foto, subir com **nome novo** (a versão reduzida fica em cache por até 30 dias).

## 5. Entrega e rastreio
- [ ] Para cada pedido pago: painel → Pedidos → "Iniciar preparação" → "Registrar envio" (transportadora + código). O cliente vê em `/rastrear-pedido`.
- [ ] Rastrocode: só se quiser envio automático — revogar a chave antiga, gerar nova e obter a documentação do formato do pedido. O widget de rastreio deles **não** deve voltar (gera movimentações fictícias; ver `docs/AUDITORIA.md`).

## 6. Domínios e e-mail
- [ ] Registros SPF e DMARC (TXT) do domínio, antes de enviar e-mails.
- [ ] Conferir o redirecionamento de `sportschuteiras.online` para `.com`.

## 7. Comunicação com clientes (opcional, depende de contratação)
- [ ] Provedor de e-mail transacional (modelos prontos em `server/notifications.mjs`).
- [ ] WhatsApp Business API oficial, se desejado.

## 8. Jurídico
- [ ] Revisão jurídica das políticas (publicadas como versão 1, com aviso em cada página): privacidade, cookies, termos, trocas, reembolso.
- [x] Regras dos cupons que você criar (ex.: um uso por cliente não é controlado hoje; só o limite total). → resolvido na Fase 12 (migração 056).

## Segurança — lembretes
- Nunca cole chaves ou tokens no chat; configure direto na Vercel.
- A chave antiga da Rastrocode e a Secret Key antiga da Paradise devem ser consideradas comprometidas.
