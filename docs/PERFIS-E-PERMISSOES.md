# Perfis e permissões do painel (RBAC) — para aprovação

Fase 2 da evolução do painel. A missão pediu 4 perfis: **Dono, Gerente, Atendimento e Marketing**. O painel já tem 7 perfis no banco
(`sports.admin_role`), conferidos pelo banco em cada ação (não só escondidos na tela). A proposta é **manter os 7** e usar os nomes
da missão para os principais, sem migrar ninguém de perfil:

| Missão        | Perfil no banco | Nome no painel           |
|---------------|-----------------|--------------------------|
| Dono          | `superadmin`    | Superadministrador       |
| —             | `store_admin`   | Administrador da loja    |
| Gerente       | `gerente`       | Gerente                  |
| Atendimento   | `atendimento`   | Atendimento              |
| Marketing     | `marketing`     | Marketing                |
| —             | `estoque`       | Estoque                  |
| —             | `financeiro`    | Financeiro               |

## O que cada perfil faz hoje

✔ = vê e altera · 👁 = só vê · — = não acessa

| Área                                     | Dono | Adm. loja | Gerente | Atendimento | Marketing | Estoque | Financeiro |
|------------------------------------------|:----:|:---------:|:-------:|:-----------:|:---------:|:-------:|:----------:|
| Dashboard e relatórios                   | ✔ | ✔ | ✔ | — | — | — | ✔ |
| Pedidos, preparar e histórico            | ✔ | ✔ | ✔ | ✔ | — | — | — |
| Rastreio (RastroCode)                    | ✔ | ✔ | ✔ | — | — | — | — |
| Gerar Pix avulso                         | ✔ | ✔ | ✔ | ✔ | — | — | — |
| Pagamentos                               | ✔ | ✔ | — | — | — | — | ✔ |
| Sócios e repasses (ver e lançar)         | ✔ | ✔ | — | — | — | — | ✔ |
| Sócios: percentuais, fechar e reabrir mês | ✔ | ✔ | — | — | — | — | — |
| Produtos, SKUs, estoque e movimentos     | ✔ | ✔ | ✔ | — | — | ✔ | — |
| Vitrine, banners, home, coleções         | ✔ | ✔ | ✔ | — | ✔ | — | — |
| Cupons, promoções e brindes              | ✔ | ✔ | ✔ | — | ✔ | — | — |
| Campanhas, funil, leads, TikTok/UTM      | ✔ | ✔ | ✔ | — | ✔ | — | — |
| Recuperação por e-mail (conectar o Gmail: só Dono) | ✔ | ✔ | ✔ | — | ✔ | — | — |
| Clientes (dados mascarados)              | ✔ | ✔ | ✔ | ✔ | — | — | — |
| Exportar dados do cliente (LGPD)         | ✔ | ✔ | ✔ | — | — | — | — |
| Anonimizar cliente (LGPD)                | ✔ | — | — | — | — | — | — |
| CPF do cliente                           | conforme a regra do CPF (sem mudança nesta fase) |||||||
| Avaliações (moderar, importar)           | ✔ | ✔ | ✔ | ✔ | ✔ | — | — |
| Entregas e chamados                      | ✔ | ✔ | ✔ (entregas) | ✔ | — | — | — |
| Integrações                              | ✔ | ✔ | ✔ | — | ✔ | — | — |
| Usuários e acessos                       | ✔ | — | — | — | — | — | — |
| **Auditoria (novo, antes → depois)**     | ✔ | — | — | — | — | — | — |
| **Exigir 2FA por perfil (novo)**         | ✔ | — | — | — | — | — | — |
| **Segurança da própria conta (novo)**    | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ |
| Banco de dados (saúde)                   | ✔ | — | — | — | — | — | — |

## Pontos para você decidir

1. **Manter os 7 perfis?** (recomendado: sim; apagar perfis exigiria mudar quem já está cadastrado).
2. **Quem precisa de 2FA?** Recomendado: Dono, Administrador da loja, Gerente e Financeiro (quem mexe em preço, dinheiro e dados de clientes).
   Você mesmo liga em *Configurações → Segurança da conta*, depois de ativar o seu.
3. **Gerente vê Integrações?** Hoje sim (chaves ficam escondidas; ele vê se estão ligadas). Se preferir, passo a ser só Dono/Adm. loja.
4. **Atendimento gera Pix avulso?** Hoje sim (útil para fechar venda no WhatsApp). Confirme se mantém.
5. **Auditoria só para o Dono?** Hoje sim. Posso liberar para o Administrador da loja em modo leitura.

Nada desta tabela muda sem a sua resposta: a Fase 2 só acrescentou Segurança (todos), Auditoria nova e regra de 2FA (só Dono).
