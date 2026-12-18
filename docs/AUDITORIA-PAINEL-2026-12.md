# Auditoria do painel admin e plano de evolução — SportsChuteiras

Data: 17/12/2026 · Base: `main` em `3c8e49f` · Nenhum código foi alterado nesta etapa.

## Situação da Fase 1 (17/12/2026)

| Item | Situação |
|---|---|
| S3 selo "Compra verificada" | Feito: só com pedido pago que tem o produto (gatilho no banco). Migração 046 |
| S4 upload | Feito: extensão conferida no Storage por pasta; bucket com 50 MB e lista de tipos. Migração 045 |
| S5 limite de tentativas | Feito: contagem no banco para login, leads, finalização, cartão, Pix, rastreio, avaliações e webhooks. Migração 047 |
| S6 sessão do painel | Feito: renovação automática, fim após 60 min parado, "Sair de todos os aparelhos" |
| S8 webhook Mercado Pago | Já exige assinatura quando `MERCADOPAGO_WEBHOOK_SECRET` existe; confira a variável na Vercel. Webhooks entram no limite do S5 |
| S9 LGPD | Feito: lista mascarada, exportar dados (gerente para cima), anonimizar (só superadmin). Migração 048 |
| S1 Vercel Pro | Depende de você |
| S2, S7, S10 | Fase 2 |

Cada migração tem a reversão em `db/reverter/`. Ordem para rodar no SQL Editor do Supabase: 045 → 046 → 047 → 048.

## 1. O que existe hoje

| Camada | Como é |
|---|---|
| Loja | Node 22 + Express 5 (ESM, HTML no servidor), função serverless na Vercel (`api/index.mjs`) |
| Painel | `admin-web/`: site estático (2º projeto Vercel), JavaScript puro, 40 telas, chama o Supabase (RPCs `sc_*`) e o servidor da loja (`/api/painel/*`) |
| Banco | Supabase Postgres, esquema `sports`, 44 migrações aplicadas à mão no SQL Editor, RLS em 29 tabelas, `admin_audit` |
| Login | Supabase Auth (e-mail + senha); perfis em `sports.admins`: superadmin, store_admin, gerente, financeiro, marketing, atendimento |
| Integrações | Mercado Pago (Pix e cartão), VizzionPay/OmegaPay/Paradise, Stripe (reserva), RastroCode, Meta CAPI, TikTok Ads (relatório), WhatsApp Cloud, Web Push |
| Testes | `node:test` + PGlite: 262 testes da loja e do banco, todos passando. Não há lint nem typecheck |

Já existe parte do que foi pedido: modo escuro, PWA com aviso de venda no celular, edição em massa, importação e exportação CSV, cupons, auditoria, perfis, funil próprio, captura de UTM no pedido, Meta CAPI, relatório do TikTok por campanha, avaliações com fotos e importação do WhatsApp.

## 2. Relatório de segurança

| # | Achado | Gravidade | Correção proposta |
|---|---|---|---|
| S1 | **Site hospedado no plano Hobby da Vercel**: a loja já caiu uma vez com `402 DEPLOYMENT_DISABLED`, e o Hobby não permite uso comercial | **Crítica** (disponibilidade) | Migrar para o Vercel Pro com alerta de gastos (ação do dono) |
| S2 | Painel **sem 2FA** e sem bloqueio por conta após várias senhas erradas (só o limite por IP do Supabase) | Alta | Fase 2: TOTP (MFA nativo do Supabase), com as RPCs do painel exigindo sessão com 2FA (`aal2`) |
| S3 | Selo **"Compra verificada" marcado à mão** na avaliação: é possível exibir o selo sem um pedido real (risco ao consumidor, art. 37 do CDC) | Alta (jurídico e confiança) | Selo automático, só quando a avaliação está ligada a um pedido pago e entregue; a marcação manual sai |
| S4 | Upload de imagens: **tipo e tamanho só são validados no navegador**; a regra do Storage confere apenas pasta e perfil | Média | Migração no bucket com `allowed_mime_types` (JPG, PNG, WebP) e `file_size_limit` de 5 MB |
| S5 | Limites de tentativas (`express-rate-limit`) ficam **na memória de cada instância** serverless, fracos na Vercel | Média | Limite guardado no banco para login, leads, checkout e webhooks, ou Vercel Firewall |
| S6 | Sessão do painel: token no `sessionStorage`, **sem renovação** (expira em cerca de 1 h e pede login de novo) e sem "sair de todos os dispositivos" | Média | Renovação de token com rotação, botão para encerrar todas as sessões e tempo de inatividade |
| S7 | Sem **recuperação de senha** no painel | Média | Fase 2: e-mail de recuperação do Supabase (link de uso único que expira); exige SMTP próprio e SPF/DMARC |
| S8 | `MERCADOPAGO_WEBHOOK_SECRET` é opcional: sem ele, avisos sem assinatura são aceitos. O pagamento é sempre relido na API do Mercado Pago, então não dá para forjar uma venda | Baixa | Tornar obrigatório em produção e mostrar alerta em Integrações |
| S9 | LGPD: dados de clientes restritos a perfis e auditados, mas **não há exportação nem exclusão/anonimização** de um cliente, e telefone e e-mail aparecem inteiros nas listas | Média (LGPD, art. 18) | Botões "Exportar dados" e "Anonimizar" com auditoria; mascarar dados nas listas para perfis sem necessidade |
| S10 | Alterações de preço e estoque são auditadas, mas **sem o valor antigo e o novo** em todas as ações | Baixa | Fase 2: auditoria com antes/depois |

Itens verificados e corretos:
- `npm audit`: 0 vulnerabilidades.
- Nenhum segredo real no histórico do Git; `.env` nunca foi versionado.
- CSP sem `unsafe-inline` na loja e no painel, HSTS, `frame-ancestors 'none'` e `nosniff`.
- Webhooks com token ou assinatura HMAC e reconsulta ao gateway antes de confirmar.
- Preços e totais recalculados no servidor e CPF criptografado.
- Tabelas sem acesso direto pelo navegador: só RPCs que conferem o perfil no banco.
- Rotas `/api/painel/*` conferem o token e o perfil no servidor.
- Login do `/admin` da loja com cookie `__Host-` `httpOnly` + `secure` + `SameSite=Strict` e limite de tentativas.

Sobre itens do pedido que não se aplicam do jeito escrito:
- **bcrypt/argon2**: as senhas ficam no Supabase Auth, que já usa bcrypt; o projeto não guarda senha.
- **Cookies e CSRF no painel**: o painel usa token Bearer e não cookie, então não há CSRF; os formulários da loja já exigem a mesma origem.
- **zod**: o projeto valida cada API à mão, sem dependências. Manter esse padrão segue a regra de não instalar dependências desnecessárias; troco para zod só se você preferir.

## 3. Plano por fases

Estimativa em dias de trabalho meu, com testes. Cada fase sai em branches e PRs pequenos.

### Fase 1 — Segurança · 2 a 3 dias · risco baixo
- S3 selo automático, S4 limites do bucket, S5 limite de tentativas no banco, S6 sessão (renovação e "sair de todos"), S8 webhook obrigatório, S9 exportar/anonimizar e mascaramento.
- Migrações novas, cada uma com script de reversão (`*_down.sql`). Aviso você antes de qualquer uma.
- Configuração do projeto: `npm test` passa a rodar só `tests/` (hoje inclui `previa/`, que tem falhas antigas) e um passo de checagem de sintaxe (`node --check`) no lugar de lint, sem dependências.

### Fase 2 — Login e controle de acesso · 3 a 4 dias · risco médio
- Nova tela de login para o celular, 2FA com TOTP (obrigatório para Dono e Gerente), recuperação de senha, bloqueio temporário após várias senhas erradas e aviso de login novo pelo push que já existe.
- Perfis: mapear para Dono (superadmin), Gerente, Financeiro, Marketing e Atendimento e revisar tela por tela o que cada um vê, em tabela para você aprovar.
- Auditoria com antes/depois (preço, estoque, cancelamento, exclusão) e filtro por pessoa.
- **Risco:** ativar o 2FA de forma obrigatória pode trancar alguém fora. Por isso, uma semana opcional antes de virar regra.

### Fase 3 — Campanhas estilo UTMfy · 7 a 10 dias · risco alto (depende do TikTok)
- **3.1** Conexão por OAuth com o TikTok (vários anunciantes), tokens criptografados com renovação automática e sincronização de campanha, conjunto e anúncio (gasto, impressões, cliques, CPC, CPM, CTR, conversões), agendada e por botão. Interface pronta para Meta, Google e Kwai.
- **3.2** Captura de `ttclid`, `fbclid` e `gclid` além das UTMs (hoje o `ttclid` só é guardado no pop-up de leads); atribuição por último clique com janela configurável; vendas aprovadas, pendentes, recusadas e reembolsadas separadas; TikTok Events API no servidor (ViewContent, AddToCart, InitiateCheckout, Purchase) com deduplicação pelo pixel, no mesmo molde da Meta CAPI que já existe.
- **3.3** Tabela campanha › conjunto › anúncio com ROAS, CPA, lucro e margem; custos cadastráveis (produto, frete, taxa do gateway, impostos, fixos); gastos manuais; alertas de ROAS, CPA e gasto sem venda por push.
- **Riscos:** o TikTok exige um app aprovado no TikTok for Business para OAuth e Events API (quem cria é você). O lucro real depende do custo de cada produto estar cadastrado.

### Fase 4 — Dashboard e relatórios · 3 a 4 dias · risco baixo
- Faturamento, lucro, gasto em anúncios, ROAS geral, período "Ontem", vendas por hora, tamanhos mais vendidos, origem do tráfego e funil (o funil próprio já coleta os dados).
- Relatórios de estoque com ruptura por numeração, clientes, cupons e carrinhos abandonados (exige guardar o contato na finalização antes do pagamento, com consentimento).
- Exportação CSV de todos os relatórios (o Excel abre CSV; um `.xlsx` de verdade exigiria uma dependência nova).
- Totais agregados no banco, para não travar com muito pedido. A tela Relatórios passa a somar o Pix avulso.

### Fase 5 — Avaliações reais · 4 a 5 dias · risco médio
- Já existe: cadastro manual com até 4 fotos, importação do WhatsApp e moderação.
- Falta: lote por CSV, vínculo a vários produtos, origem (WhatsApp, Instagram, marketplace, e-mail), destaque e ordenação, selo automático (S3) e pedido de avaliação após a entrega com cupom opcional (WhatsApp Cloud já integrado).
- IA pela API da Anthropic para corrigir ortografia sem mudar o sentido, ler print de conversa (OCR), sugerir resposta da loja e resumir pontos fortes e reclamações. **A IA nunca escreve avaliação**: o texto final sempre vem do cliente e a correção mostra o antes e o depois.
- **Depende de:** chave da API da Anthropic na Vercel.

### Fase 6 — Celular e desktop · 2 a 3 dias · risco baixo
- Tabelas viram cards no celular, área de toque de 44 px e teste em 360, 768, 1024 e 1440 px. PWA e push já existem; só revisão.
- Loja: medir Core Web Vitals em produção e corrigir o que aparecer.

### Fase 7 — Melhorias gerais (você define a ordem)
Pedidos em Kanban com ações em massa; busca global Ctrl+K; ranking de criativos (depende da Fase 3); cupom por influenciador ou criativo com relatório; recuperação de carrinho abandonado; aviso automático de envio ao cliente (sem o widget da RastroCode, que inventa movimentações); monitoramento de erros (Sentry é um serviço externo, então pergunto antes); backups (o Supabase Pro faz diários com restauração; confira o seu plano).
Já existem e ficam fora: modo escuro, edição em massa e CSV de produtos.

## 4. Melhorias que encontrei e não estavam no pedido
1. **Plano Pro da Vercel** (S1): é a prioridade número um, porque sem ele a loja pode cair de novo.
2. **Selo de compra verificada automático** (S3).
3. **Migrações sem controle**: são aplicadas à mão, sem registro do que já rodou em produção (existe só `db/verificar_migracoes.sql`). Proposta: uma tabela de versão e uma tela em Configurações → Banco de dados mostrando o que falta rodar.
4. **`npm test` inclui a pasta antiga `previa/`**, que tem 8 falhas conhecidas e gera ruído.
5. **Pasta `Sports-Chuteiras/` duplicada e dois `.zip` de 45 MB** na raiz do projeto, fora do Git. Sugiro arquivar fora do projeto, depois que você confirmar.
6. **Relatórios sem o Pix avulso** (o Dashboard já soma).
7. **Pendências antigas** em `docs/PENDENCIAS.md`: revogar a chave da Paradise exposta em conversa, criar SPF/DMARC e preencher CNPJ e razão social nas políticas.

## 5. Preciso de você para começar
1. Aprovar o plano e a ordem das fases (sugestão: 1 → 2 → 3 → 4 → 5 → 6 → 7).
2. Plano da Vercel (Pro) e do Supabase (com ou sem backups diários).
3. Para a Fase 3: criar o app no TikTok for Business (eu passo o passo a passo).
4. Para a Fase 5: chave da API da Anthropic.
5. Para a Fase 2: provedor de e-mail (SMTP) para recuperação de senha e avisos.

## Situação da Fase 2 (17/12/2026, branch `fase2-acesso`)

- **2FA (TOTP)** pelo Supabase Auth: cadastro com QR code, código no login, desligar na tela Segurança. O Dono escolhe quais perfis
  são obrigados a usar (migração 049). O bloqueio vale no banco (`db_pre_request`), nas rotas `/api/painel/*` e no `/admin` da loja.
- **Esqueci minha senha**: link de uso único com validade (Supabase), resposta igual exista ou não a conta, senha nova de 10+
  caracteres, pede o código do 2FA quando a conta tem 2FA e encerra todas as sessões ao trocar.
- **Aviso de aparelho novo**: cada entrada fica registrada (navegador, sistema, IP parcial); aparelho novo gera notificação no celular
  do dono da conta e dos superadministradores.
- **Auditoria com antes → depois** de preço, estoque, produto, status de pedido e cupom, com filtros por pessoa, ação e período.
- **Login redesenhado** (mobile primeiro): mostrar senha, etapas de código, cadastro do app e senha nova.
- **Bloqueio por conta após tentativas**: o login vai direto do navegador ao Supabase Auth; um contador no nosso servidor seria
  contornável. O Supabase já limita tentativas por IP; o 2FA cobre o risco de senha vazada. Bloqueio por conta de verdade exige
  Auth Hook (plano pago do Supabase): fica como decisão sua.
- **Perfis (RBAC)**: matriz em `docs/PERFIS-E-PERMISSOES.md`, aguardando sua aprovação (nada foi mudado de permissão).

## Situação da Fase 3 (17/12/2026, branch `fase3-tiktok`)

- **Tráfego pago** (Marketing): campanha › conjunto › anúncio com gasto, cliques, CTR, CPC, CPM, vendas, receita, ROAS, CPA,
  lucro e margem; vendas aprovadas, pendentes, recusadas e reembolsadas; período e origem; vendas sem anúncio identificado.
- **Lucro real**: custo por produto, taxa do Pix e do cartão (pela forma de pagamento de cada pedido), imposto, custo de envio,
  custos fixos rateados e janela de atribuição de 1 a 30 dias (migração 050).
- **TikTok por anúncio** e **várias contas** na mesma sincronização; **gastos manuais** para Meta, Google, Kwai e influenciador.
- **Atribuição**: o pedido guarda o ID do anúncio (`utm_id=__CID__`), `ttclid`, `fbclid`, `gclid` e a hora do clique.
- **Events API do TikTok** no servidor (ViewContent, AddToCart, InitiateCheckout, CompletePayment), só com consentimento,
  deduplicada com o pixel pelo `event_id`, junto com a API de Conversões da Meta.
- **Alertas no celular**: gasto sem venda, ROAS abaixo do mínimo e CPA acima do máximo, uma vez por campanha, tipo e dia.
- **Fica para depois (depende de você)**: OAuth do TikTok e APIs de Meta/Google/Kwai exigem app aprovado em cada plataforma.
  Os formatos da Events API e dos atributos do relatório por anúncio seguem a documentação do TikTok; valide com Test Events e
  com o primeiro "Atualizar TikTok" (a mensagem da sincronização mostra se o relatório por anúncio falhou).

## Situação da Fase 4 (17/12/2026, branch `fase4-operacao`)

- **Dashboard**: período "Ontem" e linha de resultado com lucro estimado, investimento em anúncios, ROAS geral e custos da venda.
- **Relatórios** em abas, tudo somado no banco (migração 051, `sc_relatorios`) e com CSV em cada tabela:
  - Vendas: resultado (faturamento com Pix avulso → lucro), vendas por hora, tamanhos mais vendidos, origem do tráfego,
    formas de pagamento e funil (visitantes → produto → carrinho → checkout → pagos);
  - Estoque: ruptura por numeração com o que vendeu em 30 dias e esgotadas por tamanho;
  - Clientes: novos e recorrentes, quem mais comprou;
  - Cupons: usos, desconto concedido e receita por cupom (base para cupom por influenciador);
  - Não pagos: pedidos criados e não pagos, com botão de WhatsApp e taxa de recuperação.
- **Vendas → Pedidos não pagos**: a mesma lista para o atendimento, que não vê os relatórios financeiros.
- **Perfis**: relatórios para superadmin, administrador, gerente e financeiro; dados pessoais (clientes e não pagos) só para
  superadmin, administrador, gerente e atendimento, como na tela Clientes.
- **Fica para depois**: carrinho abandonado antes do pedido (precisa de consentimento na finalização) e `.xlsx` de verdade
  (exigiria dependência nova; o Excel abre o CSV).

## Situação da Fase 5 (17/12/2026, branch `fase5-avaliacoes`)

Feito:
- Migração 052 (reversível): canal de origem, destaque e posição, resposta pública da loja, texto original guardado na correção de ortografia, avaliação em vários produtos (sem selo nos extras), configuração e fila de pedidos de avaliação.
- Link único `/avaliar/<token>` nasce quando o pedido vira "entregue" (vale 90 dias). O cliente avalia cada produto; entra pendente e com selo de compra verificada. Cupom opcional depois de avaliar, com qualquer nota, e aviso público "recebeu cupom". Sem pop-up de primeira compra nessa página.
- Envio do link pelo WhatsApp (modelo aprovado, 2 variáveis) por agendamento diário `/api/cron/pedidos-avaliacao` (10h), desligado por padrão. Tela Avaliações → Pedidos de avaliação com copiar link e WhatsApp manual.
- Painel: importação CSV (até 300, tudo ou nada, autorização obrigatória), Destacar, Resposta e mais (canal, resposta, produtos extras).
- IA (SDK oficial da Anthropic, `claude-opus-5-5`, fallback do servidor ligado): corrige só ortografia com antes/depois (descarta se mudar muitas palavras), transcreve prints sem corrigir, sugere resposta da loja, resume pontos fortes e reclamações. Nunca escreve avaliação; nada é salvo sem a pessoa confirmar.
- `maxDuration` da função na Vercel: 15 → 30 s (respostas da IA).

Testado: `npm run check`, `npm test` (302 + novos), navegador local (lista com destaque/canal/resposta, Pedidos de avaliação, envio pelo link no celular).

Pendente: rodar a 052; `ANTHROPIC_API_KEY` (opcional); modelo da Meta para o envio automático. Filtro por canal na lista ainda não existe (o canal aparece em cada cartão).

## Situação da Fase 6 (17/12/2026, branch `fase6-pedidos`)

- **Filas em Pedidos** (migração 053): Divergência · Pix em aberto · Pix expirado · Pago, a preparar · Aceito, falta postar · Falha de envio, com contagem; cada pedido cai em uma só fila (últimos 60 dias).
- **Consultar pagamento**: cada consulta ao gateway (manual ou automática) fica em `sports.payment_checks`; o pedido mostra cobranças, última resposta do gateway, quando e por quem. Continua sem gerar cobrança nova.
- **Aceito ≠ Postado**: o aceite da RastroCode grava código e `aceito_em` e deixa o pedido em preparação; "Marcar como postado" (ou "Registrar envio") passa a Enviado e libera o código para o cliente. Sem a 053, vale o comportamento antigo.
- **Vendas → Pagamentos → Transações**: Pix e cartão do checkout e Pix avulsos no mesmo período, com bruto, taxa e líquido **estimados** pelas taxas cadastradas, pedido ligado e destaque de pago no gateway com pedido pendente. Aba Cobranças mantém a lista antiga.
- **Pendente**: taxa real, saldo e valores a liberar do Mercado Pago dependem dos relatórios do gateway (Liberações / Dinheiro em conta) e da permissão do token — fase própria, sem inventar endpoint.
- Testes: `tests/filas-pedidos.test.mjs` (2). Total 304/304.

## Situação da Fase 7 (17/12/2026, branch `fase7-painel`)

- **Dashboard**: no topo, "O que precisa de atenção hoje" (divergências, falhas de envio, pedidos a preparar, pacotes aceitos sem postagem, avaliações, numerações esgotadas, chamados, Pix em aberto/expirados, leads). Só aparece o que tem algo a fazer; cada linha abre a lista certa. Sem a 053, usa as pendências antigas. Gráficos e indicadores ficam abaixo.
- **Menu**: "Dia a dia" fixo no topo (Pedidos, Produtos, Importar produtos). "Ferramentas antigas" recolhida no fim: Histórico dos pedidos, Produtos e SKUs, Importar e exportar CSV, Imagens do catálogo, Texto do banner (legado), Entregas, Campanhas e anúncios, Importar do WhatsApp. Continuam na busca e abrem sozinhas quando a tela atual é uma delas.
- **Celular**: pedido vira cartão com número, valor, cliente, situação e ação principal (Ver pagamento, Preparar, Enviar, Acompanhar), sem rolagem lateral.
- **Cores**: azul da marca só no botão principal; ícones, abas, menu ativo e badges informativos neutros; verde, amarelo e vermelho só em estados, sempre com texto.
- **PWA**: botão "Instalar app" quando o navegador oferece, atalhos (Pedidos, Produtos, Importar) no ícone do app e aviso de "Sem conexão" no lugar da página de erro. Nada é guardado em cache.
- Testes: `tests/painel-fase7.test.mjs` (3). Total 307/307. Sem migração nesta fase.


## Situação da Fase 8 (17/12/2026, branch `fase8-importacao`)

- **Possível duplicado** (migração 054): ao abrir os ZIPs, cada pasta é comparada com o catálogo pelo nome (com ou sem a marca na frente) e pela cor. Mesmo nome e mesma cor (ou mesmo endereço) sai **desmarcado** como "Possível duplicado"; mesmo nome e outra cor segue marcado como "mais uma cor" do modelo.
- **Comparar lado a lado**: fotos da pasta x fotos do cadastrado, nome, marca, categoria, cor, preço e numerações, com as diferenças destacadas. Opções: adicionar as fotos ao produto cadastrado (entram depois das atuais, capa não muda, limite de 16), criar como produto novo ou não importar.
- **Estoque "não conferido"**: produto importado nasce com `estoque_conferido = false` (tamanhos padrão do tipo e estoque ilimitado). Rascunhos já importados também ficam assim. "Numerações e preços" mostra o aviso e o botão "Conferi: tamanhos e estoque estão certos" (registrado na auditoria).
- **Avisos antes de publicar** (aba Publicação e Editar em lote): sem capa, categoria que não combina com o nome (ex.: "Bola…" em Campo), solado do nome ou do "Tipo de trava" diferente da categoria (ex.: IC em Campo) e estoque não conferido. Só avisa; "Publicar mesmo assim" continua possível.
- Sem a 054, a importação e a publicação funcionam como antes.
- Testes: `tests/importacao-conferencia.test.mjs` (4, inclui a reversão). Total 311/311.

## Situação da Fase 9 (18/12/2026, branch `fase9-relatorios`)

- **Relatórios → Vendas**: card "De onde veio o dinheiro" com Vendas da loja, Pix avulsos e Total recebido lado a lado (valor, quantidade, % do total) e o que entra em cada número. O total é o mesmo "Faturamento" do resultado.
- **Campanhas**: colunas Investimento e Custo por pedido pago, e o indicador no topo (migração 055). Investimento = gasto do TikTok sincronizado (campanha ligada pelo ID ou com o mesmo nome do identificador) + gasto manual de Tráfego pago com o mesmo identificador. Gasto sem venda aparece como "sem venda".
- **Vitrine — o que muda**: a barra de publicação (Página inicial e Banners) lista parte por parte o que vai mudar na loja (banners novos/removidos/alterados, seções que aparecem ou somem, textos, destaques, /oferta…); o confirmar repete a lista. Rascunho igual ao publicado não aparece como pendente.
- **/oferta separada da home**: "Publicar só a /oferta" (sc_home → publicar_parte, migração 055) leva só os textos da pré-página; banners e página inicial continuam no rascunho. Sem a 055, o botão avisa para rodar a migração.
- Correção de teste: o relatório de não pagos (051) falhava entre 0h e 2h por causa do fuso; o teste agora considera desde ontem.
- Testes: `tests/vitrine-campanhas.test.mjs` (4, inclui a reversão). Total 315/315.

## Situação da Fase 10 (18/12/2026, branch `fase10-mercadopago`)

- **Vendas → Pagamentos → Saldo Mercado Pago** (nova aba, perfis dono, administrador e gerente):
  - **Saldo e liberações** (relatório oficial de Liberações, `/v1/account/release_report`): saldo no início, liberado, saídas, tarifas e saldo no fim do período, com cada movimento. Quando o arquivo traz a linha "total", o painel confere a conta e avisa se não bater.
  - **Extrato da conta** (relatório Dinheiro em conta, `/v1/account/settlement_report`): bruto, tarifas e líquido, resumo por tipo (venda, estorno, saque…) e data de liberação de cada movimento.
  - Cada movimento é ligado ao pedido (#número) ou ao Pix avulso da loja pela referência enviada na cobrança; o que não é da loja aparece como "Fora da loja".
  - Fluxo: "Ativar relatório no Mercado Pago" (só na primeira vez, cria a configuração com as colunas usadas) → "Gerar relatório" (até 60 dias) → o Mercado Pago gera em segundo plano → "Abrir".
- O Mercado Pago **não documenta endpoint de saldo direto**: o saldo vem do relatório de Liberações. Endpoints e colunas seguem a documentação oficial (links no topo de `server/mercadopago-relatorios.mjs`).
- Somente leitura: nada move dinheiro. O token fica só no servidor (`MERCADOPAGO_ACCESS_TOKEN`, já existente). Sem migração de banco.
- Local: sem token no `.env`, a aba usa um exemplo montado com os pagamentos do banco local, marcado "Exemplo local: não é a sua conta" (`scripts/mp-relatorios-exemplo.mjs`, nunca carregado em produção).
- **Não testado contra a conta real**: falta confirmar na produção se o token tem permissão de relatórios e o separador real do CSV (o leitor aceita vírgula e ponto e vírgula).
- Testes: `tests/mercadopago-relatorios.test.mjs` (4). Total 319/319.

## Situação da Fase 11 (18/12/2026, branch `fase11-migracoes`)

- **Configurações → Banco de dados** agora começa por "Migrações do banco" (só dono da conta):
  - quantas rodaram (da 013 em diante), quantas faltam e qual é a próxima;
  - "Rode nesta ordem" com "Copiar SQL" e "Ver" para cada uma que falta (abre o arquivo inteiro para colar no SQL Editor do Supabase);
  - aviso quando alguma rodou pulando uma anterior (fora de ordem);
  - tabela com todas, o que cada uma libera e "Ver reversão" quando existe arquivo em `db/reverter/`;
  - "Conferir de novo" depois de rodar.
- Sem migração nova e sem tabela de versão: o servidor confere cada migração pelo que ela cria (função, tabela, coluna), então reconhece também as que você já rodou no passado. O painel nunca roda SQL.
- Fonte única: `server/migracoes.mjs`. `db/verificar_migracoes.sql` foi regenerado com as mesmas checagens e ganhou as 037 a 042, que faltavam.
- A 030 só ajusta dados e não deixa rastro no esquema: aparece como rodada quando alguma posterior já rodou.
- `vercel.json` passa a levar `db/migrations` e `db/reverter` junto com a função, para o "Copiar SQL" funcionar na produção. Se o arquivo não vier, o painel avisa para abrir no repositório (a conferência continua funcionando).
- Testes: `tests/migracoes-controle.test.mjs` aplica as migrações uma a uma e confere que cada checagem só fica verdadeira depois do próprio arquivo. Total 322/322.

## Situação da Fase 12 (18/12/2026, branch `fase12-cupom-cliente`)

- **Cupom com limite por cliente** (migração 056): campo "Usos por cliente" ao criar o cupom (ex.: 1 para primeira compra), além do limite total.
  - O mesmo cliente é reconhecido pelo e-mail (sem o "+apelido"; no Gmail, sem pontos), pelo celular (com ou sem 55) ou pelo CPF. Basta um coincidir.
  - O CPF nunca é gravado aberto: o servidor manda só um HMAC dele com a chave `CPF_ENCRYPTION_KEY` (que não está no banco). Sem a chave, valem e-mail e celular.
  - A loja avisa "Você já usou este cupom" ao aplicar o cupom (antes de criar pedido) e o banco confere de novo ao criar o pedido, travando o cupom para pedidos simultâneos.
  - Como no limite total, pedido cancelado ou Pix expirado devolve o uso.
- **Cupons → Quem usou**: pedidos com o cupom, cliente (e-mail mascarado para Marketing), desconto, situação e o selo "Repetiu" para quem usou mais de uma vez — inclusive nos usos antigos, que ganharam as chaves pelo e-mail e celular do pedido. O limite por cliente pode ser mudado ali.
- Sem a 056: a tela esconde o campo e avisa para rodar a migração (o banco antigo ignoraria o limite); a loja continua como antes.
- Testes: `tests/cupom-por-cliente.test.mjs` (3, inclui reversão) e um teste de compra em `tests/loja-checkout.test.mjs`. Total 326/326.

## Situação da Fase 13 (18/12/2026, branch `fase13-recuperacao`)

- **Carrinho abandonado antes do pedido** (migração 057): na finalização aparece a opção, desmarcada por padrão, "Se eu não terminar agora, pode me lembrar deste carrinho pelo WhatsApp ou e-mail".
  - Marcada e com celular válido, a loja guarda nome, e-mail, celular, itens e subtotal (itens e preços vêm do carrinho no servidor). Desmarcar apaga na hora. Registros somem sozinhos depois de 30 dias.
  - O banco guarda só o hash do cookie do navegador (o cookie autoriza ver pedidos e nunca é gravado). O navegador não tem acesso à tabela.
  - Pedido criado nesse navegador fica ligado ao contato.
- **Vendas → Pedidos não pagos → Saíram antes do pedido** (superadmin, store_admin, gerente, atendimento): quem está parado há mais de 20 minutos, com situação "em aberto", "criou pedido" ou "comprou" (pagou este ou outro pedido com o mesmo e-mail ou celular).
  - "Chamar" abre o WhatsApp com mensagem pronta e o link `/carrinho/recuperar/<id>`, que refaz o carrinho no celular do cliente; um cupom opcional vai junto no link. Abrir o WhatsApp já marca "chamado por" quem chamou, para duas pessoas não chamarem o mesmo cliente.
  - "Apagar" remove o contato (cliente pediu para não ser chamado). Chamar e apagar ficam na auditoria.
- Envio automático pelo WhatsApp não foi ligado: exige modelo (template) aprovado pela Meta para esse uso. A integração existente (confirmação de pagamento) pode ser reaproveitada quando houver o modelo.
- Testes: `tests/carrinho-abandonado.test.mjs` (3, inclui reversão) e um teste de compra em `tests/loja-checkout.test.mjs`.
