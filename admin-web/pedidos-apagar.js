// Apagar pedidos de teste (migração 062). O banco decide o que pode ser apagado (sc_pedidos_apagar); esta tela só mostra o motivo.
// Antes de apagar, um pedido sem pagamento é consultado no gateway: se o Pix tiver sido pago, ele não é apagado.
import { esc, icon, brl, num, badgePedido, dataHora, painelLateral, carregando, campo, confirmar, empty, skeleton } from './ui.js';

export const PERFIS_APAGAR = ['superadmin', 'store_admin'];

export async function apagarPedidos(ctx, { numero = null, aoApagar }) {
  const rpc = (acao, dados = {}) => ctx.request('/rest/v1/rpc/sc_pedidos_apagar', { acao, dados });
  const d = painelLateral({ titulo: 'Apagar pedidos de teste', subtitulo: 'Últimos 200 pedidos. Pedido pago no gateway ou já enviado não pode ser apagado.', largura: 'lg' });
  d.corpo.innerHTML = skeleton('detalhe');
  let lista;
  try { lista = await rpc('listar'); } catch (e) {
    d.corpo.innerHTML = empty({ icone: 'alert', titulo: 'Não foi possível abrir', texto: `${esc(e.message)}<br>Se ainda não rodou, rode <span class="mono">062_apagar_pedidos.sql</span> no SQL Editor do Supabase.` });
    return;
  }
  const marcados = new Set(lista.filter((p) => !p.bloqueio && p.numero === String(numero)).map((p) => p.numero));
  if (numero) lista.sort((a, b) => (b.numero === String(numero)) - (a.numero === String(numero)));
  d.corpo.innerHTML = '<form class="form" data-apagar>' +
    campo('Buscar', '<input type="search" data-busca maxlength="60" placeholder="Número ou nome do cliente">') +
    `<div class="apagar-lista">${lista.map((p) => `<label class="apagar-item${p.bloqueio ? ' is-off' : ''}" data-texto="${esc(('#' + p.numero + ' ' + (p.cliente || '')).toLowerCase())}">` +
      `<input type="checkbox" value="${esc(p.numero)}"${p.bloqueio ? ' disabled' : ''}${marcados.has(p.numero) ? ' checked' : ''}>` +
      `<span class="grow"><b>#${esc(p.numero)} · ${esc(p.cliente || 'Sem nome')}</b><small>${esc(dataHora(p.criado))} · ${esc(brl(p.centavos))}</small>` +
      (p.bloqueio ? `<small>${icon('info', 13)} ${esc(p.bloqueio)}</small>` : p.pago_manual ? `<small class="text-warning">${icon('alert', 13)} Venda manual marcada como paga: sai do faturamento.</small>` : '') +
      `</span>${badgePedido(p.status)}</label>`).join('') || '<p class="muted">Nenhum pedido.</p>'}</div>` +
    campo('Motivo', '<input name="motivo" required minlength="3" maxlength="200" value="Pedido de teste">', 'Fica na Auditoria, com o seu usuário.') +
    `<div class="drawer-foot"><button type="button" class="btn btn--secondary" data-fechar>Cancelar</button><button class="btn btn--danger">${icon('trash', 16)} <span data-rotulo></span></button></div></form>`;
  const f = d.corpo.querySelector('form'), botao = f.querySelector('.btn--danger');
  const atualizar = () => { botao.disabled = !marcados.size; const r = f.querySelector('[data-rotulo]'); if (r) r.textContent = `Apagar ${num(marcados.size)} pedido(s)`; };
  atualizar();
  f.querySelector('[data-busca]').oninput = (e) => {
    const q = e.target.value.trim().toLowerCase();
    for (const el of f.querySelectorAll('.apagar-item')) el.hidden = !el.dataset.texto.includes(q);
  };
  f.querySelector('[data-busca]').onkeydown = (e) => { if (e.key === 'Enter') e.preventDefault(); };
  f.querySelector('.apagar-lista').onchange = (e) => { if (e.target.checked) marcados.add(e.target.value); else marcados.delete(e.target.value); atualizar(); };
  f.onsubmit = async (e) => {
    e.preventDefault();
    const escolhidos = lista.filter((p) => marcados.has(p.numero));
    if (!escolhidos.length) return;
    if (escolhidos.length > 50) return ctx.falha(Error('Escolha até 50 pedidos por vez.'));
    const total = escolhidos.reduce((s, p) => s + Number(p.centavos), 0);
    if (!(await confirmar({ titulo: `Apagar ${escolhidos.length} pedido(s)?`, perigo: true, ok: 'Apagar para sempre',
      texto: `${escolhidos.map((p) => '#' + p.numero).join(', ')} (${brl(total)}). Não dá para desfazer. Os dados do cliente, itens e cobranças desses pedidos somem; o estoque reservado ou baixado volta.` }))) return;
    await carregando(botao, async () => {
      try {
        const semResposta = [];
        for (const p of escolhidos.filter((x) => x.status === 'awaiting_payment')) {
          let r;
          try { r = await ctx.chamarLoja('/api/painel/pagamento', { acao: 'conferir', numero: p.numero }); } catch { semResposta.push(p.numero); continue; }
          if (['confirmado', 'revisao', 'estornado'].includes(r.situacao)) throw Error(`Pedido #${p.numero}: o gateway informa pagamento. Nada foi apagado.`);
          if (r.situacao === 'sem_gateway') semResposta.push(p.numero);
        }
        if (semResposta.length && !(await confirmar({ titulo: 'Não deu para consultar o gateway', perigo: true, ok: 'Apagar mesmo assim',
          texto: `Pedido(s) #${semResposta.join(', #')}. Só continue se tiver certeza de que são testes e que ninguém pagou.` }))) return;
        const r = await rpc('apagar', { numeros: escolhidos.map((p) => p.numero), motivo: f.motivo.value.trim() });
        d.fechar(); ctx.aviso(`${num(r.apagados)} pedido(s) apagado(s).`); aoApagar();
      } catch (err) { ctx.falha(err); }
    });
    if (f.isConnected) atualizar();
  };
}
