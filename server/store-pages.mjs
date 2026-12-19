/**
 * Páginas institucionais, FAQ, contato e rastreamento.
 * Os textos são operacionais: usam apenas fatos confirmados da operação
 * (estoque próprio, fornecedores nacionais, frete grátis em até 10 dias ou expresso em até 3 dias) e
 * campos de configuração reais. Dados empresariais ausentes não são inventados.
 */
import { site, whatsappLink, rastrocode, pendingConfiguration } from './store-config.mjs';
import { esc } from './store-markup.mjs';

import { trackingForm } from './rastreio-publico.mjs';
const link = (href, text) => `<a href="${esc(href)}">${esc(text)}</a>`;
/** " Segunda a sexta…" quando SUPPORT_HOURS existe; vazio caso contrário. */
const hoursSuffix = () => (site.support.hours ? ' ' + esc(site.support.hours) + '.' : '');
const whatsappLine = () => {
  const number = whatsappLink();
  return number
    ? `<p>Atendimento pelo WhatsApp: ${link(number, 'iniciar conversa')}.${hoursSuffix()}</p>`
    : `<p>O canal de WhatsApp está em configuração.${hoursSuffix()}</p>`;
};
const emailLine = () => site.company.email
  ? `<p>E-mail: ${link('mailto:' + site.company.email, site.company.email)}.</p>`
  : '<p>O e-mail oficial de atendimento será publicado assim que configurado.</p>';

const companyBlock = () => {
  const rows = [
    ['Nome empresarial', site.company.legalName],
    ['CNPJ', site.company.cnpj],
    ['Endereço', site.company.address],
    ['E-mail', site.company.email],
    ['Encarregado de dados (DPO)', site.company.dpo],
  ].filter(([, value]) => value);
  if (!rows.length) return `<div class="notice"><strong>Dados empresariais em preenchimento.</strong> As informações de identificação da loja serão publicadas assim que confirmadas. ${site.company.email ? '' : 'Enquanto isso, use os canais de atendimento desta página.'}</div>`;
  return `<dl class="page-data">${rows.map(([label, value]) => `<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl>`;
};

const draftNote = '<p class="page-note">Versão 1 deste documento. Revisão jurídica pendente e dados empresariais sujeitos a confirmação. Não substitui orientação de advogado.</p>';

const sections = (items) => items.map(([heading, html]) => `<section class="page-section"><h2>${esc(heading)}</h2>${html}</section>`).join('');

const pages = {
  sobre: {
    title: `Sobre a ${site.name}`,
    description: 'Loja especializada em chuteiras de campo, society, futsal e trava mista.',
    body: () => sections([
      ['Uma loja feita para quem joga', `<p>A ${site.name} nasceu de uma ideia simples: quem joga futebol merece escolher a chuteira certa sem adivinhação. Reunimos modelos de campo, society, futsal e trava mista com informação clara sobre piso, numeração e disponibilidade.</p><p>${esc(site.slogan)}</p>`],
      ['Como trabalhamos', '<p>Trabalhamos com estoque próprio e fornecedores nacionais. Cada modelo publicado passa por conferência de versão, cor e faixa de preço antes de entrar no catálogo — e só aparece na loja quando está publicado e ativo.</p>'],
      ['O que você encontra aqui', '<p>Catálogo com fotos reais dos modelos, numeração do 32 ao 46, indicação de piso e disponibilidade por tamanho. Tamanho esgotado aparece desativado, sem promessa de reposição que não existe.</p>'],
      ['Entrega', `<p>O prazo informado atualmente é de ${esc(site.deliveryEstimate)}, contado após a confirmação do pagamento e a separação do pedido. Veja detalhes em ${link('/entrega', 'Entrega e envio')}.`],
    ]),
  },
  faq: {
    title: 'Perguntas frequentes',
    description: 'Dúvidas sobre numeração, piso, prazo, pagamento, trocas e atendimento.',
    body: () => `<div class="faq">${[
      ['Como escolher minha numeração?', 'Meça o pé com a meia que você usa para jogar: apoie o calcanhar na parede, marque a ponta do dedo mais comprido e meça a distância. Repita no outro pé e use a maior medida. O ajuste varia por modelo — não existe conversão genérica que garanta o tamanho. As numerações disponíveis aparecem na página de cada produto, e tamanho sem estoque fica desativado.'],
      ['Qual a diferença entre chuteira de campo e society?', 'Chuteira de campo tem travas para gramado natural. Society é indicada para grama sintética, com solado e travas próprios para o piso artificial. Usar o modelo errado muda a aderência e aumenta o risco de lesão.'],
      ['Qual chuteira é indicada para futsal?', 'Modelos de futsal têm solado liso, sem travas, pensado para quadra. Na página de cada produto você encontra o tipo de piso indicado.'],
      ['Qual é o prazo de entrega?', `O prazo informado hoje é de ${site.deliveryEstimate}, contado após a confirmação do pagamento e a expedição. O prazo pode variar conforme a região e as condições da transportadora.`],
      ['Como faço para rastrear meu pedido?', `Use a página ${link('/rastrear-pedido', 'Acompanhe seu pedido')}. Quando a transportadora disponibilizar as atualizações, elas aparecem lá. O código de rastreio também é informado no atendimento.`],
      ['Como posso pagar?', 'As formas de pagamento são exibidas na finalização da compra, conforme a integração ativa. Nenhuma cobrança é feita fora do ambiente da loja.'],
      ['Como solicitar uma troca?', `Fale com o atendimento informando o número do pedido, o produto e o tamanho desejado. As condições estão em ${link('/trocas-e-devolucoes', 'Trocas e devoluções')}, sempre preservando os direitos previstos no Código de Defesa do Consumidor.`],
      ['Como solicitar uma devolução?', `O prazo de arrependimento para compras online é de 7 dias corridos a partir do recebimento, conforme o art. 49 do CDC. Veja o passo a passo em ${link('/trocas-e-devolucoes', 'Trocas e devoluções')} e em ${link('/reembolso', 'Reembolso')}.`],
      [`Como entrar em contato com a ${site.name}?`, `${site.whatsapp ? 'Atendimento pelo WhatsApp: ' + link(whatsappLink(), 'iniciar conversa') + '. ' : 'O canal de WhatsApp está em configuração. '}${site.company.email ? 'E-mail: ' + link('mailto:' + site.company.email, site.company.email) + '. ' : ''}${site.support.hours ? 'Horário: ' + esc(site.support.hours) + '.' : ''}`],
    ].map(([q, a], i) => `<details class="faq-item"${i === 0 ? ' open' : ''}><summary>${esc(q)}</summary><div class="faq-answer"><p>${a}</p></div></details>`).join('')}</div>`,
  },
  entrega: {
    title: 'Entrega e envio',
    description: `Prazo estimado de ${site.deliveryEstimate}, processamento, expedição e rastreamento.`,
    body: () => sections([
      ['Prazo estimado', `<p>O prazo informado atualmente é de <strong>${esc(site.deliveryEstimate)}</strong>, contados a partir da confirmação do pagamento. O prazo é uma estimativa: ele depende da região de entrega, do estoque do modelo escolhido e das condições da transportadora.</p>`],
      ['Processamento e expedição', '<p>Depois da confirmação do pagamento, o pedido entra em separação. A expedição acontece após a conferência do modelo, da cor e da numeração. Você recebe a atualização do status pelos canais de atendimento configurados.</p>'],
      ['Estoque e fornecedores', '<p>A loja opera com estoque próprio e fornecedores nacionais. Quando um modelo não está no estoque local, o prazo pode variar — nesse caso, o atendimento informa a condição real antes de qualquer cobrança adicional.</p>'],
      ['Rastreamento', `<p>Assim que a transportadora disponibilizar as movimentações, o acompanhamento fica disponível em ${link('/rastrear-pedido', 'Acompanhe seu pedido')}. Não inventamos datas: mostramos apenas o que a transportadora informa.</p>`],
      ['Atrasos e problemas', `<p>Se o prazo passar do estimado, fale com o atendimento com o número do pedido em mãos.${site.whatsapp ? ' ' + link(whatsappLink('Olá! Preciso de ajuda com o prazo de entrega do meu pedido.'), 'Falar no WhatsApp') + '.' : ''}</p>`],
      ['Endereço e dados', '<p>Confira o endereço e o CEP antes de finalizar a compra. Alterações depois da expedição dependem da transportadora e podem gerar nova cobrança, informada previamente.</p>'],
    ]),
  },
  'trocas-e-devolucoes': {
    title: 'Trocas e devoluções',
    description: 'Direito de arrependimento, troca de numeração, defeitos e prazos legais.',
    legal: true,
    body: () => sections([
      ['Direito de arrependimento', '<p>Nas compras feitas pela internet, você pode desistir da compra em até <strong>7 dias corridos</strong> a partir do recebimento do produto, conforme o art. 49 do Código de Defesa do Consumidor. A devolução é aceita mesmo que o produto já tenha sido experimentado, desde que sem uso em campo e com os itens que o acompanham.</p>'],
      ['Troca de numeração', '<p>A troca por outra numeração depende da disponibilidade do tamanho desejado. Informe o número do pedido, o modelo, a numeração recebida e a numeração pretendida. Confirmamos a disponibilidade antes de qualquer envio.</p>'],
      ['Produto com defeito', '<p>Em caso de defeito, envie fotos do produto, o número do pedido e a descrição do problema. Produtos duráveis têm prazo legal de reclamação por vício aparente de <strong>90 dias</strong> a partir do recebimento, conforme o art. 26 do CDC, sem prejuízo de outros direitos previstos em lei.</p>'],
      ['Como solicitar', `<ol class="steps-inline"><li>Fale com o atendimento ${site.whatsapp ? 'pelo WhatsApp ou ' : ''}pelo e-mail informado nesta página.</li><li>Informe o número do pedido e o motivo.</li><li>Enviamos as instruções de envio e o endereço de devolução.</li><li>Após o recebimento e a conferência, seguimos com a troca ou o reembolso.</li></ol>${whatsappLine()}`],
      ['O que enviar', '<p>Para agilizar: número do pedido, nome do titular, modelo, numeração, fotos do produto (inclusive da embalagem no caso de defeito) e a solicitação desejada (troca, devolução ou reembolso).</p>'],
      ['Custos de envio', '<p>Nas devoluções por arrependimento e nos casos de defeito, a loja informa previamente quem arca com o frete de retorno. Nenhuma cobrança é feita sem aviso ao cliente.</p>'],
      ['Acompanhamento', '<p>Solicitações em andamento são acompanhadas pelo atendimento. Guarde o protocolo informado no primeiro contato.</p>'],
    ]),
  },
  reembolso: {
    title: 'Política de reembolso',
    description: 'Como funciona o reembolso em devoluções, desistências e pedidos não entregues.',
    legal: true,
    body: () => sections([
      ['Quando há reembolso', '<p>O reembolso é devido em desistência dentro do prazo de arrependimento, devolução por defeito quando não houver reparo ou troca possível, pedido cancelado antes da expedição e pedido não entregue por falha da loja ou da transportadora.</p>'],
      ['Forma do estorno', '<p>O estorno é feito pelo mesmo meio de pagamento utilizado na compra. O prazo para o valor aparecer depende da operadora do cartão ou do prazo de devolução do meio de pagamento escolhido — informamos o comprovante da operação assim que ele é gerado.</p>'],
      ['Prazos e etapas', '<ol class="steps-inline"><li>Solicitação registrada no atendimento.</li><li>Orientação de envio do produto, quando houver.</li><li>Recebimento e conferência.</li><li>Estorno solicitado e comprovante enviado.</li></ol>'],
      ['Frete', '<p>Em desistência por arrependimento e em casos de defeito, o frete é tratado conforme a legislação aplicável e informado antes do envio de retorno. Em cancelamentos antes da expedição, não há cobrança.</p>'],
      ['Situações não previstas', `<p>Casos fora das hipóteses acima são avaliados pelo atendimento com base no Código de Defesa do Consumidor.${site.whatsapp ? ' ' + link(whatsappLink(), 'Falar no WhatsApp') + '.' : ''}</p>`],
    ]),
  },
  privacidade: {
    title: 'Política de Privacidade',
    description: `Como a ${site.name} trata dados pessoais, em conformidade com a LGPD.`,
    legal: true,
    body: () => sections([
      ['Quem é o controlador', `<p>O controlador dos dados pessoais é a loja identificada abaixo.${site.company.email ? '' : ' Os dados de identificação empresarial e do encarregado de dados estão em preenchimento e serão publicados nesta página.'}</p>${companyBlock()}`],
      ['Quais dados coletamos', '<p>Dados de identificação e contato informados no pedido (nome, e-mail, telefone, CPF quando necessário à emissão fiscal), endereço de entrega, itens do pedido, dados de pagamento processados pelo provedor de pagamento e informações técnicas de navegação (endereço IP, tipo de dispositivo e páginas visitadas).</p>'],
      ['Para que usamos', '<p>Para processar e entregar o pedido, emitir documento fiscal quando aplicável, prestar atendimento, prevenir fraudes, cumprir obrigações legais e melhorar a experiência da loja. Não vendemos dados pessoais.</p>'],
      ['Base legal', '<p>Tratamos dados para execução de contrato e procedimentos preliminares (art. 7º, V da LGPD), cumprimento de obrigação legal (art. 7º, II), exercício regular de direitos (art. 7º, VI) e, quando aplicável, com o seu consentimento (art. 7º, I), que pode ser revogado a qualquer momento.</p>'],
      ['Com quem compartilhamos', '<p>Com provedores de pagamento, transportadoras e serviços de entrega, fornecedores de infraestrutura e hospedagem, prestadores de atendimento e ferramentas de medição — sempre no limite necessário para a finalidade. A Rastrocode é utilizada para a logística e o rastreamento das entregas.</p>'],
      ['Pagamentos', '<p>Os dados de pagamento são tratados pelo provedor de pagamento contratado. A loja não armazena número completo de cartão.</p>'],
      ['Rastreamento e cookies', `<p>Cookies essenciais mantêm o carrinho e a sessão. Cookies de medição e publicidade só são carregados com o seu consentimento, gerenciável em ${link('/cookies', 'Política de Cookies')}. Você pode alterar a escolha a qualquer momento pelo link "Preferências de cookies" no rodapé.</p><p>Para entender o uso da loja (por exemplo, quantas visitas chegam ao carrinho), contamos as ações de navegação de forma anônima e sem cookies: guardamos apenas um código diário calculado a partir do seu acesso, que deixa de poder ser associado a você no dia seguinte, e os registros são apagados em até 400 dias.</p>`],
      ['Análise e publicidade', '<p>Quando ferramentas de análise e publicidade estiverem ativas, registramos eventos como visualização de produto, adição ao carrinho e início de checkout. O evento de compra só é registrado após a confirmação real do pagamento. Os identificadores configurados são informados nesta política quando ativos.</p><p>Se você aceitar a medição e a publicidade, esses eventos também podem ser enviados pelo nosso servidor à Meta (API de Conversões), junto com identificadores técnicos do navegador (cookies da Meta, endereço IP e tipo de navegador) e, na compra paga, e-mail, telefone, nome, cidade, estado e CEP transformados em código irreversível (hash SHA-256) antes do envio. Sem o seu consentimento, nada disso é enviado.</p>'],
      ['Seus direitos', `<p>Você pode solicitar confirmação de tratamento, acesso, correção, anonimização, bloqueio ou eliminação de dados, portabilidade, informação sobre compartilhamento e revogação de consentimento. Para exercer, ${site.company.dpo ? 'escreva para ' + esc(site.company.dpo) : 'use o canal de atendimento informado no rodapé'}. Responderemos nos prazos legais.</p>`],
      ['Segurança', '<p>Adotamos medidas técnicas e administrativas para proteger os dados: acesso restrito ao servidor, credenciais em variáveis de ambiente, transmissão por HTTPS e registro de acessos administrativos. Nenhum sistema é totalmente imune; em caso de incidente relevante, comunicaremos os titulares e a ANPD conforme a lei.</p>'],
      ['Retenção', '<p>Dados de pedidos são mantidos pelo prazo necessário ao cumprimento de obrigações fiscais, contábeis e de defesa em processos, e depois eliminados ou anonimizados. Dados de marketing são mantidos até a revogação do consentimento.</p>'],
      ['Contato', `${emailLine()}${whatsappLine()}`],
    ]),
  },
  cookies: {
    title: 'Política de Cookies',
    description: 'Quais cookies a loja usa, para quê e como gerenciar o consentimento.',
    legal: true,
    body: () => sections([
      ['O que são cookies', '<p>Pequenos arquivos gravados no seu navegador que permitem manter o carrinho, lembrar preferências e medir o uso do site.</p>'],
      ['Essenciais', '<p>Necessários para o funcionamento da loja: sessão do carrinho, segurança das páginas e preferência de consentimento. Não dependem de autorização porque são indispensáveis ao serviço solicitado.</p>'],
      ['Não essenciais', '<p>Medição de audiência e publicidade. Só são carregados depois do seu consentimento e podem ser recusados sem prejuízo da compra.</p>'],
      ['Como gerenciar', `<p>Use o botão de preferências no rodapé ou o aviso exibido no primeiro acesso para aceitar, recusar ou configurar por categoria. Você também pode apagar cookies no navegador — nesse caso o carrinho pode ser esvaziado.</p><p><a class="button button--quiet" href="#" data-cookie-preferences>Preferências de cookies</a></p>`],
      ['Alterações', '<p>Se novas ferramentas forem instaladas, esta página e o aviso de consentimento serão atualizados antes da ativação.</p>'],
    ]),
  },
  termos: {
    title: 'Termos de Uso',
    description: `Condições de uso do site e das compras na ${site.name}.`,
    legal: true,
    body: () => sections([
      ['Aceitação', '<p>Ao navegar e comprar neste site, você concorda com estes termos e com a Política de Privacidade. Se não concordar, não utilize a loja.</p>'],
      ['Produtos e informações', '<p>As fotos são dos modelos reais cadastrados. Pequenas diferenças de cor podem ocorrer por calibração de tela e iluminação. Preço, numeração e disponibilidade exibidos são os publicados no momento da consulta.</p>'],
      ['Pedidos e preços', '<p>O pedido é confirmado após a validação do pagamento. Valores, frete e disponibilidade são verificados no servidor antes da confirmação. Em caso de erro evidente de preço ou indisponibilidade, o pedido é cancelado e o valor devolvido, com comunicação ao cliente.</p>'],
      ['Pagamento', '<p>O processamento é feito por provedor de pagamento contratado. A loja não solicita dados de cartão por WhatsApp, e-mail ou telefone.</p>'],
      ['Uso permitido', '<p>É proibido usar o site para fraude, extração automatizada de dados, tentativa de acesso a áreas restritas ou violação de direitos de terceiros.</p>'],
      ['Propriedade intelectual', '<p>Marca, textos, layout e materiais da loja não podem ser reproduzidos sem autorização. Marcas de terceiros citadas pertencem aos seus titulares e identificam os produtos comercializados.</p>'],
      ['Responsabilidade', '<p>A loja responde pelos seus produtos e serviços nos termos do Código de Defesa do Consumidor. Indisponibilidades técnicas são tratadas caso a caso.</p>'],
      ['Foro e legislação', '<p>Aplica-se a legislação brasileira. Fica preservado o direito do consumidor de buscar o foro do seu domicílio.</p>'],
    ]),
  },
  contato: {
    title: 'Contato e atendimento',
    description: `Canais oficiais de atendimento da ${site.name}.`,
    body: () => `${whatsappLine()}${emailLine()}${site.support.hours ? `<p>Horário de atendimento: ${esc(site.support.hours)}.</p>` : ''}<p>Tenha em mãos o número do pedido para agilizar. Nunca solicitamos senha, código de cartão ou pagamento por links enviados fora do domínio da loja.</p>${companyBlock()}`,
  },
  'rastrear-pedido': {
    title: 'Acompanhe seu pedido',
    heading: 'ACOMPANHE SEU PEDIDO',
    description: 'Consulte as atualizações da entrega do seu pedido.',
    body: () => `<p class="page-lede">Informe o número do pedido e o e-mail usado na compra para ver a situação e a entrega.</p>
      <div class="tracking-shell">${trackingForm()}</div>
      <p class="page-note">Mostramos apenas etapas registradas pela loja e informações da transportadora. O prazo estimado de entrega é de ${esc(site.deliveryEstimate)} após a confirmação do pagamento.</p>${whatsappLine()}`,
  },
};

export const storePageSlugs = Object.keys(pages);
export const storePageMeta = (slug) => pages[slug] ?? null;

/**
 * Registra as páginas em um router Express já criado pela vitrine, usando o
 * mesmo `send` da vitrine para herdar cabeçalhos e CSP.
 */
export function registerStorePages(router, { send, layout }) {
  for (const [slug, page] of Object.entries(pages)) {
    router.get('/' + slug, (_, res) => {
      const body = page.body();
      return send(res, layout({
        title: page.title,
        description: page.description,
        body: `<article class="wrap block page"><nav class="crumb" aria-label="Você está em"><a href="/">Início</a><span>/</span><span>${esc(page.title)}</span></nav><h1 class="page-title">${esc(page.heading ?? page.title)}</h1>${body}${page.legal ? draftNote : ''}</article>`,
      }));
    });
  }
}

export const pending = pendingConfiguration;
