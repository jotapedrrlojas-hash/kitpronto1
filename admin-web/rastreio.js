// Rastreio (RastroCode): envia os pedidos pagos para a RastroCode, que gera o rastreio da entrega.
// A chave da RastroCode fica só no servidor da loja; esta tela chama /api/painel/rastrocode com a sessão do painel.
// Documento: usa o CPF já gravado (criptografado) no pedido; se não houver, é digitado aqui e não é salvo.
import { esc, icon, brl, badge, badgePedido, dataHora, cabecalho, tabelaViva, painelLateral, carregando, confirmar, empty } from './ui.js';

const API = '/api/painel/rastrocode';
const ENVIOS = {
  nao_enviado: ['Não enviado', 'neutral'], pending: ['Na fila', 'info'], sending: ['Enviando', 'info'], retry: ['Aguardando nova tentativa', 'warning'],
  accepted: ['Aceito pela RastroCode', 'success'], rejected: ['Recusado', 'danger'], needs_review: ['Conferir na RastroCode', 'warning'],
};
const codigoDaResposta = (r) => { const d = r?.data ?? r; const c = typeof d?.tracking_code === 'string' ? d.tracking_code.trim() : ''; return d?.awaiting_credit === true ? '' : c; };
const badgeEnvio = (s) => { const [t, tom] = ENVIOS[s] || [s, 'neutral']; return badge(t, tom); };
let filtro = { busca: '', envio: '' };

const json = (v) => (v == null ? '' : `<pre class="rc-json">${esc(JSON.stringify(v, null, 2))}</pre>`);
const docMask = (v) => {
  const d = v.replace(/\D/g, '').slice(0, 14);
  return d.length <= 11 ? d.replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d{1,2})$/, '$1-$2')
    : d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{1,2})$/, '$1.$2.$3/$4-$5');
};

export async function rastreio(box, ctx) {
  let estado;
  try { estado = await ctx.servidor(API + '/estado'); }
  catch (e) {
    if (!ctx.ativo()) return;
    box.innerHTML = cabecalho('Rastreio (RastroCode)') + empty({ icone: 'alert', titulo: 'Não foi possível falar com o servidor da loja', texto: esc(e.message) +
      (e.status ? '' : ' Confira se ADMIN_PANEL_ORIGIN está configurada no servidor da loja com o endereço deste painel.') });
    return;
  }
  let pedidos = [], erroLista = null;
  if (estado.migracao) {
    const q = new URLSearchParams({ busca: filtro.busca, envio: filtro.envio });
    try { pedidos = await ctx.servidor(API + '/pedidos?' + q); } catch (e) { erroLista = e; }
  }
  if (!ctx.ativo()) return;
  const pendentes = pedidos.filter((p) => ['nao_enviado', 'pending', 'retry'].includes(p.envio) && ['confirmed', 'preparing'].includes(p.status)).length;
  const revisar = pedidos.filter((p) => ['rejected', 'needs_review'].includes(p.envio)).length;
  ctx.contador('rastreio', pendentes + revisar, revisar > 0);

  box.innerHTML = cabecalho('Rastreio (RastroCode)', 'Envie os pedidos pagos para a RastroCode. Ela gera o rastreio e acompanha a entrega do cliente.',
    `<button type="button" class="btn btn--secondary btn--sm" data-saldo${estado.configurado ? '' : ' disabled'}>${icon('refresh', 16)} Testar conexão</button>`) +
    `<section class="card"><div class="card-body"><div class="rc-status">` +
      `<div>${icon('plug', 18)} <b>Conexão</b> ${estado.configurado ? badge('Chave configurada no servidor', 'success') : badge('Sem chave', 'danger')}</div>` +
      `<div>${icon('db', 18)} <b>Banco</b> ${estado.migracao ? badge('Fila de envios ativa', 'success') : badge('Migração 012 pendente', 'warning')}</div>` +
      (estado.endpoint ? `<div class="muted"><small class="mono">${esc(estado.endpoint)}</small></div>` : '') +
    `</div><div data-saldo-res></div>` +
    (!estado.configurado ? `<div class="notice notice--warning mt-1">${icon('alert', 18)}<div>Cadastre <span class="mono">RASTROCODE_API_KEY</span> nas variáveis de ambiente do servidor da loja (Vercel) e faça um novo deploy. A chave nunca é colocada no painel.</div></div>` : '') +
    (!estado.migracao ? `<div class="notice notice--warning mt-1">${icon('alert', 18)}<div>Rode <span class="mono">db/migrations/012_shipping_dispatch.sql</span> no SQL Editor do Supabase para liberar a fila de envios.</div></div>` : '') +
    '</div></section>' +
    (estado.migracao ? '<section class="card">' +
      `<form class="toolbar" data-filtro><label class="search">${icon('search', 18)}<input name="busca" type="search" maxlength="80" placeholder="Número do pedido, cliente ou código de rastreio" value="${esc(filtro.busca)}" aria-label="Buscar"></label>` +
      `<select class="select" name="envio" aria-label="Situação na RastroCode"><option value="">Todas as situações</option>${Object.entries(ENVIOS).map(([v, [t]]) => `<option value="${v}"${filtro.envio === v ? ' selected' : ''}>${t}</option>`).join('')}</select>` +
      `<button class="btn btn--primary">${icon('filter', 16)} Filtrar</button></form>` +
      (erroLista ? empty({ icone: 'alert', titulo: 'Não foi possível carregar os pedidos', texto: esc(erroLista.message) }) : '<div data-tabela></div>') +
      '</section>' : '') +
    `<p class="muted mt-2"><small>Só aparecem pedidos com pagamento confirmado (últimos 100). Quando a RastroCode aceita o pedido, o código de rastreio é gravado no pedido. Aceito ainda não é postado: depois de entregar o pacote à transportadora, marque “Postado” em Pedidos → fila “Aceito, falta postar”. Só então o pedido passa a Enviado e o cliente vê o código no rastreio da loja.</small></p>`;

  const saldo = box.querySelector('[data-saldo]');
  saldo.onclick = () => carregando(saldo, async () => {
    const alvo = box.querySelector('[data-saldo-res]');
    try {
      const r = (await ctx.servidor(API + '/estado?saldo=1')).saldo;
      alvo.innerHTML = r?.ok ? `<div class="notice notice--success mt-1">${icon('check', 18)}<div><b>Conectado à RastroCode.</b> Saldo da conta:${json(r.response)}</div></div>`
        : `<div class="notice notice--danger mt-1">${icon('alert', 18)}<div><b>A RastroCode recusou a conexão</b> (${esc(r?.code ?? 'erro')}).${r?.status === 401 || r?.status === 403 ? ' Confira se a chave é a atual.' : ''}</div></div>`;
    } catch (e) { ctx.falha(e); }
  });

  const tab = box.querySelector('[data-tabela]');
  if (tab) {
    tabelaViva(tab, [
      { chave: 'numero', titulo: 'Pedido', classe: 'cell-first', valor: (r) => Number(r.numero), html: (r) => `<b>#${esc(r.numero)}</b>` },
      { chave: 'cliente', titulo: 'Cliente', html: (r) => `${esc(r.cliente)}<br><small class="muted">${esc(r.cidade)}/${esc(r.uf)}</small>` },
      { chave: 'criado', titulo: 'Data', classe: 'nowrap', html: (r) => esc(dataHora(r.criado)) },
      { chave: 'centavos', titulo: 'Valor', classe: 'num', valor: (r) => Number(r.centavos), html: (r) => `<b>${esc(brl(r.centavos))}</b>` },
      { chave: 'status', titulo: 'Pedido', html: (r) => badgePedido(r.status) },
      { chave: 'envio', titulo: 'RastroCode', valor: (r) => (ENVIOS[r.envio] || [r.envio])[0], html: (r) => badgeEnvio(r.envio) },
      { chave: 'rastreio', titulo: 'Rastreio', html: (r) => (r.rastreio ? `<span class="mono">${esc(r.rastreio)}</span>` : '<span class="muted">—</span>') },
      { chave: 'abrir', titulo: '', sort: false, classe: 'actions-col', html: (r) => `<span class="btn ${['nao_enviado', 'pending', 'retry'].includes(r.envio) ? 'btn--primary' : 'btn--ghost'} btn--sm">${['nao_enviado', 'pending', 'retry'].includes(r.envio) ? 'Enviar' : 'Detalhes'} ${icon('chevron', 14)}</span>` },
    ], pedidos, { vazio: filtro.busca || filtro.envio ? 'Nenhum pedido com esses filtros.' : 'Nenhum pedido pago ainda.', aoClicar: (p) => detalhe(p, ctx, estado) });
    tab.querySelector('table')?.classList.add('table--cards');
    const f = box.querySelector('[data-filtro]');
    f.onsubmit = (e) => { e.preventDefault(); const d = Object.fromEntries(new FormData(f)); filtro = { busca: d.busca.trim(), envio: d.envio }; ctx.recarregar(); };
    f.envio.onchange = () => f.requestSubmit();
  }
}

function detalhe(p, ctx, estado) {
  const d = painelLateral({ titulo: 'Pedido #' + p.numero, subtitulo: esc(dataHora(p.criado)) + ' · ' + badgePedido(p.status), largura: 'md' });
  const podeEnviar = ['nao_enviado', 'pending', 'retry'].includes(p.envio);
  d.corpo.innerHTML =
    `<section class="card"><div class="card-head"><h3>${icon('users', 18)} Pedido</h3></div><div class="card-body"><dl class="dl">` +
    `<dt>Cliente</dt><dd>${esc(p.cliente)}</dd><dt>Destino</dt><dd>${esc(p.cidade)}/${esc(p.uf)}</dd><dt>Itens</dt><dd>${esc(p.itens)}</dd><dt>Valor</dt><dd>${esc(brl(p.centavos))}</dd>` +
    `<dt>RastroCode</dt><dd>${badgeEnvio(p.envio)}</dd>${p.tentativas ? `<dt>Tentativas</dt><dd>${esc(p.tentativas)}</dd>` : ''}` +
    (p.aceito_em ? `<dt>Aceito em</dt><dd>${esc(dataHora(p.aceito_em))}</dd>` : '') + (p.erro ? `<dt>Erro</dt><dd class="mono">${esc(p.erro)}</dd>` : '') +
    (p.rastreio ? `<dt>Rastreio</dt><dd class="mono">${esc(p.rastreio)}${p.transportadora ? ' · ' + esc(p.transportadora) : ''}</dd>` : '') +
    `</dl></div></section>` +
    (podeEnviar ? `<section class="card"><div class="card-head"><h3>${icon('truck', 18)} Enviar à RastroCode</h3></div><div class="card-body">` +
      (!estado.configurado ? `<div class="notice notice--warning">${icon('alert', 18)}<div>Configure <span class="mono">RASTROCODE_API_KEY</span> no servidor para enviar.</div></div>` :
      `<form class="form" data-enviar><label class="field"><span class="field-label">CPF ou CNPJ do cliente</span><input class="input" name="documento"${p.tem_cpf ? '' : ' required'} inputmode="numeric" autocomplete="off" maxlength="18" placeholder="${p.tem_cpf ? 'Usar o CPF registrado no pedido' : '000.000.000-00'}"><small class="field-help">${p.tem_cpf ? 'Este pedido já tem CPF registrado (criptografado): deixe vazio para usá-lo, ou digite outro CPF/CNPJ.' : 'Pedido sem CPF registrado. Digite o CPF/CNPJ do comprador; ele vai só para a RastroCode e não é salvo.'}</small></label>` +
      `<div data-problemas></div><p class="muted"><small>Nome, e-mail, telefone, endereço e produtos são enviados a partir do pedido gravado. O total enviado é a soma dos produtos (sem frete), como exige a RastroCode; brindes (R$ 0) não entram na lista. Identificador: <span class="mono">SC-${esc(p.numero)}</span>.</small></p>` +
      `<div class="row"><button class="btn btn--primary">${icon('truck', 16)} Enviar pedido</button></div></form>`) + '</div></section>' : '') +
    (p.envio === 'rejected' ? `<section class="card"><div class="card-body"><div class="notice notice--danger">${icon('alert', 18)}<div><b>A RastroCode recusou os dados.</b> Veja a resposta abaixo, corrija o que for preciso e libere um novo envio.</div></div>${json(p.resposta)}<div class="row"><button type="button" class="btn btn--secondary" data-liberar>Liberar novo envio</button></div></div></section>` : '') +
    (p.envio === 'needs_review' ? `<section class="card"><div class="card-body"><div class="notice notice--warning">${icon('alert', 18)}<div><b>Resultado incerto</b> (tempo esgotado ou erro na RastroCode). O pedido pode ter sido criado. Procure <span class="mono">SC-${esc(p.numero)}</span> no painel da RastroCode antes de reenviar.</div></div>` +
      `<label class="check mt-1"><input type="checkbox" data-conferido> Conferi: o pedido NÃO está na RastroCode</label><div class="row"><button type="button" class="btn btn--secondary" data-liberar disabled>Liberar novo envio</button></div></div></section>` : '') +
    (p.envio === 'accepted' ? `<section class="card"><div class="card-head"><h3>${icon('check', 18)} Resposta da RastroCode</h3></div><div class="card-body">${json(p.resposta) || '<p class="muted">Sem conteúdo na resposta.</p>'}${p.rastreio ? `<p class="muted"><small>Código <span class="mono">${esc(p.rastreio)}</span> registrado no pedido. Falta marcar a postagem em Pedidos.</small></p>`
      : codigoDaResposta(p.resposta) ? `<div class="notice mt-1">${icon('info', 18)}<div>Código <b class="mono">${esc(codigoDaResposta(p.resposta))}</b> ainda não está no pedido.<div class="row"><button type="button" class="btn btn--primary btn--sm" data-registrar>${icon('truck', 15)} Registrar código no pedido</button></div></div></div>`
      : `<p class="muted"><small>${p.resposta?.data?.awaiting_credit === true ? 'A RastroCode aguarda crédito na conta para liberar o código.' : 'A resposta não trouxe código de rastreio.'}</small></p>`}</div></section>` : '');

  const form = d.corpo.querySelector('form[data-enviar]');
  if (form) {
    form.documento.oninput = () => { form.documento.value = docMask(form.documento.value); };
    form.onsubmit = (e) => {
      e.preventDefault();
      carregando(form.querySelector('button'), async () => {
        const alvo = form.querySelector('[data-problemas]');
        alvo.innerHTML = '';
        try {
          const r = await ctx.servidor(`${API}/pedidos/${encodeURIComponent(p.numero)}/enviar`, { documento: form.documento.value });
          form.documento.value = '';
          if (r.envio === 'accepted') { d.fechar(); ctx.aviso('Pedido #' + p.numero + ' enviado à RastroCode' + (r.rastreio ? ' · código ' + r.rastreio + ' registrado no pedido.' : '.')); }
          else { d.fechar(); ctx.aviso('Pedido #' + p.numero + ': ' + (ENVIOS[r.envio] || [r.envio])[0] + '.', r.envio === 'retry' ? 'info' : 'error'); }
          ctx.recarregar();
        } catch (err) {
          const lista = err.dados?.problemas;
          if (lista?.length) alvo.innerHTML = `<div class="notice notice--danger">${icon('alert', 18)}<div><b>${esc(err.message)}</b><ul>${lista.map((t) => `<li>${esc(t)}</li>`).join('')}</ul></div></div>`;
          else ctx.falha(err);
          if (err.dados?.envio) ctx.recarregar();
        }
      });
    };
  }
  const conferido = d.corpo.querySelector('[data-conferido]');
  const registrar = d.corpo.querySelector('[data-registrar]');
  if (registrar) registrar.onclick = () => carregando(registrar, async () => {
    try {
      const r = await ctx.servidor(`${API}/pedidos/${encodeURIComponent(p.numero)}/registrar-codigo`, {});
      d.fechar(); ctx.aviso('Código ' + r.rastreio + ' registrado no pedido #' + p.numero + '.'); ctx.recarregar();
    } catch (err) { ctx.falha(err); }
  });
  const liberar = d.corpo.querySelector('[data-liberar]');
  if (conferido) conferido.onchange = () => { liberar.disabled = !conferido.checked; };
  if (liberar) liberar.onclick = async () => {
    if (!(await confirmar({ titulo: 'Liberar novo envio?', texto: 'O pedido volta para a fila e poderá ser enviado de novo à RastroCode.', ok: 'Liberar' }))) return;
    carregando(liberar, async () => {
      try {
        await ctx.servidor(`${API}/pedidos/${encodeURIComponent(p.numero)}/liberar`, { conferido: Boolean(conferido?.checked) });
        d.fechar(); ctx.aviso('Pedido #' + p.numero + ' liberado para novo envio.'); ctx.recarregar();
      } catch (err) { ctx.falha(err); }
    });
  };
}
