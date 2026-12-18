// Mapa do menu: cada tela, seu grupo, ícone e quem pode ver (o banco confere de novo em cada ação).
import { dashboard, relatorios } from './dashboard.js';
import { pedidos } from './pedidos.js';
import { pagamentos } from './pedidos-filas.js';
import { produtos, skus } from './produtos.js';
import { banners } from './banners.js';
import { clientesGaleria } from './clientes-galeria.js';
import { clientes } from './clientes.js';
import { homepage } from './homepage.js';
import { ofertaPagina } from './oferta-pagina.js';
import { avaliacoes } from './avaliacoes.js';
import { pedidosAvaliacao } from './avaliacoes-extra.js';
import { cupons } from './cupons.js';
import { promocoes } from './promocoes.js';
import { colecoes } from './colecoes.js';
import { brindes } from './brindes.js';
import { listaGestao, usuarios, saude, vitrineTexto } from './gestao.js';
import { integracoes, campanhasUtm } from './marketing.js';
import { importacao } from './importacao.js';
import { importarPastas, podeImportarPastas } from './importar-pastas.js';
import { editarLote, podeEditarLote } from './editar-lote.js';
import { ferramentas } from './ferramentas.js';
import { funil } from './funil.js';
import { leads } from './leads.js';
import { leadsWhatsapp } from './leads-whatsapp.js';
import { whatsapp } from './whatsapp.js';
import { conversao } from './conversao.js';
import { atributos } from './atributos.js';
import { rastreio } from './rastreio.js';
import { pixAvulso } from './pix-avulso.js';
import { notificacoes } from './notificacoes.js';
import { seguranca, auditoria } from './seguranca.js';
import { trafego } from './trafego.js';
import { pedidosNaoPagos } from './relatorios-extra.js';

// 'Dia a dia' fica fixo no topo do menu; 'Ferramentas antigas' fica recolhido no fim (continua na busca).
export const GRUPO_LEGADO = 'Ferramentas antigas';
export const GRUPOS = ['Dia a dia', 'Visão geral', 'Vendas', 'Produtos e estoque', 'Aparência da loja', 'Marketing', 'Clientes', 'Avaliações', 'Configurações', GRUPO_LEGADO];
const vitrinistas = ['superadmin', 'store_admin', 'gerente', 'marketing'];
const tem = (v) => (c) => c.access.includes(v);
const perfil = (...r) => (c) => r.includes(c.role);

// Formato do esqueleto de carregamento de cada tela (padrão: tabela).
export const ESQUELETOS = {
  resumo: 'dashboard', relatorios: 'dashboard', trafego: 'dashboard', funil: 'dashboard', financeiro: 'dashboard',
  banners: 'cartoes', 'clientes-receberam': 'cartoes', avaliacoes: 'cartoes', colecoes: 'cartoes', arquivos: 'cartoes',
  notificacoes: 'formulario', seguranca: 'formulario', integracoes: 'formulario', conversao: 'formulario', vitrine: 'formulario', home: 'formulario',
  ferramentas: 'formulario', 'gerar-pix': 'formulario', 'importar-pastas': 'formulario', importacao: 'formulario', brindes: 'formulario', promocoes: 'formulario', saude: 'formulario',
};

export const VIEWS = [
  { id: 'resumo', titulo: 'Dashboard', grupo: 'Visão geral', icone: 'dashboard', termos: 'inicio indicadores vendas', pode: tem('resumo'), render: dashboard },
  { id: 'notificacoes', titulo: 'Notificações no celular', grupo: 'Visão geral', icone: 'bell', termos: 'push celular alerta aviso venda lead resumo app instalar pwa', pode: () => true, render: notificacoes },
  { id: 'relatorios', titulo: 'Relatórios', grupo: 'Visão geral', icone: 'chart', termos: 'mais vendidos categorias recebimentos csv lucro estoque ruptura numeracao tamanho clientes cupons influenciador hora origem funil exportar excel', pode: tem('resumo'), render: relatorios },

  { id: 'pedidos', titulo: 'Pedidos', grupo: 'Dia a dia', icone: 'bag', termos: 'envio rastreio preparar', pode: tem('pedidos'), render: pedidos },
  { id: 'nao-pagos', titulo: 'Pedidos não pagos', grupo: 'Vendas', icone: 'cart', termos: 'carrinho abandonado abandono recuperar pix vencido nao pago whatsapp checkout', pode: perfil('superadmin', 'store_admin', 'gerente', 'atendimento'), render: pedidosNaoPagos },
  { id: 'historico', titulo: 'Histórico dos pedidos', grupo: GRUPO_LEGADO, icone: 'history', pode: tem('historico'), render: listaGestao('historico') },
  { id: 'rastreio', titulo: 'Rastreio (RastroCode)', grupo: 'Vendas', icone: 'truck', termos: 'rastrocode rastreio enviar pedido codigo entrega logistica', pode: perfil('superadmin', 'store_admin', 'gerente'), render: rastreio },
  { id: 'gerar-pix', titulo: 'Gerar Pix', grupo: 'Vendas', icone: 'money', termos: 'pix qrcode qr code cobranca avulsa mercado pago link pagamento valor whatsapp', pode: perfil('superadmin', 'store_admin', 'gerente', 'atendimento'), render: pixAvulso },
  { id: 'financeiro', titulo: 'Pagamentos', grupo: 'Vendas', icone: 'card', termos: 'pix financeiro transacoes taxa liquido mercado pago cartao divergencia', pode: tem('financeiro'), render: pagamentos },
  { id: 'cupons', titulo: 'Cupons de desconto', grupo: 'Vendas', icone: 'ticket', termos: 'desconto codigo', pode: perfil(...vitrinistas), render: cupons },

  { id: 'produtos', titulo: 'Produtos', grupo: 'Dia a dia', icone: 'box', termos: 'cadastrar produto editar publicar', pode: tem('catalogo'), render: produtos },
  { id: 'catalogo', titulo: 'Produtos e SKUs', grupo: GRUPO_LEGADO, icone: 'tag', termos: 'variantes sku tamanho', pode: tem('catalogo'), render: skus },
  { id: 'estoque', titulo: 'Saldos de estoque', grupo: 'Produtos e estoque', icone: 'layers', pode: tem('estoque'), render: listaGestao('estoque') },
  { id: 'movimentos', titulo: 'Movimentações', grupo: 'Produtos e estoque', icone: 'swap', termos: 'estoque entrada saida', pode: tem('movimentos'), render: listaGestao('movimentos') },
  { id: 'atributos', titulo: 'Características por tipo', grupo: 'Produtos e estoque', icone: 'list', termos: 'atributos trava cano capacidade material tamanho bola bolsa garrafa', pode: perfil(...vitrinistas, 'estoque'), render: atributos },
  { id: 'editar-lote', titulo: 'Editar vários produtos', grupo: 'Produtos e estoque', icone: 'edit', termos: 'lote massa varios precos descricoes valores em massa', pode: podeEditarLote, render: editarLote },
  { id: 'importar-pastas', titulo: 'Importar produtos', grupo: 'Dia a dia', icone: 'upload', termos: 'zip fotos galerias lote varios produtos cadastro em massa', pode: podeImportarPastas, render: importarPastas },
  { id: 'importacao', titulo: 'Importar e exportar CSV', grupo: GRUPO_LEGADO, icone: 'upload', termos: 'planilha preco saldo', pode: tem('catalogo'), render: importacao },
  { id: 'arquivos', titulo: 'Imagens do catálogo', grupo: GRUPO_LEGADO, icone: 'image', termos: 'fotos', pode: tem('arquivos'), render: listaGestao('arquivos') },

  { id: 'banners', titulo: 'Banners', grupo: 'Aparência da loja', icone: 'banner', termos: 'carrossel hero campanha imagem promocional', pode: perfil(...vitrinistas), render: banners },
  { id: 'clientes-receberam', titulo: 'Clientes que receberam', grupo: 'Aparência da loja', icone: 'image', termos: 'galeria fotos videos clientes entrega prova social quem comprou recebeu depoimento', pode: perfil(...vitrinistas), render: clientesGaleria },
  { id: 'home', titulo: 'Página inicial', grupo: 'Aparência da loja', icone: 'home', termos: 'vitrines secoes destaques editor home', pode: perfil(...vitrinistas), render: homepage },
  { id: 'colecoes', titulo: 'Menu, categorias e coleções', grupo: 'Aparência da loja', icone: 'layers', termos: 'premium colecao menu categoria bolas bolsas garrafas acessorios visibilidade', pode: perfil(...vitrinistas, 'estoque'), render: colecoes },
  { id: 'vitrine', titulo: 'Texto do banner (legado)', grupo: GRUPO_LEGADO, icone: 'text', termos: 'vitrine titulo', pode: tem('vitrine'), render: vitrineTexto },

  { id: 'trafego', titulo: 'Tráfego pago (ROAS e lucro)', grupo: 'Marketing', icone: 'money', termos: 'tiktok ads anuncios roas cpa lucro margem utmfy campanha conjunto gasto custo trafego', pode: perfil(...vitrinistas), render: trafego },
  { id: 'funil', titulo: 'Funil e conversão', grupo: 'Marketing', icone: 'chart', termos: 'conversao carrinho abandono ticket medio receita visitante busca', pode: perfil(...vitrinistas), render: funil },
  { id: 'oferta', titulo: 'Pré-página da oferta', grupo: 'Marketing', icone: 'megaphone', termos: 'oferta pre pagina quiz anuncio landing page /oferta piso numeracao tiktok trafego', pode: perfil(...vitrinistas), render: ofertaPagina },
  { id: 'promocoes', titulo: 'Promoções', grupo: 'Marketing', icone: 'percent', termos: 'oferta desconto campanha preco', pode: perfil(...vitrinistas), render: promocoes },
  { id: 'brindes', titulo: 'Brindes e descontos', grupo: 'Marketing', icone: 'sparkle', termos: 'brinde garrafa bolsa compre ganhe desconto carrinho campanha premium', pode: perfil(...vitrinistas), render: brindes },
  { id: 'conversao', titulo: 'Contador e urgência', grupo: 'Marketing', icone: 'clock', termos: 'contador regressivo urgencia escassez ultimas unidades gatilho mensagem', pode: perfil(...vitrinistas), render: conversao },
  { id: 'campanhas', titulo: 'Campanhas e anúncios', grupo: GRUPO_LEGADO, icone: 'megaphone', termos: 'utm trafego meta ads facebook instagram tiktok ads anuncios link resultado roas investimento gasto cpc', pode: perfil(...vitrinistas), render: campanhasUtm },
  { id: 'leads', titulo: 'Leads', grupo: 'Marketing', icone: 'users', termos: 'leads contatos newsletter email whatsapp cadastro ofertas clube captacao', pode: perfil(...vitrinistas, 'atendimento'), render: leads },
  { id: 'leads-whatsapp', titulo: 'Leads WhatsApp', grupo: 'Marketing', icone: 'chat', termos: 'popup pop-up whatsapp cupom bemvindo15 desconto 15 leads contato', pode: perfil(...vitrinistas, 'atendimento'), render: leadsWhatsapp },
  { id: 'ferramentas', titulo: 'Ferramentas', grupo: 'Marketing', icone: 'tool', termos: 'link margem calculadora', pode: () => true, render: ferramentas },

  { id: 'clientes', titulo: 'Clientes', grupo: 'Clientes', icone: 'users', termos: 'clientes endereco telefone email whatsapp historico compras cep', pode: tem('clientes'), render: clientes },
  { id: 'entregas', titulo: 'Entregas', grupo: GRUPO_LEGADO, icone: 'truck', termos: 'rastreio transportadora', pode: tem('entregas'), render: listaGestao('entregas') },
  { id: 'chamados', titulo: 'Atendimento', grupo: 'Clientes', icone: 'chat', termos: 'chamados suporte pos-venda', pode: tem('chamados'), render: listaGestao('chamados') },

  { id: 'avaliacoes', titulo: 'Avaliações', grupo: 'Avaliações', icone: 'star', termos: 'moderacao aprovar depoimentos csv importar ia resposta destaque', pode: perfil(...vitrinistas, 'atendimento'), render: avaliacoes },
  { id: 'avaliacoes-pedidos', titulo: 'Pedidos de avaliação', grupo: 'Avaliações', icone: 'chat', termos: 'pedir avaliacao entregue link whatsapp cupom', pode: perfil('superadmin', 'store_admin', 'gerente', 'atendimento'), render: pedidosAvaliacao },
  { id: 'avaliacoes-whatsapp', titulo: 'Importar do WhatsApp', grupo: GRUPO_LEGADO, icone: 'chat', termos: 'importar avaliacoes whatsapp depoimentos texto clientes', pode: perfil(...vitrinistas, 'atendimento'), render: whatsapp },

  { id: 'usuarios', titulo: 'Usuários e acessos', grupo: 'Configurações', icone: 'shield', termos: 'permissoes perfis', pode: tem('usuarios'), render: usuarios },
  { id: 'integracoes', titulo: 'Integrações', grupo: 'Configurações', icone: 'plug', termos: 'pixel meta tiktok google analytics stripe pix frete rastreio whatsapp', pode: perfil(...vitrinistas), render: integracoes },
  { id: 'seguranca', titulo: 'Segurança da conta', grupo: 'Configurações', icone: 'shield', termos: '2fa autenticador codigo senha acessos aparelhos sair', pode: () => true, render: seguranca },
  { id: 'auditoria', titulo: 'Auditoria', grupo: 'Configurações', icone: 'list', termos: 'log registro historico quem alterou preco estoque', pode: perfil('superadmin'), render: auditoria },
  { id: 'saude', titulo: 'Banco de dados', grupo: 'Configurações', icone: 'db', pode: perfil('superadmin'), render: saude },
];
