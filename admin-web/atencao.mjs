// "O que precisa de atenção hoje" (Dashboard): só o que tem algo a fazer, do mais urgente ao acompanhamento.
// Função pura (testada em tests/painel-fase7.test.mjs). Cor só para o estado, sempre com o texto do estado ao lado.

/** Estado → [texto, tom do badge]. */
export const ESTADOS_ATENCAO = { urgente: ['Urgente', 'danger'], hoje: ['Fazer hoje', 'warning'], acompanhar: ['Acompanhar', 'neutral'] };

/**
 * filas: contagens da migração 053 (ou null); pend: sc_pendencias (ou null); cont: contagens v2 (ou null); leads: resumo (ou null);
 * pode(view): o perfil abre a tela. Devolve [{ chave, n, texto, ajuda, estado, ir }] sem os itens zerados.
 */
export function itensAtencao({ filas = null, pend = null, cont = null, leads = null, pode = () => true } = {}) {
  const n = (v) => Math.max(0, Number(v) || 0);
  const pl = (q, um, varios) => `${q} ${q === 1 ? um : varios}`;
  const itens = [];
  const add = (chave, q, estado, ir, texto, ajuda, permitido = true) => { if (q > 0 && permitido) itens.push({ chave, n: q, estado, ir, texto, ajuda }); };
  const pedidos = pode('pedidos');
  if (filas) {
    add('divergencia', n(filas.divergencia), 'urgente', 'pedidos?fila=divergencia', pl(n(filas.divergencia), 'pagamento com divergência', 'pagamentos com divergência'), 'O gateway informou algo diferente do pedido. Confira antes de confirmar.', pedidos);
    add('falha_envio', n(filas.falha_envio), 'urgente', 'pedidos?fila=falha_envio', pl(n(filas.falha_envio), 'envio com falha', 'envios com falha'), 'A RastroCode recusou ou não respondeu com certeza.', pedidos);
    add('a_preparar', n(filas.a_preparar), 'hoje', 'pedidos?fila=a_preparar', pl(n(filas.a_preparar), 'pedido pago para preparar', 'pedidos pagos para preparar'), 'Separar, embalar e enviar.', pedidos);
    add('aceito', n(filas.aceito), 'hoje', 'pedidos?fila=aceito', pl(n(filas.aceito), 'pacote aceito sem postagem', 'pacotes aceitos sem postagem'), 'Levar à transportadora e marcar como postado.', pedidos);
  } else if (pend) {
    add('revisar', n(pend.pagamentos_revisar), 'urgente', 'financeiro', pl(n(pend.pagamentos_revisar), 'pagamento para conferir', 'pagamentos para conferir'), 'Marcados pelo checkout nos últimos 30 dias.', pode('financeiro'));
    add('a_preparar', n(pend.a_preparar), 'hoje', 'pedidos?estado=confirmed', pl(n(pend.a_preparar), 'pedido pago para preparar', 'pedidos pagos para preparar'), 'Separar, embalar e enviar.', pedidos);
  }
  if (cont?.avaliacoes_pendentes != null) add('avaliacoes', n(cont.avaliacoes_pendentes), 'hoje', 'avaliacoes', pl(n(cont.avaliacoes_pendentes), 'avaliação para moderar', 'avaliações para moderar'), 'Aprovar ou recusar antes de aparecer na loja.', pode('avaliacoes'));
  if (pend) {
    add('esgotados', n(pend.skus_esgotados), 'hoje', 'relatorios', pl(n(pend.skus_esgotados), 'numeração esgotada', 'numerações esgotadas'), 'Repor ou esconder antes de perder venda.', pode('relatorios'));
    add('chamados', n(pend.chamados_abertos), 'hoje', 'chamados', pl(n(pend.chamados_abertos), 'chamado em aberto', 'chamados em aberto'), 'Clientes aguardando resposta.', pode('chamados'));
  }
  if (filas) {
    add('pix_aberto', n(filas.pix_aberto), 'acompanhar', 'pedidos?fila=pix_aberto', pl(n(filas.pix_aberto), 'Pix em aberto', 'Pix em aberto'), 'Cobranças válidas, ainda sem pagamento.', pedidos);
    add('pix_expirado', n(filas.pix_expirado), 'acompanhar', 'pedidos?fila=pix_expirado', pl(n(filas.pix_expirado), 'Pix expirado', 'Pix expirados'), 'Bom momento para chamar o cliente.', pedidos);
  } else if (pend) {
    add('pix_aberto', n(pend.aguardando_pix), 'acompanhar', 'pedidos?estado=awaiting_payment', pl(n(pend.aguardando_pix), 'Pix em aberto', 'Pix em aberto'), 'Cobranças válidas, ainda sem pagamento.', pedidos);
  }
  if (leads) add('leads', n(leads.novos), 'acompanhar', 'leads', pl(n(leads.novos), 'lead aguardando contato', 'leads aguardando contato'), 'Contatos do site ainda não atendidos.', pode('leads'));
  return itens;
}
