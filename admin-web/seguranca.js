// Segurança da conta (2FA, aparelhos que entraram) e Auditoria (quem fez o quê, com antes → depois). Migração 049.
import { esc, icon, badge, dataHora, brl, cabecalho, empty, toast, carregando, confirmar, situacoesPedido } from './ui.js';
import { perfis } from './gestao.js';

const semMigracao = (e) => e?.status === 404 || /migração pendente/.test(e?.message || '');
const avisoMigracao = (titulo) => cabecalho(titulo) + empty({ icone: 'db', titulo: 'Falta rodar a migração 049',
  texto: 'Rode <span class="mono">db/migrations/049_seguranca_acesso.sql</span> no SQL Editor do Supabase (depois da 045–048).' });

/* ------------------------------------------------------------ Segurança */
export async function seguranca(box, ctx) {
  let eu, minha, acessos;
  try {
    [eu, minha, acessos] = await Promise.all([
      ctx.auth('/user', undefined, 'GET'),
      ctx.request('/rest/v1/rpc/sc_minha_seguranca', {}),
      ctx.request('/rest/v1/rpc/sc_seguranca', { acao: 'acessos', dados: {} }),
    ]);
  } catch (e) {
    if (!ctx.ativo()) return;
    box.innerHTML = semMigracao(e) ? avisoMigracao('Segurança da conta') : cabecalho('Segurança da conta') + empty({ icone: 'alert', titulo: 'Não foi possível carregar', texto: esc(e.message) });
    return;
  }
  if (!ctx.ativo()) return;
  const fator = (eu.factors || []).find((f) => f.factor_type === 'totp' && f.status === 'verified');
  const dono = ctx.role === 'superadmin';
  const regra = new Set(minha.regra || []);

  box.innerHTML = cabecalho('Segurança da conta', 'Verificação em duas etapas (2FA), aparelhos que entraram no painel e quem precisa usar o 2FA.') +
    (minha.exige_2fa && !fator ? `<div class="notice notice--danger">${icon('alert', 18)}<div>Seu perfil exige o 2FA. Ative abaixo; no próximo login o painel não abre sem ele.</div></div>` : '') +
    '<div class="grid-2">' +
    `<section class="card"><div class="card-head"><h3>${icon('shield', 18)} Verificação em duas etapas</h3>${fator ? badge('Ativa', 'success') : badge('Desligada', 'warning')}</div><div class="card-body" data-2fa>` +
      (fator
        ? `<p>Ao entrar, o painel pede a senha <b>e</b> o código de 6 números do app autenticador. Mesmo que alguém descubra sua senha, não entra sem o seu celular.</p>
           <p class="muted"><small>App cadastrado: ${esc(fator.friendly_name || 'app autenticador')}${fator.created_at ? ' · desde ' + esc(dataHora(fator.created_at)) : ''}</small></p>
           <div class="row">${minha.exige_2fa ? '<small class="muted">Seu perfil exige o 2FA: para trocar de celular, peça ao superadministrador para liberar ou cadastre o novo app antes de remover.</small>' : `<button type="button" class="btn btn--ghost" data-remover-2fa>${icon('trash', 16)} Desligar 2FA</button>`}</div>`
        : `<p>Proteja sua conta com um código do celular, além da senha. Funciona com Google Authenticator, Microsoft Authenticator, Authy ou 1Password.</p>
           <button type="button" class="btn btn--primary" data-ativar-2fa>${icon('shield', 16)} Ativar 2FA</button>`) +
    '</div></section>' +
    (dono ? `<section class="card"><div class="card-head"><h3>${icon('users', 18)} Quem precisa usar 2FA</h3></div><div class="card-body">
      <form class="form" data-regra><fieldset class="stack"><legend class="field-label">Perfis que só entram com o código do app</legend>
      ${Object.entries(perfis).map(([id, nome]) => `<label class="check"><input type="checkbox" name="perfis" value="${esc(id)}"${regra.has(id) ? ' checked' : ''}> <span>${esc(nome)}</span></label>`).join('')}
      </fieldset>
      <p class="muted"><small>Quem estiver nesses perfis e ainda não tiver o 2FA vai cadastrar o app no próximo login (leva 1 minuto). Recomendado: Superadministrador, Administrador da loja, Gerente e Financeiro.</small></p>
      <button class="btn btn--primary"${fator ? '' : ' disabled title="Ative o seu 2FA primeiro"'}>${icon('check', 16)} Salvar regra</button>
      ${fator ? '' : '<p class="muted"><small>Ative o seu 2FA primeiro (para não se trancar fora).</small></p>'}</form></div></section>` : '') +
    '</div>' +
    `<section class="card"><div class="card-head"><h3>${icon('monitor', 18)} ${dono ? 'Acessos recentes da equipe' : 'Seus acessos recentes'}</h3>
      <button type="button" class="btn btn--secondary btn--sm" data-sair-todos>${icon('logout', 15)} Sair de todos os aparelhos</button></div><div class="card-body">` +
      (acessos.length ? `<ul class="list-plain">${acessos.map((a) => `<li><b>${esc(a.aparelho)}</b>${a.novo ? ' ' + badge('aparelho novo', 'warning') : ''}${a.com_2fa ? ' ' + badge('com 2FA', 'success') : ''}<br>
        <small class="muted">${esc(dataHora(a.criado))}${a.ip ? ' · IP ' + esc(a.ip) : ''}${dono ? ' · ' + esc(a.meu ? 'você' : (a.email || perfis[a.perfil] || a.perfil)) : ''}</small></li>`).join('')}</ul>`
        : '<p class="muted">Os próximos logins aparecem aqui. Quando alguém entra de um aparelho novo, chega um aviso no celular (Notificações no celular).</p>') +
      '<p class="muted"><small>Não reconhece um acesso? Toque em “Sair de todos os aparelhos” e troque a senha em “Esqueci minha senha”.</small></p></div></section>';

  box.querySelector('[data-sair-todos]').onclick = async () => {
    if (await confirmar({ titulo: 'Sair de todos os aparelhos?', texto: 'Todas as sessões desta conta terminam agora, inclusive esta. Você entra de novo em seguida.', ok: 'Sair de todos', perigo: true })) ctx.sairDeTodos();
  };
  box.querySelector('[data-remover-2fa]')?.addEventListener('click', async (e) => {
    if (!(await confirmar({ titulo: 'Desligar o 2FA?', texto: 'Sua conta volta a entrar só com a senha.', ok: 'Desligar', perigo: true }))) return;
    carregando(e.currentTarget, async () => {
      try { await ctx.auth('/factors/' + fator.id, undefined, 'DELETE'); toast('2FA desligado.', 'success'); ctx.recarregar(); }
      catch (err) { toast(err.message, 'error'); }
    });
  });
  box.querySelector('[data-ativar-2fa]')?.addEventListener('click', (e) => {
    carregando(e.currentTarget, async () => {
      try {
        const c = await ctx.cadastrarTotp();
        const area = box.querySelector('[data-2fa]');
        area.innerHTML = `<ol class="passos"><li>No celular, abra o app autenticador e toque em <b>+</b>.</li><li>Leia o QR code (ou digite a chave).</li><li>Digite o código de 6 números que aparecer.</li></ol>
          <div class="totp-box"><img src="${esc(c.qr)}" alt="QR code para o app autenticador" width="180" height="180"><div><small class="muted">Chave para digitar:</small><code class="totp-chave">${esc(c.chave.replace(/(.{4})/g, '$1 ').trim())}</code></div></div>
          <form class="form" data-confirmar-2fa><label class="field"><span class="field-label">Código do app</span><input class="input input--codigo" name="codigo" required inputmode="numeric" maxlength="6" autocomplete="one-time-code" placeholder="000000"></label>
          <button class="btn btn--primary">${icon('check', 16)} Confirmar e ativar</button></form>`;
        const f = area.querySelector('[data-confirmar-2fa]');
        f.codigo.focus();
        f.onsubmit = (ev) => {
          ev.preventDefault();
          carregando(f.querySelector('button'), async () => {
            try { await ctx.confirmarTotp(c.id, f.codigo.value); toast('2FA ativado. Nos próximos logins o painel pede o código.', 'success'); ctx.recarregar(); }
            catch (err) { f.codigo.select(); toast(err.message, 'error'); }
          });
        };
      } catch (err) { toast(err.message, 'error'); }
    });
  });
  const formRegra = box.querySelector('[data-regra]');
  if (formRegra) formRegra.onsubmit = (e) => {
    e.preventDefault();
    const lista = [...formRegra.querySelectorAll('input[name="perfis"]:checked')].map((i) => i.value);
    carregando(formRegra.querySelector('button'), async () => {
      try {
        await ctx.request('/rest/v1/rpc/sc_seguranca', { acao: 'salvar_regra', dados: { perfis: lista } });
        toast(lista.length ? `2FA exigido para: ${lista.map((p) => perfis[p]).join(', ')}.` : 'Nenhum perfil exige 2FA agora.', 'success');
      } catch (err) { toast(err.message, 'error'); }
    });
  };
}

/* ------------------------------------------------------------ Auditoria */
const TIPOS = [
  ['', 'Todas as ações'], ['variants.', 'Preços e variações'], ['inventory.', 'Estoque'], ['products.', 'Produtos'],
  ['orders.', 'Status de pedidos'], ['pedido.apagar', 'Pedidos apagados'], ['coupons.', 'Cupons (alterações)'], ['cupom.', 'Cupons (painel)'], ['login', 'Logins'],
  ['seguranca.', 'Regras de segurança'], ['socios.', 'Sócios e repasses'], ['exportar_cliente', 'Exportação de dados (LGPD)'], ['anonimizar_cliente', 'Anonimização (LGPD)'],
];
const ACOES = { insert: 'criou', update: 'alterou', delete: 'apagou' };
const TABELAS = { variants: 'variação', inventory: 'estoque', products: 'produto', orders: 'pedido', coupons: 'cupom' };
const CAMPOS = { price_cents: 'Preço', sale_price_cents: 'Preço promocional', active: 'Ativo', unlimited_stock: 'Estoque ilimitado', sku: 'SKU',
  on_hand: 'Quantidade', low_threshold: 'Alerta de estoque baixo', name: 'Nome', slug: 'Endereço', published_at: 'Publicado em', category_id: 'Categoria',
  status: 'Status', code: 'Código', kind: 'Tipo', value: 'Valor', min_subtotal_cents: 'Pedido mínimo', starts_at: 'Início', ends_at: 'Fim', max_uses: 'Limite de usos', perfis: 'Perfis' };

function valor(campo, v) {
  if (v === null || v === undefined || v === '') return '—';
  if (/_cents$/.test(campo)) return brl(v);
  if (typeof v === 'boolean') return v ? 'sim' : 'não';
  if (/_at$/.test(campo)) return dataHora(v);
  if (campo === 'status') return situacoesPedido[v]?.[0] || v;
  if (campo === 'perfis' && Array.isArray(v)) return v.map((p) => perfis[p] || p).join(', ') || 'nenhum';
  return typeof v === 'object' ? JSON.stringify(v) : String(v);
}
function rotuloAcao(acao) {
  const [tab, op] = String(acao).split('.');
  if (TABELAS[tab] && ACOES[op]) return `${ACOES[op][0].toUpperCase() + ACOES[op].slice(1)} ${TABELAS[tab]}`;
  return { 'pedido.apagar': 'Apagou pedido nº', login: 'Entrou na loja (/admin)', exportar_cliente: 'Exportou dados de cliente', anonimizar_cliente: 'Anonimizou cliente', 'seguranca.exigir_2fa': 'Mudou quem precisa de 2FA' }[acao] || acao;
}
function mudancas(l) {
  const campos = [...new Set([...Object.keys(l.antes || {}), ...Object.keys(l.depois || {})])];
  if (!campos.length) return '';
  return '<ul class="audit-mudancas">' + campos.map((c) => `<li><span class="muted">${esc(CAMPOS[c] || c)}:</span> ` +
    (l.antes && c in l.antes ? `<s>${esc(valor(c, l.antes[c]))}</s> → ` : '') + `<b>${esc(valor(c, l.depois?.[c]))}</b></li>`).join('') + '</ul>';
}

export async function auditoria(box, ctx) {
  const filtro = { pessoa: '', tipo: '', de: '', ate: '', pagina: 0 };
  let pessoas = [];
  async function carregar(acrescentar = false) {
    let r;
    try { r = await ctx.request('/rest/v1/rpc/sc_auditoria', { dados: filtro }); }
    catch (e) {
      if (!ctx.ativo()) return;
      box.innerHTML = semMigracao(e) ? avisoMigracao('Auditoria') : cabecalho('Auditoria') + empty({ icone: 'alert', titulo: 'Não foi possível carregar', texto: esc(e.message) });
      return;
    }
    if (!ctx.ativo()) return;
    pessoas = r.pessoas;
    const nome = (id, email) => email || perfis[pessoas.find((p) => p.id === id)?.perfil] || 'Sistema';
    const linhas = r.linhas.map((l) => `<li class="audit-item"><div class="audit-topo"><b>${esc(rotuloAcao(l.acao))}</b>${l.descricao ? ` <span class="mono">${esc(l.descricao)}</span>` : ''}</div>
      <small class="muted">${esc(dataHora(l.data))} · ${esc(nome(l.responsavel, l.email))}</small>${mudancas(l)}</li>`).join('');
    if (acrescentar) {
      box.querySelector('[data-lista]').insertAdjacentHTML('beforeend', linhas);
    } else {
      box.innerHTML = cabecalho('Auditoria', 'Quem mudou preço, estoque, produto, status de pedido, cupom e permissões, com o valor de antes e o de depois.') +
        `<form class="filtros row" data-filtros>
          <label class="field"><span class="field-label">Pessoa</span><select class="select" name="pessoa"><option value="">Todas</option>${pessoas.map((p) => `<option value="${esc(p.id)}"${p.id === filtro.pessoa ? ' selected' : ''}>${esc(p.email || perfis[p.perfil] || p.perfil)}</option>`).join('')}</select></label>
          <label class="field"><span class="field-label">Ação</span><select class="select" name="tipo">${TIPOS.map(([v, t]) => `<option value="${esc(v)}"${v === filtro.tipo ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select></label>
          <label class="field"><span class="field-label">De</span><input class="input" type="date" name="de" value="${esc(filtro.de)}"></label>
          <label class="field"><span class="field-label">Até</span><input class="input" type="date" name="ate" value="${esc(filtro.ate)}"></label>
        </form>` +
        `<section class="card"><div class="card-body">${linhas ? `<ul class="list-plain audit-lista" data-lista>${linhas}</ul>` : '<p class="muted">Nada registrado com esses filtros.</p>'}</div></section>` +
        '<div class="row" data-mais-box></div>';
      box.querySelector('[data-filtros]').onchange = (e) => {
        Object.assign(filtro, Object.fromEntries(new FormData(e.currentTarget)), { pagina: 0 });
        carregar();
      };
    }
    const mais = box.querySelector('[data-mais-box]');
    mais.innerHTML = r.linhas.length === 50 ? '<button type="button" class="btn btn--secondary" data-mais>Ver mais antigos</button>' : '';
    mais.querySelector('[data-mais]')?.addEventListener('click', (e) => carregando(e.currentTarget, async () => { filtro.pagina++; await carregar(true); }));
  }
  await carregar();
}
