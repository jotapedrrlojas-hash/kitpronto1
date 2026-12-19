# Publicar o Kit Pronto na Vercel

São **dois projetos Vercel** importando este mesmo repositório, e um **Supabase novo** só desta loja.
Nada aqui pode apontar para o banco, os domínios, as chaves ou os webhooks da SportsChuteiras.

> A lista completa de variáveis (loja × painel), os tokens de webhook novos e as URLs de webhook com o domínio
> novo entram na Fase 5 do plano (`docs/PLANO-KITPRONTO.md`). Este arquivo já vale para a configuração básica.

## 1. Loja (projeto da raiz)
1. Vercel → **Add New… → Project** → importe este repositório. **Framework Preset = Other**, **Root Directory** na raiz.
   O `vercel.json` define instalação, build, região (`pdx1`), rotas e o agendamento.
2. Variáveis (Settings → Environment Variables), todas descritas em `.env.example`:
   - Obrigatórias: `APP_ORIGIN`, `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `DATABASE_URL`, `DATABASE_CA_PEM`.
     Sem elas o site responde "Loja em configuração" (503).
   - Marca: `STORE_NAME` (e, se quiser, `STORE_SLOGAN`, `STORE_DESCRIPTION`, `STORE_STATEMENT_DESCRIPTOR`).
   - Frete: `FRETE_GRATIS_DIAS` e/ou `FRETE_EXPRESSO_DIAS` + `FRETE_EXPRESSO_VALOR`. **Sem frete, o checkout não liga.**
   - Checkout: `CHECKOUT_ENABLED=true`, um gateway completo e `CPF_ENCRYPTION_KEY`.
   - Painel: `ADMIN_PANEL_ORIGIN` = endereço do projeto do painel (sem ele, Rastreio e TikTok Ads não conectam).
3. Depois de salvar variáveis, **Redeploy** (elas só valem em deploys novos).

**Região:** `pdx1` combina com um Supabase em `us-west-2`. Se o Supabase novo for criado em `sa-east-1` (São Paulo),
troque `regions` para `gru1` no `vercel.json`: a função precisa ficar perto do banco.

**Agendamento:** só `/api/cron/tiktok-ads` (9h UTC), que exige `CRON_SECRET`. Os resumos do painel
(`/api/cron/resumo-painel/{manha,tarde,noite}`) e o pedido de avaliação (`/api/cron/pedidos-avaliacao`) continuam no
código, mas saíram do `vercel.json`; para religar, devolva a linha ao `crons`.

## 2. Painel (projeto com Root Directory = `admin-web`)
1. Novo projeto Vercel com o mesmo repositório, **Root Directory = `admin-web`**, Framework Preset = Other.
   `admin-web/vercel.json` roda `node build.mjs` e publica `admin-web/dist/`.
2. Variáveis do projeto do painel (o build falha sem as três primeiras, de propósito):

| Variável | Valor |
|---|---|
| `PAINEL_SUPABASE_URL` | `https://<ref>.supabase.co` do Supabase **novo** |
| `PAINEL_SUPABASE_PUBLISHABLE_KEY` | `sb_publishable_…` do mesmo projeto (chave publicável, não é segredo) |
| `PAINEL_LOJA_URL` | endereço da loja, ex.: `https://www.SEU_DOMINIO` |
| `PAINEL_NOME` | nome exibido no painel (opcional; padrão `Kit Pronto`) |

3. O build gera `dist/conexao.js`, a CSP do `index.html` (só o banco e a loja liberados) e o `manifest.webmanifest`
   com o nome. O `admin-web/conexao.js` do repositório não aponta para banco nenhum.
4. Teste local do build: `PAINEL_SUPABASE_URL=… PAINEL_SUPABASE_PUBLISHABLE_KEY=… PAINEL_LOJA_URL=… node admin-web/build.mjs`.

## 3. Banco (Supabase novo)
Aplicar `db/migrations/001…` em ordem no SQL Editor (o passo a passo "do zero" entra na Fase 5).
`db/verificar_migracoes.sql` confere o que foi aplicado.

## 4. Domínios
- Loja: domínio principal com `www`; depois `APP_ORIGIN=https://www.SEU_DOMINIO` e Redeploy.
- Painel: domínio próprio (ex.: `painel.SEU_DOMINIO`); depois `ADMIN_PANEL_ORIGIN` na loja e `PAINEL_LOJA_URL` no painel.
- Webhooks: `https://www.SEU_DOMINIO/webhooks/mercadopago`, `/webhooks/stripe` e `/webhooks/<gateway>/<token>` (Pix).

## Notificações push do painel (opcional)
1. `node scripts/gerar-chaves-vapid.mjs` (uma vez).
2. No projeto da loja: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (`mailto:` com o e-mail da loja). Redeploy.
3. No celular: painel → **Notificações no celular** → ativar. Trocar as chaves desativa os aparelhos inscritos.

## Limitações conhecidas
- O limite de tentativas de login/cotação fica na memória de cada instância.
- A prévia local (`previa/`) não roda na Vercel.
- Deploys de pré-visualização têm outro endereço; o login do painel depende de o endereço estar em `ADMIN_PANEL_ORIGIN`.
