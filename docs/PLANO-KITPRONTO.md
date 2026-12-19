# Plano: SportsChuteiras → Kit Pronto (Fase 0, só análise)

Data: 19/12/2026. Branch: `claude/brave-mayer-vzlrxq`. Nenhum código foi alterado nesta fase.

Linha de base antes de qualquer mudança: `npm test` → 397 testes, 396 passam, 1 cancelado
(`installments: a slow lookup…`, teste de tempo, já instável); `npm run check` → "Sintaxe OK em 223 arquivo(s)".

---

## 0. Alertas que precisam de atenção ANTES de qualquer deploy

| # | Risco | Onde | O que fazer |
|---|---|---|---|
| A1 | **O painel copiado aponta para o Supabase de PRODUÇÃO da SportsChuteiras** (URL do projeto e chave publicável fixas) e para `www.sportschuteiras.com`. Publicar `admin-web/` como está = painel novo lendo/escrevendo no banco da outra loja. | `admin-web/conexao.js`, `admin-web/vercel.json` (CSP), `admin-web/index.html` | Fase 1: gerar `conexao.js` no build a partir de variáveis do projeto do painel; nada fixo. |
| A2 | Widget de rastreio usa por padrão o ID da conta Rastrocode da SportsChuteiras. | `server/store-config.mjs` (`RASTROCODE_WIDGET_SRC` com valor padrão) | Tirar o padrão; sem variável, sem widget. |
| A3 | Remetente de e-mail fixo `sportschuteirasofc@gmail.com`. | `server/gmail.mjs` | Variável `GMAIL_REMETENTE` + nome da loja. |
| A4 | Origem do painel padrão = `sportschuteiras.org`. | `server/app.mjs:106` | Sem padrão: só `ADMIN_PANEL_ORIGIN`. |
| A5 | Fatura do cartão mostraria "SPORTSCHUTEIRAS"; descrições de cobrança Pix/Stripe/MP com o nome antigo. | `mercadopago-card.mjs` (`statement_descriptor`), `stripe-checkout.mjs`, `paradise.mjs`, `omegapay.mjs` | Ler do store-config (`STORE_NAME`, `STATEMENT_DESCRIPTOR`). |
| A6 | Logos e ícones são da SportsChuteiras. | `server/assets/logo-*.{webp,jpg}`, `favicon-64.png`, `admin-web/icone-*.png`, `favicon.ico` | Logo em texto até você mandar os arquivos da marca nova. |
| A7 | **`docs/design/` não existe neste repositório.** Só há `docs/redesign/`, que são capturas da SportsChuteiras. | — | Preciso dos arquivos de layout (ver Perguntas). |

---

## 1. Mapa do que é específico da SportsChuteiras

Contagem feita com grep (sem `node_modules` e sem `previa/midia`):

| Termo | Arquivos | Ocorrências |
|---|---|---|
| `SportsChuteiras` / `Sports Chuteiras` / `sports-chuteiras` | 72 | 195 |
| `sportschuteiras.com` | 12 | 25 |
| `sportschuteiras.org` | 5 | 8 |
| `sportschuteiras.online` | 2 | 3 |
| Slogan "O futebol começa nos seus pés" | 7 | 7 |
| `chuteira` | 140 | 746 |
| `numeração` | 67 | 279 |
| `futsal` / `society` / `trava mista` | 50 | 394 |
| `luva` (luvas de goleiro, tamanhos 5–12) | 17 | 120 |

### 1.1 Marca e slogan (código que roda)
- `server/store-config.mjs` → `site.name`, `site.slogan`, `site.description` **fixos**; mensagem padrão do WhatsApp com o nome.
- `server/storefront.mjs` (13), `server/store-markup.mjs` (10), `server/store-pages.mjs` (6): títulos, SEO, textos institucionais, "Sobre", rodapé.
- `server/loja-checkout.mjs` (4), `server/recuperacao-email.mjs` (8, cabeçalho do e-mail com slogan), `server/notificacoes-painel.mjs` (texto do push com slogan), `server/clientes-galeria.mjs`, `server/avaliacoes-ia.mjs` (prompt do sistema: "loja brasileira de chuteiras"), `server/admin-app.mjs`, `server/admin-catalog.mjs`.
- Comentários de cabeçalho em `server/assets/{ui,store,oferta}.js`, `store.css` ("Clube SportsChuteiras").
- Sais criptográficos com o nome: `server/cpf-cripto.mjs` (`'sportschuteiras:cpf:'`) e `server/gmail.mjs` (HKDF `'sportschuteiras'`). Banco novo → podem mudar sem perda; vão para um valor neutro fixo (`kitpronto`) ou variável.
- `server/mercadopago-relatorios.mjs`: prefixo dos arquivos de relatório.
- `server/shipping-melhor-envio.mjs`: `appName='Sports Chuteiras'`.
- Painel: `admin-web/index.html` (5, inclui tela de login com slogan), `painel.js` (4), `home-estado.js` (textos padrão da home), `oferta-textos.mjs`, `marketing.js` (modelo de mensagem "sua chuteira"), `manifest.webmanifest`, `sw.js`, `relatorios-extra.js`, `whatsapp.js`, `pix-avulso.js`, `leads.js`.
- Migrações com dado de marca: `020_catalogo_comercial.sql` (coleção "Chuteiras Premium"), `048_lgpd_clientes.sql` (`'loja','SportsChuteiras'` na exportação LGPD).
- `package.json` / `package-lock.json` (`sports-chuteiras`), `render.yaml` (`sports-chuteiras-admin`), `.claude/launch.json`.

### 1.2 Domínios
- Código: `admin-web/conexao.js`, `admin-web/vercel.json` (CSP), `admin-web/index.html` (link "Ir para a loja"), `server/app.mjs` (padrão do painel), `scripts/dev-local.mjs` (troca de URL na prévia).
- Docs: `README.md`, `CLAUDE.md`, `.env.example` (3 comentários com URL de webhook), `STRIPE_INTEGRATION_TODO.md`, `docs/VERCEL.md`, `docs/PENDENCIAS.md`, `docs/AUDITORIA.md`, `docs/RECUPERACAO-EMAIL.md`.

### 1.3 Categorias e departamentos de chuteira
- Banco: `sports.categories.department` com CHECK `('chuteiras','bolas','bolsas','garrafas','acessorios','camisas')` (migrações 020 e 042); `sports.tamanhos_do_departamento` (042) devolve `32…46` para chuteiras, `5…12` luvas, `P…XGG` camisas, `Único` resto.
- Loja: `server/catalogo-comercial.mjs` → `DEPARTMENTS`, `fallbackMenu` (sem migração "tudo é chuteira"); `storefront.mjs` → `footwearCategory()` decide se o rótulo é "Numeração" ou "Tamanho"; histórias por piso (campo/society/futsal), tabela de medidas por marca, `/comparar` (piso, material), `/oferta` (quiz piso + numeração, `server/oferta.mjs` com `QUIZ_SIZES = 32…46`).
- Painel: `admin-web/pastas-plano.js` (`CATEGORIAS_CHUTEIRA`), `importar-pastas.js`, `produtos.js` (tamanhos por tipo), `homepage.js` (tabelas de medidas), `atributos.js` (atributos por tipo).
- Migrações só de limpeza de dados da loja antiga: `030_separar_chuteiras`, `041_luvas_tamanhos`, `042_categorias_produtos` (parte de ajuste). Em banco vazio não fazem nada, mas continuam necessárias porque criam funções usadas depois.

### 1.4 Numeração 32–46 escrita no código
- `server/storefront.mjs:250, 303, 376` e `server/store-markup.mjs:413`, `server/store-pages.mjs:45` (textos "Numeração do 32 ao 46").
- `server/store-markup.mjs:499` (ordenação numérica de tamanhos).
- `server/oferta.mjs:13, 36` (quiz).
- `admin-web/home-estado.js:27`, `importar-pastas.js`, `pastas-plano.js:11`, `produtos.js:32, 149`.
- Migrações 041 e 042 (`generate_series(32, 46)` na importação por pastas).

### 1.5 Textos de frete e prazos
- `server/store-config.mjs` → `shippingOptions`: **Frete grátis 8–10 dias (R$ 0)** e **Expresso até 3 dias (R$ 30,00)**, prazos "informados pela operação em 06/12 e 13/12/2026" — são da operação da SportsChuteiras, não valem para a loja nova.
- `server/store-pages.mjs:4` (texto "frete grátis em até 10 dias ou expresso em até 3 dias"), `DELIVERY_ESTIMATE` no `.env.example`, `SUPPORT_HOURS` padrão "Segunda a sexta, das 9h às 18h".
- `server/frete.mjs` (feriados nacionais, `FRETE_FERIADOS_EXTRAS`).

### 1.6 Documentação
- `CLAUDE.md`, `README.md`, `ENTREGA-PAINEL.md`, `STRIPE_INTEGRATION_TODO.md`, `docs/*.md` (AUDITORIA, AUDITORIA-PAINEL, PENDENCIAS, PERFIS-E-PERMISSOES, RECUPERACAO-EMAIL, RELATORIO-FINAL, VERCEL), `docs/redesign/` (capturas), `previa/` (375 arquivos de mídia + prévia antiga com fotos de chuteira).

### 1.7 Crons (`vercel.json`)
| Rota | Horário (UTC) | O que faz | Proposta |
|---|---|---|---|
| `/api/cron/tiktok-ads` | 09:00 | Puxa gasto/cliques/conversões do TikTok Ads | **Manter** (o painel Tráfego depende dele; sem token, não faz nada) |
| `/api/cron/resumo-painel/manha` | 12:00 | Push de resumo para o painel | Remover no começo |
| `/api/cron/resumo-painel/tarde` | 18:00 | idem | Remover |
| `/api/cron/resumo-painel/noite` | 00:00 | idem | Remover |
| `/api/cron/pedidos-avaliacao` | 13:00 | Pede avaliação por WhatsApp Cloud | Remover (sem pedidos entregues nem WhatsApp Cloud no começo) |

As rotas continuam no código; só saem do agendamento. Religar = devolver a linha no `vercel.json`.

### 1.8 Variáveis de ambiente
- Lidas pelo servidor mas **ausentes do `.env.example`**: `CPF_ENCRYPTION_KEY`, `FRETE_GRATIS_DIAS`, `FRETE_EXPRESSO_DIAS`, `FRETE_FERIADOS_EXTRAS`, `MERCADOPAGO_PIX_RECEBEDOR`, `META_CONVERSIONS_TOKEN`, `META_GRAPH_VERSION`, `META_TEST_EVENT_CODE`, `RASTROCODE_WIDGET_SRC`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `WHATSAPP_CLOUD_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_GRAPH_VERSION`.
- `ADMIN_PANEL_ORIGIN` aparece duas vezes no `.env.example`.
- O painel (`admin-web/`) é site estático e hoje não lê variável nenhuma.

---

## 2. Como a "numeração" funciona hoje (ponta a ponta)

A numeração é a coluna genérica **`sports.variants.size_label` (text)**. Uma variante = produto + `size_label` + `color_label`, com SKU, preço, promoção e estoque (`sports.inventory`, ou `unlimited_stock`). Não há restrição de valores no banco: "32", "Único", "P" e "1º ao 5º ano" são igualmente válidos. Isso torna a troca para "série" barata.

| Etapa | Onde | Como usa |
|---|---|---|
| Catálogo | `server/catalog-data.mjs` (filtro por tamanho, "numerações com estoque" no card), views `sports.catalog`/`checkout_catalog` (002, 004) | filtra e lista `size_label` |
| Página do produto | `storefront.mjs:468-500` (seletor `size-picker`), `ui.js:229-270` (validação "Escolha sua numeração") | rótulo "Numeração (BR)" se `footwearCategory()`, senão "Tamanho"; valor enviado `size|cor` |
| Carrinho | `loja-checkout.mjs:563-569` (cookie com SKU), `:623, :653` ("nº 39", "Numeração 39") | valida estoque do SKU; texto fixo "nº"/"Numeração" |
| Checkout / frete | `loja-checkout.mjs:779-795` (cotação: `numeracao`), `ui.js:734-830` | texto "nº X" na cotação |
| Pedido | `sports.order_items.size_snapshot` (cópia do `size_label` no momento da compra), RPCs de criação (006/020/044) | snapshot imutável |
| Página do pedido, e-mail, push, rastreio | `loja-checkout.mjs:1041, 1153`, `recuperacao-email.mjs`, `notificacoes-painel.mjs`, `rastrocode.mjs` | mostra "nº X" |
| Painel | `produtos.js` (aba "Numerações e preços", chips 32–46), `pedido-manual.js` (select "Numeração"), `editar-lote.js`, `relatorios-extra.js` ("Tamanhos mais vendidos", "Numerações esgotadas"), `conversao.js` ("Últimas {n} unidades nesta numeração"), `importar-pastas.js` | rótulos e lista de tamanhos por tipo |
| Banco | `tamanhos_do_departamento()` (042), `ajustar_tamanhos()`, relatórios 051, importação 026/041/054 | lista de tamanhos por departamento |

**Decisão técnica proposta:** manter `size_label` no banco (renomear quebraria ~60 migrações e RPCs) e mudar só o **significado e o rótulo**: departamento novo `kits` cujos tamanhos são `Educação Infantil`, `1º ao 5º ano`, `6º ao 9º ano`; o rótulo da variação vira configuração da loja (`variationLabel = "Série"`) em vez do `footwear ? 'Numeração' : 'Tamanho'` espalhado. Ordem das séries por lista fixa (hoje a ordem é numérica).

---

## 3. Plano por fase

Cada fase termina com `npm test` + `npm run check` e um commit (ou poucos) próprio. Testes que usam fixtures de chuteira serão adaptados na fase em que o comportamento muda (43 dos 83 arquivos de teste citam chuteira/numeração), sem apagar cobertura.

### Fase 1 — Marca e configuração
1. `CLAUDE.md` reescrito para Kit Pronto (público mães e pais; tom simples, confiável, colorido; kits por série; regras de preservação e de integrações mantidas).
2. `server/store-config.mjs`: `STORE_NAME`, `STORE_SLOGAN`, `STORE_DESCRIPTION`, `STORE_STATEMENT_DESCRIPTOR`, `WHATSAPP_MESSAGE`, `GMAIL_REMETENTE`, `ADMIN_PANEL_ORIGIN` (sem padrão de domínio), `RASTROCODE_WIDGET_SRC` sem padrão, prazos/valores de frete por variável **sem padrão herdado da SportsChuteiras** (ver Perguntas). Todo módulo que hoje escreve "SportsChuteiras" passa a ler `site.name`.
3. Painel: `scripts/gerar-conexao-painel.mjs` roda no build do projeto `admin-web` e gera `conexao.js` + a CSP (meta) a partir de `PAINEL_SUPABASE_URL`, `PAINEL_SUPABASE_PUBLISHABLE_KEY`, `PAINEL_LOJA_URL`, `PAINEL_NOME`. O header fixo do `vercel.json` do painel fica só com o que não depende de domínio (`frame-ancestors`, `object-src`, `base-uri`). `manifest.webmanifest`, `sw.js`, login e títulos com o nome novo.
4. `.env.example` reorganizado em blocos (Loja · Banco · Pagamentos · Frete · Medição · Integrações · Painel), com as 15 variáveis que faltavam e sem domínios da SportsChuteiras.
5. `vercel.json`: fica só o cron do TikTok Ads.
6. `package.json` (`kit-pronto`), `render.yaml` e `.claude/launch.json` (caminho antigo `Sports-Chuteiras/`).
7. Logo provisório em texto; os arquivos de imagem antigos saem do uso (não do repositório, até você confirmar).
8. README e `docs/VERCEL.md` atualizados; docs históricas da SportsChuteiras (AUDITORIA, RELATORIO-FINAL, redesign, `previa/`) movidas para `docs/legado-sportschuteiras/` ou removidas — **preciso da sua decisão**.

### Fase 2 — Catálogo de kits
1. Migração nova `063_kitpronto.sql` (aditiva, roda depois das 62 existentes):
   - departamento `kits` no CHECK; `tamanhos_do_departamento('kits')` → as 3 séries;
   - coluna `child_name text` (até 60 caracteres, opcional) em `sports.order_private_details` — é dado pessoal de criança, por isso fica na tabela privada, entra na exportação/anonimização LGPD e no detalhe do pedido do painel;
   - configuração do order bump (produto de etiquetas + ligado/desligado) nas configurações da loja que o painel já edita.
2. Order bump = produto real "Etiquetas com o nome da criança" (variação `Único`, estoque ilimitado). Preço editado no painel como qualquer produto, recalculado no servidor, entra em `order_items`, relatórios, cupons e frete sem código paralelo. Checkbox no checkout; ao marcar, aparece o campo "Nome da criança". Sem produto configurado ou sem preço, o bump não aparece.
3. Seed opcional `db/seed/kitpronto-produtos.sql`: Kit Essencial R$ 99,00, Kit Completo R$ 149,00 (destaque), Kit Premium R$ 219,00, cada um com as 3 séries; etiquetas sem preço inventado. Conteúdo dos kits fica vazio até você mandar (ver Perguntas).
4. Loja e painel trocam "Numeração/nº" por `site.variationLabel` ("Série"); categorias, histórias de piso, tabela de medidas, quiz `/oferta` e `/comparar` (piso/material) saem da navegação. Código das luvas/camisas/chuteiras no painel (`CATEGORIAS_CHUTEIRA`, importação por pastas com 32–46) é substituído pelos tipos novos.
5. Sem seed de categorias de chuteira; o menu passa a ser montado pelos departamentos do Kit Pronto.

### Fase 3 — Loja
1. Home nova, mobile primeiro, seguindo `docs/design/` (quando eu tiver): faixa de urgência com data limite de entrega (configurável; sem data, a faixa some), hero, 3 kits com o Completo em destaque, compra por série (link para o catálogo filtrado pela série), como funciona, order bump explicado, dúvidas, rodapé.
2. Botão de WhatsApp fixo: "Mande a lista da escola que a gente monta" (só aparece com `WHATSAPP_NUMBER`).
3. Paleta e tipografia novas em `store.css` (sem fontes externas, a CSP bloqueia).
4. Checkout Pix + cartão, frete, cupons, rastreio e recuperação de Pix **sem mudança de regra**: só textos e o bump.

### Fase 4 — Painel
- Mesmo painel com a marca nova; rótulos "Série"; aba de order bump/etiquetas; nome da criança no detalhe do pedido e na impressão/separação.
- Dashboard, pedidos, tráfego (TikTok Ads), recuperação e cupons: sem mudança de lógica; passam a ler o banco novo via `conexao.js` gerado (Fase 1).
- Remover do menu o que só fazia sentido para chuteiras (tabelas de medidas, importação por pastas de chuteira).

### Fase 5 — Infraestrutura
1. Supabase novo: aplicar `db/migrations/001…063` em ordem (os testes já fazem isso num Postgres em memória a cada execução; vou acrescentar um teste "do zero até a 063" e um arquivo único `db/kitpronto-do-zero.sql` para colar no SQL Editor). `db/verificar_migracoes.sql` confere o resultado. Bucket `produtos` e políticas são criados pelas migrações.
2. Lista completa de variáveis da Vercel em `docs/VERCEL.md`, separada em **Loja** e **Painel**, marcando obrigatória/opcional e de onde tirar cada valor.
3. `scripts/gerar-tokens-webhook.mjs`: gera localmente `VIZZIONPAY_WEBHOOK_TOKEN`, `OMEGAPAY_WEBHOOK_TOKEN`, `PARADISE_WEBHOOK_TOKEN`, `CRON_SECRET`, `CPF_ENCRYPTION_KEY` (você roda e cola na Vercel; nada vai para o repositório nem para o chat). `MERCADOPAGO_WEBHOOK_SECRET` e `STRIPE_WEBHOOK_SECRET` são emitidos pelos painéis do Mercado Pago e da Stripe.
4. URLs de webhook com o domínio novo (`https://<DOMINIO>/webhooks/{vizzionpay|omegapay|paradise}/<token>`, `/webhooks/mercadopago`, `/webhooks/stripe`) e callback do Gmail.
5. Eu não tenho acesso ao Supabase nem à Vercel daqui: aplicar migrações e cadastrar variáveis fica com você, com o passo a passo.

---

## 4. Perguntas (preciso das respostas para executar sem inventar)

1. **Layout:** `docs/design/` não existe. Pode enviar os arquivos (imagens/Figma exportado/HTML) para eu colocar em `docs/design/`? Sem eles, faço a Fase 3 com a estrutura de seções que você listou e paleta própria.
2. **Data limite de entrega** da faixa de urgência (ex.: "pedidos até 25/01 chegam antes da volta às aulas")? Vai ser editável no painel; se não houver data, a faixa fica oculta.
3. **Frete:** quais opções, valores e prazos da operação nova? Hoje o código assume R$ 0 em 8–10 dias e R$ 30 em até 3 dias (da SportsChuteiras). Proposta: sem valor padrão, configuração obrigatória.
4. **Conteúdo de cada kit** (itens do Essencial, Completo e Premium, por série)? Sem isso as descrições ficam vazias.
5. **Preço por série:** o mesmo para as três séries de cada kit? (Assumirei que sim.)
6. **Estoque:** kits montados sob encomenda (ilimitado) ou estoque controlado por série?
7. **Etiquetas:** preço inicial? (Fica configurável; sem preço, o bump não aparece.)
8. **Gateways:** quais a loja nova vai usar (VizzionPay, OmegaPay, Paradise, Mercado Pago Pix/cartão, Stripe)? O código de todos fica; só muda o que precisa ser configurado.
9. **Domínios** da loja e do painel (se já existirem)? Ficam só em variáveis, mas preciso para a lista de webhooks.
10. **Docs e prévia antigas** (`docs/AUDITORIA*.md`, `RELATORIO-FINAL.md`, `docs/redesign/`, `previa/` com 375 arquivos de mídia de chuteiras): mover para `docs/legado-sportschuteiras/` ou apagar deste repositório?
11. **Crons:** confirma manter só o TikTok Ads e tirar resumo do painel (3) e pedido de avaliação?

Dados da empresa (razão social, CNPJ, endereço, e-mail, DPO, horário de atendimento): ficarão **vazios** nas variáveis; a loja já esconde o que não estiver preenchido e o painel lista o que falta.

---

## Andamento

### Fase 1 (concluída em 19/12/2026)
- Marca, slogan, descrição, fatura do cartão e mensagem do WhatsApp: `STORE_*` e `WHATSAPP_MESSAGE` (padrão provisório "Kit Pronto").
- Frete só por `FRETE_GRATIS_DIAS` / `FRETE_EXPRESSO_DIAS` + `FRETE_EXPRESSO_VALOR`, sem padrão: sem frete, o checkout não liga.
- Sem horário de atendimento, widget Rastrocode, remetente Gmail nem origem de painel padrão.
- Painel: `admin-web/build.mjs` gera conexão, CSP e manifesto a partir de `PAINEL_*`; o repositório não aponta para banco nenhum.
- Logo provisório em texto (selo SVG com as iniciais) na loja e ícones neutros no painel. Os arquivos de logo antigos
  (`server/assets/logo-*`, `favicon-64.png`) continuam no repositório, mas não são mais servidos.
- `vercel.json`: só o cron do TikTok Ads. `.env.example`, `CLAUDE.md`, `README.md` e `docs/VERCEL.md` reescritos.
- Fica para as próximas fases: textos de chuteira/numeração (Fase 2/3), dados de marca nas migrações 020 e 048
  (sobrescritos na migração 063, Fase 2), `scripts/dev-local.mjs` depende de `catalogo-supabase/` que não veio na cópia (Fase 2).

### Fase 2 (concluída em 19/12/2026)
- Migração `063_kitpronto.sql` (aditiva, pode rodar de novo): departamentos `kits` e `complementos`, categorias
  `kits-escolares` e `complementos`, categorias de chuteira sem produto removidas, séries (Educação Infantil,
  1º ao 5º ano, 6º ao 9º ano) em `tamanhos_da_categoria`, `sports.ordem_serie`, `products.order_bump` (um por vez),
  `order_private_details.child_name` (até 60 caracteres) e `public.sc_order_bump` (painel). LGPD: o nome da criança
  aparece no pedido do painel, entra na exportação e é apagado na anonimização; a exportação não leva mais o nome da
  outra loja.
- Catálogo inicial em `db/seed/kitpronto-produtos.sql` (rodar uma vez depois das migrações): Kit Essencial R$ 99,
  Kit Completo R$ 149 e Kit Premium R$ 219, cada um nas 3 séries, mesmo preço, sob encomenda, **em rascunho** e com
  descrição vazia. "Etiquetas com o nome da criança" nasce como order bump **sem preço**.
- Loja: variação "Série" (seletor, catálogo, carrinho, pedido, e-mails, Rastrocode, Mercado Pago e Stripe), séries na
  ordem escolar, menu com Kits escolares primeiro, cor "Única" escondida.
- Checkout: caixa "Etiquetas com o nome da criança" (só com o produto publicado e com preço; o servidor soma o item com
  o preço do banco) e campo opcional "Nome da criança" (obrigatório quando as etiquetas são marcadas).
- Painel: categorias Kits escolares e Complementos, variações por série, "Séries e preços", caixa "Oferta no checkout
  (order bump)" na aba Publicação e o nome da criança no contato do pedido.
- Removidas as vantagens herdadas sem dado real ("Melhor preço do Brasil", "Mais de 7.000 entregas", "Garantia de
  90 dias", "Postagem imediata"); "frete grátis" na barra do topo e no checkout só aparece com a opção configurada.
- `scripts/dev-local.mjs` volta a subir: sem `catalogo-supabase/`, usa o seed e publica os kits só no banco local.
- Pendente com você: preço das etiquetas e conteúdo de cada kit (painel); depois publicar os 4 produtos.
- Fica para a Fase 3: home, textos e páginas institucionais ainda falam de chuteira (piso, numeração 32–46,
  comparador, pré-página /oferta, guia de tamanhos); a Fase 3 reescreve a vitrine.
