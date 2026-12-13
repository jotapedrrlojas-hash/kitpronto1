# Publicar a loja na Vercel

A loja (vitrine + painel `/admin`) roda como **uma função** da Vercel (`api/index.mjs`), que monta a mesma aplicação de `server/start.mjs`. O banco e o login continuam no Supabase.

## 1. Importar
1. Vercel → **Add New… → Project** → importe `sportchuteira`.
2. Deixe **Framework Preset = Other** e o **Root Directory** na raiz. O `vercel.json` já define instalação, build, região e rotas — não altere esses campos na tela.

## 2. Variáveis de ambiente (Settings → Environment Variables)

| Variável | Valor |
|---|---|
| `APP_ORIGIN` | Endereço final da loja, só a origem, ex.: `https://sportchuteira.vercel.app` (sem `/` no fim). Troque quando ligar o domínio próprio. |
| `SUPABASE_URL` | `https://<ref>.supabase.co` (Supabase → Project Settings → API) |
| `SUPABASE_PUBLISHABLE_KEY` | Chave **publicável** (`sb_publishable_…`). Nunca a `service_role`/secret. |
| `DATABASE_URL` | Supabase → **Connect → Transaction pooler** (porta **6543**), com a senha do banco. |
| `DATABASE_CA_PEM` | **Obrigatória com Supabase.** Supabase → Project Settings → Database → SSL Configuration → *Download certificate*; cole o conteúdo inteiro do `.crt` (de `-----BEGIN CERTIFICATE-----` até `-----END CERTIFICATE-----`). É um certificado público. Sem ele o log mostra `SELF_SIGNED_CERT_IN_CHAIN`. |
| `PRODUCT_MEDIA_BASE_URL` | Opcional: URL pública das fotos (ex.: bucket do Supabase Storage). |

As demais (`WHATSAPP_NUMBER`, `COMPANY_*`, pixels, Rastrocode, Paradise) estão em `.env.example` e `docs/PENDENCIAS.md`. Sem as quatro obrigatórias, o site responde "Loja em configuração" (503) em vez de quebrar.

Depois de salvar variáveis, faça **Redeploy** — elas só valem em novos deploys.

## 3. Banco
Aplicar no Supabase (SQL Editor, na ordem) as migrations de `db/migrations/` que ainda não foram aplicadas — no mínimo 009 a 011 para o painel; 012 só se for usar o envio à Rastrocode.

## 4. Região
`vercel.json` usa `pdx1` (Portland, EUA) porque o banco Supabase está em `us-west-2` (Oregon). A função precisa ficar ao lado do banco: cada página faz de 6 a 30 consultas e, com a função em `gru1` (São Paulo), cada uma atravessava o continente (~180 ms), deixando as páginas com 2 a 7 s de espera. Se o banco for migrado para `sa-east-1` (São Paulo), volte `regions` para `gru1`.

## Limitações conhecidas
- O limite de tentativas de login/cotação fica na memória de cada instância; na Vercel ele é mais fraco que num servidor único.
- A **prévia local** (`previa/`, carrinho e checkout simulados, painel com upload em disco) não roda na Vercel: ela grava arquivos e a Vercel não tem disco permanente.
- Deploys de pré-visualização (`*-git-*.vercel.app`) têm outro endereço; o login do `/admin` só funciona no endereço igual a `APP_ORIGIN`.

## Domínios
- **Loja** (este projeto): `www.sportschuteiras.com` como principal (a Vercel redireciona `sportschuteiras.com` para ele); `sportschuteiras.online` e `www.sportschuteiras.online` redirecionam para `www.sportschuteiras.com`. Depois de ativar, `APP_ORIGIN=https://www.sportschuteiras.com` e Redeploy. Atualize também a URL do webhook na Paradise.
- **Painel** (`admin-web/`): segundo projeto Vercel, importando o mesmo repositório com **Root Directory = `admin-web`** e domínio `www.sportschuteiras.org` (o `.org` sem www redireciona). `admin-web/vercel.json` redireciona `/` para `/admin`, serve os arquivos em `/admin/*` e envia cabeçalhos de segurança (noindex, sem cache, CSP, sem iframe). O endereço da loja usado pelo painel ("Ver loja" e links de campanha) fica em `admin-web/conexao.js` (`loja`).

## Checkout Pix (OmegaPay até R$ 200 + Paradise acima)
O carrinho, a finalização e o Pix ligam sozinhos quando **tudo** abaixo estiver pronto; até lá a loja mostra só o catálogo e o log diz `Checkout desligado: ...`.
1. Supabase → SQL Editor: rodar `db/checkout-supabase.sql` (pode rodar mais de uma vez). A última consulta deve mostrar três `true`.
2. Vercel (projeto da loja): `CHECKOUT_ENABLED=true`, `APP_ORIGIN` HTTPS e pelo menos um gateway completo:
   - **OmegaPay** (pedidos de até R$ 200,00): `OMEGAPAY_PUBLIC_KEY`, `OMEGAPAY_SECRET_KEY`, `OMEGAPAY_WEBHOOK_TOKEN` (32+ caracteres aleatórios). A URL do aviso vai junto com cada cobrança (`/webhooks/omegapay/<token>`); não precisa cadastrar no painel.
   - **Paradise** (pedidos acima de R$ 200,00): `PARADISE_API_KEY`, `PARADISE_API_BASE_URL`, `PARADISE_STORE_ID`, `PARADISE_WEBHOOK_TOKEN`.
   - Só com a OmegaPay, pedidos acima de R$ 200,00 recebem um aviso na finalização e não são criados. Só com a Paradise, ela atende todos os valores.
   Redeploy. O log mostra `Checkout Pix ligado: paradise + omegapay`.
3. Paradise → Webhooks: `https://www.sportschuteiras.com/webhooks/paradise/<PARADISE_WEBHOOK_TOKEN>` (com www), eventos Venda Aprovada/Pendente/Reembolsada.
4. Fazer uma compra real de valor baixo e conferir: QR Code aparece, pagamento confirma sozinho, pedido aparece no painel como confirmado.

Como funciona: preços e frete são recalculados no servidor; o pedido é criado uma única vez por formulário (duplo clique não duplica); o CPF vai só para o gateway (não fica no banco); o pedido só é confirmado com a consulta à API do gateway (webhook ou abertura da página do pedido; na OmegaPay, que bloqueia consultas repetidas, a página só consulta se o aviso atrasar mais de 2 minutos) — o conteúdo do aviso não é usado como prova; a página do pedido só abre no navegador que fez a compra.

## Rastreio do pedido
- A página `/rastrear-pedido` consulta o pedido por **número + e-mail da compra** e mostra só o que a loja registrou: etapas do histórico do pedido, transportadora e código de rastreio, e movimentações marcadas como vindas da transportadora. Não mostra dados pessoais.
- O widget da Rastrocode foi removido: ele gerava a linha do tempo no navegador, sem dados reais (ver `docs/AUDITORIA.md`).
- **Uma vez**, no Supabase → SQL Editor: rodar `db/migrations/014_envio.sql` (cria `sc_envio`). Sem isso, o painel mostra erro ao registrar envio.
- No painel (`www.sportschuteiras.org/admin` → Pedidos): "Registrar envio" (transportadora + código), "Marcar em trânsito" e "Marcar entregue". Cada passo fica no histórico do pedido e no log de auditoria.

## Cupons de desconto
- **Uma vez**, no Supabase → SQL Editor: rodar `db/migrations/015_cupons.sql` (tabelas de cupons e funções `coupon_evaluate`, `apply_order_coupon`, `sc_cupom`). Sem isso, o campo de cupom simplesmente não aparece na finalização.
- Criar e desativar no painel: **Marketing → Cupons** (perfis superadmin, administrador da loja, gerente e marketing). Nenhum cupom vem criado.
- Regras: desconto só sobre os produtos (frete não muda); percentual de 1% a 90%; valor fixo exige pedido mínimo maior que o desconto; limite de usos conta pedidos não cancelados (Pix expirado devolve o uso).
- O banco recalcula e confere o cupom ao criar o pedido, antes do Pix. O valor enviado ao gateway já vem com desconto.

## Visão geral do painel
- **Uma vez**, no Supabase → SQL Editor: rodar `db/migrations/016_visao_geral.sql` (cria `sc_pendencias`, só leitura). Sem isso, a visão geral continua igual, sem o bloco "Precisa de atenção agora".
- Mostra, com dados reais: pedidos pagos para preparar (e há quanto tempo o mais antigo espera), em preparação, em transporte, Pix válidos aguardando, pagamentos marcados para conferência, chamados abertos, SKUs esgotados, conversão de Pix em 7 dias e os últimos pagamentos.

## Notificações push do painel (celular)

1. Rode `db/migrations/039_notificacoes_push.sql` no SQL Editor do Supabase.
2. Gere as chaves uma única vez: `node scripts/gerar-chaves-vapid.mjs`.
3. No projeto da **loja** na Vercel (o que serve www.sportschuteiras.com), cadastre em Production:
   `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (ex.: `mailto:contato@sportschuteiras.com`) e
   `CRON_SECRET` (se ainda não existir; 32+ caracteres aleatórios). Faça um novo deploy da loja e do painel.
4. Cada admin abre o painel no celular → **Notificações no celular** → "Ativar notificações neste aparelho"
   (no iPhone: Safari → Compartilhar → Adicionar à Tela de Início, e ativar pelo app instalado; iOS 16.4+).

Resumos automáticos: `vercel.json` agenda `/api/cron/resumo-painel/{manha,tarde,noite}` às 12h, 18h e 0h UTC
(9h, 15h e 21h em Brasília). No plano Hobby a Vercel pode disparar em qualquer minuto daquela hora.
Trocar as chaves VAPID desativa os aparelhos inscritos: é preciso ativar de novo.
