# Kit Pronto (nome provisório)

Loja de kits de material escolar para a volta às aulas (Educação Infantil, 1º ao 5º ano, 6º ao 9º ano), com painel
administrativo. Nome, slogan, contatos e domínio vêm das variáveis de ambiente (`.env.example`); não há catálogo de
demonstração, contas padrão nem credenciais no código.

Este repositório nasceu como cópia do projeto SportsChuteiras, que continua em outro repositório. Nenhum banco,
domínio, credencial ou webhook dela é usado aqui. Plano de transformação: [`docs/PLANO-KITPRONTO.md`](docs/PLANO-KITPRONTO.md).

- Publicação e variáveis na Vercel: [`docs/VERCEL.md`](docs/VERCEL.md)
- Instruções para quem desenvolve: [`CLAUDE.md`](CLAUDE.md)
- Documentos herdados da SportsChuteiras (histórico, ainda não revisados): `docs/AUDITORIA*.md`, `docs/RELATORIO-FINAL.md`,
  `docs/PENDENCIAS.md`, `docs/redesign/`, `previa/`.

## Arquitetura
- **Loja**: Node.js ≥ 22, Express 5, HTML renderizado no servidor (pouco JavaScript no navegador: `server/assets/ui.js`). Na Vercel roda como função (`api/index.mjs`, região `pdx1`, a mesma do banco Supabase em us-west-2); localmente, `server/start.mjs`.
- **Banco**: Supabase Postgres (projeto novo, só desta loja), esquema `sports` (nome interno herdado), migrações em `db/migrations/` (aplicar em ordem; todas aditivas). `db/checkout-supabase.sql` junta as do checkout.
- **Fotos**: Supabase Storage (bucket público `produtos`), servidas reduzidas e com cache pela rota `/img/<largura>/<arquivo>` (`server/imagens.mjs`).
- **Painel**: `admin-web/` — site estático (projeto Vercel separado; `build.mjs` gera a conexão com o banco a partir de `PAINEL_*`) que chama funções RPC do Supabase com checagem de perfil (`sc_painel`, `sc_operacao`, `sc_relatorio`, `sc_vitrine`, `sc_envio`, `sc_cupom`, `sc_pendencias`, `sc_catalogo_vitrine`, `sc_campanha`, `sc_marketing`, `sc_leads`, `sc_ads`). Toda alteração fica em `sports.admin_audit`.

## Módulos principais (`server/`)
| Arquivo | Função |
|---|---|
| `storefront.mjs`, `store-markup.mjs`, `store-pages.mjs` | Home, catálogo, produto, páginas institucionais, SEO |
| `catalog-data.mjs` | Consultas do catálogo (filtros, paginação, página do produto) |
| `catalogo-comercial.mjs` | Menu por departamento, coleções (Premium, Pronta entrega) e brindes/descontos do carrinho (migração 020; sem ela, a loja segue como antes) |
| `loja-checkout.mjs` | Carrinho (cookie), finalização, cupons, pedido idempotente, página do pedido com Pix |
| `vizzionpay.mjs`, `omegapay.mjs`, `paradise.mjs`, `pix-state.mjs` | Gateways Pix (VizzionPay principal, qualquer valor; OmegaPay até R$ 200 e Paradise como reserva) e regras de confirmação |
| `leads.mjs`, `tiktok-ads.mjs` | Cadastro de leads sem login (POST `/leads`, migração 031) e métricas reais do TikTok Ads (Marketing API, sincronização diária + botão no painel) |
| `rastreio-publico.mjs` | Rastreio por número do pedido + e-mail, só com etapas registradas |
| `imagens.mjs` | Redimensionamento das fotos com cache de CDN |
| `store-config.mjs` | Marca, frete, contatos e medição (vindos das variáveis de ambiente; frete sem valor padrão) |

## Regras de negócio que o código garante
- Preço, desconto, frete e total são sempre recalculados no servidor/banco; o navegador só envia escolhas.
- Pedido só vira "pago" após confirmação do gateway consultada pelo servidor (webhook com token + reconsulta). Eventos repetidos não confirmam duas vezes.
- Cupom é conferido de novo pelo banco ao criar o pedido (validade, mínimo, limite de usos) antes de gerar o Pix.
- Variação (hoje "numeração"; vira "série" na Fase 2) esgotada não entra no carrinho; estoque finito é reservado no pedido e baixado na confirmação.
- Brindes e descontos do carrinho (migração 020) são recalculados pelo banco no carrinho e de novo ao criar o pedido: brinde só com estoque, reservado junto do pedido e liberado se o Pix vencer; se a condição deixa de valer, o benefício sai. Só o maior desconto de campanha vale; cupom soma sobre o valor já com desconto.
- Categorias e coleções sem produto publicado não aparecem no menu nem na home.
- O rastreio mostra apenas o que foi registrado (histórico do pedido, envio cadastrado no painel, eventos marcados como da transportadora). Nunca gera movimentações ou prazos.
- CPF é usado só para emitir a cobrança e não é gravado. Segredos ficam apenas nas variáveis de ambiente.

## Rodar e testar localmente
Com Node.js 22 ou superior:

```sh
npm ci
npm test
```

Os testes aplicam as migrações reais num Postgres em memória (PGlite) e simulam os gateways; nenhum dado sai da máquina. `tests/ambiente.mjs` define frete e remetente de exemplo só para os testes. Para subir a loja localmente, copie `.env.example` para `.env`, preencha com um banco **de desenvolvimento** e rode `npm start`.

## Identidade visual
A identidade do Kit Pronto (cores, tipografia, logo) entra na Fase 3. Até lá, `server/assets/store.css` e os logos em
`server/assets/` ainda são os herdados. Sem fontes ou scripts de terceiros (a CSP bloqueia); medição (GA4, Meta,
TikTok) só carrega com consentimento e se os IDs estiverem configurados.

## Catálogo: importação revisada
A revisão de catálogo entra como JSON (um item por versão visual do produto, com `slug`, `categoria`, `modelo`, `cor`, `revisado: true`, `faixaPreco`). Valide sem gravar com `node scripts/catalogo-rascunhos.mjs arquivo.json`; depois da revisão, `--importar-rascunhos` com `CATALOG_OPERATOR_DATABASE_URL` no ambiente privado. O script cria apenas rascunhos, não sobrescreve cadastros existentes.

## Prévia local antiga
`previa/` guarda a prévia de design com carrinho simulado (porta 3017). Ela não cobra nem envia dados e não é a loja publicada.

Não coloque dados pessoais, chaves Pix, credenciais de gateway ou dados de clientes reais nos testes ou no repositório.
