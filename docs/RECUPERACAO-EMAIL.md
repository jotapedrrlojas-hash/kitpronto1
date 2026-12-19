# Recuperação por e-mail (Marketing → Leads)

Envio manual, um a um, pela conta **sportschuteirasofc@gmail.com**, só para quem autorizou receber ofertas por e-mail.

## Quem pode receber

| Situação | Recebe? |
|---|---|
| Enviou o formulário "Receba ofertas" da loja com o e-mail, depois da migração 059 | Sim |
| Veio do CSV do TikTok, de planilha ou de qualquer importação | Não |
| Deixou só o WhatsApp no pop-up de 15% (mesmo que o CSV complete o e-mail) | Não |
| Lead antigo, de antes da 059 | Não |
| Já comprou (mesmo e-mail ou celular, inclusive Pix avulso) ou está como "Virou cliente" | Não |
| Descadastrou (vale para sempre, mesmo que se cadastre de novo) | Não |
| Recebeu um e-mail daqui há menos de 30 dias | Não |

**Por que os leads antigos ficam de fora.** O banco guardava só `leads.consentimento_em` (uma data). A importação também
preenche esse campo, com a data da importação, e o pop-up o preenche com uma autorização que é só de WhatsApp. O texto
aceito nunca foi gravado. Logo, o campo não prova aceite de e-mail.

**Como o aceite passa a ser gravado.** Com a 059 no banco, cada envio do formulário da loja com e-mail grava em
`sports.email_aceites`: e-mail, data e hora, origem, página e o texto exato da caixa marcada. Para os contatos antigos, o
caminho é convidar a pessoa a se cadastrar de novo no formulário.

**Aceite registrado pela equipe.** Quando a pessoa aceitou por outro caminho, o dono, o administrador ou o gerente registra em
Recuperação por e-mail → filtro **Sem aceite registrado** → marcar os contatos → **Registrar aceite**, dizendo onde e como foi. Fica
gravado com origem `equipe` (separado do que a pessoa marcou no site) e na auditoria. É uma declaração da loja: guarde a prova.
Compra, descadastro e os 30 dias continuam valendo. Dá para desfazer em **Remover aceite**.

## Passo a passo

### 1. Banco
Rodar `db/migrations/059_recuperacao_email.sql` no SQL Editor do Supabase. Reversão: `db/reverter/059_recuperacao_email_down.sql`
(apaga aceites e descadastros: exporte antes).

### 2. Google Cloud (entrar com sportschuteirasofc@gmail.com)
1. Abrir <https://console.cloud.google.com> e criar um projeto (ex.: "SportsChuteiras E-mail").
2. Em **APIs e serviços → Biblioteca**, procurar **Gmail API** e clicar em **Ativar**.
3. Abrir <https://console.cloud.google.com/auth/overview/personal> e criar o app no modo **Pessoal (Personal)**. Nesse modo só
   a conta que criou o app consegue autorizar, não há verificação do Google e a autorização não vence em 7 dias. A escolha
   não pode ser trocada depois.
   - Se o modo Pessoal não aparecer: usar **Externo** e, em **Público-alvo (Audience)**, publicar o app ("Em produção"). Em
     "Teste" a autorização vence a cada 7 dias. Sem verificação, o Google mostra "app não verificado" na hora de autorizar.
4. Em **Acesso a dados (Data Access)**, adicionar só o escopo `https://www.googleapis.com/auth/gmail.send`.
5. Em **Clientes (Clients)**, criar um cliente do tipo **Aplicativo da Web**. Em **URIs de redirecionamento autorizados**, colar
   exatamente o endereço que aparece no painel: `https://www.sportschuteiras.com/api/gmail/callback`.
6. Copiar o **ID do cliente** e a **chave secreta** (ela só aparece inteira nessa hora). Não mandar por chat nem por e-mail.

### 3. Vercel (projeto que tem o domínio www.sportschuteiras.com, ambiente Production)

| Variável | Valor |
|---|---|
| `GMAIL_OAUTH_CLIENT_ID` | ID do cliente (termina em `.apps.googleusercontent.com`) |
| `GMAIL_OAUTH_CLIENT_SECRET` | Chave secreta do cliente |
| `EMAIL_RECUPERACAO_ENVIO` | **Deixar sem cadastrar.** Só cadastrar `ligado` quando for liberar o envio para clientes |

Depois, publicar a loja de novo (Redeploy).

### 4. Painel
1. Marketing → **Recuperação por e-mail** → **Conectar Gmail** (só o dono), entrar com sportschuteirasofc@gmail.com e autorizar.
2. **Enviar teste para mim** e conferir na caixa de entrada: remetente, botão do catálogo e link de descadastro.
   O escopo `gmail.send` não deixa a loja perguntar qual conta autorizou; o remetente do teste é a conferência.
3. Quando quiser liberar: `EMAIL_RECUPERACAO_ENVIO=ligado` e Redeploy.

## Limites e falhas
- Gmail gratuito: cerca de 500 e-mails por dia; passando disso, o Google bloqueia por 1 a 24 horas. A loja para em **100 a
  cada 24 horas**, contando os testes, porque a mesma conta é usada no atendimento.
- **Enviado**: o Gmail aceitou. Endereço que não existe gera um aviso na caixa do Gmail (a loja não lê a caixa).
- **Falhou**: não saiu; pode ser refeito.
- **Conferir no Gmail**: o Gmail não respondeu ou deu erro interno. Pode ter saído, então a loja não envia de novo.
- A autorização cai se a senha da conta mudar, se o acesso for removido ou se ficar 6 meses sem uso. O painel pede para conectar de novo.

## Segurança
- Segredos só na Vercel. O token do Gmail fica no banco cifrado (AES-256-GCM, chave derivada da chave secreta do cliente).
- Para cortar o acesso: botão **Desconectar** ou <https://myaccount.google.com/permissions>.
- Excluir um lead ou anonimizar um cliente apaga o aceite e o e-mail do histórico; o descadastro fica, para a pessoa não voltar a receber.

## Fontes
- OAuth: <https://developers.google.com/identity/protocols/oauth2/web-server>, <https://developers.google.com/identity/protocols/oauth2>
- Escopos e envio: <https://developers.google.com/workspace/gmail/api/auth/scopes>, <https://developers.google.com/workspace/gmail/api/guides/sending>
- Erros e limites: <https://developers.google.com/workspace/gmail/api/guides/handle-errors>, <https://support.google.com/mail/answer/22839>
- Descadastro de um clique: <https://support.google.com/mail/answer/81126>
- Modo Pessoal e publicação: <https://support.google.com/cloud/answer/15549945>
