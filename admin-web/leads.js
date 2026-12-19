// Leads (migração 031, sc_leads): contatos deixados no formulário "Receba ofertas" da loja, sem login.
// Mostra quantos chegaram, de onde (página e campanha), quantos viraram compra e a lista para contato, com exportação.
import { esc, icon, num, badge, cabecalho, carregando, empty, confirmar, dataHora, relativo, graficoBarras, painelLateral, campo } from './ui.js';
import { exportar } from './relatorios.js';
import { lerContatos, textoDoArquivo, MAX_CONTATOS } from './leads-contatos.js';
import { nome } from './conexao.js';

const call = (ctx, acao, dados = {}) => ctx.request('/rest/v1/rpc/sc_leads', { acao, dados });
const semMigracao = `<div class="notice notice--warning">${icon('alert', 18)}<div>Rode a migração <span class="mono">031_leads_tiktok_ads.sql</span> no SQL Editor do Supabase para liberar os leads.</div></div>`;
export const SITUACOES = { novo: ['Novo', 'info'], contatado: ['Contatado', 'warning'], cliente: ['Virou cliente', 'success'], descartado: ['Descartado', 'neutral'] };
const ORIGENS = { rodape: 'Rodapé da loja', home: 'Página inicial', produto: 'Página de produto', catalogo: 'Catálogo', popup: 'Pop-up', site: 'Site',
  formulario: 'Formulário (importado)', instagram: 'Instagram (importado)', tiktok: 'TikTok (importado)', meta: 'Facebook/Meta (importado)', evento: 'Evento (importado)', importado: 'Importado' };
// Origens que podem ser escolhidas na importação em massa (as demais vêm da loja).
const ORIGENS_IMPORTACAO = ['formulario', 'instagram', 'tiktok', 'meta', 'evento', 'importado'];
const pct = (a, b) => (b ? (Math.round((a * 1000) / b) / 10).toLocaleString('pt-BR') + '%' : '—');
const fone = (w) => (w ? '+' + w.replace(/^(\d{2})(\d{2})(\d{4,5})(\d{4})$/, '$1 ($2) $3-$4') : '');
const dia = (d) => new Date(d + 'T12:00:00').toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });

let periodo = 30, situacao = '', busca = '';

/** Resumo de leads para outras telas (funil, dashboard). Retorna null se a migração não foi aplicada. */
export const resumoLeads = (ctx, dias = 30) => call(ctx, 'resumo', { dias }).catch(() => null);

export async function leads(box, ctx) {
  let d;
  try { d = await call(ctx, 'listar', { dias: periodo, status: situacao, busca }); } catch (err) {
    if (!ctx.ativo()) return;
    box.innerHTML = cabecalho('Leads', 'Contatos que pediram para receber ofertas.') + semMigracao;
    return;
  }
  if (!ctx.ativo()) return;
  const lista = d.leads;
  const kpi = (t, v, s, tom = '') => `<article class="kpi${tom ? ' kpi--' + tom : ''}"><span class="kpi-top">${esc(t)}</span><strong>${esc(v)}</strong><small class="muted">${s}</small></article>`;
  const maxOrigem = Math.max(1, ...d.por_origem.map((o) => o.leads));
  const linha = (l) => `<tr>
      <td class="cell-first"><b>${esc(l.nome || 'Sem nome')}</b>${l.cadastros > 1 ? ` <small class="muted" title="Cadastrou-se mais de uma vez">(${num(l.cadastros)}×)</small>` : ''}<br>
        <small class="muted">${l.email ? `<a href="mailto:${esc(l.email)}">${esc(l.email)}</a>` : ''}${l.email && l.whatsapp ? ' · ' : ''}${l.whatsapp ? `<a href="https://wa.me/${esc(l.whatsapp)}" target="_blank" rel="noopener">${esc(fone(l.whatsapp))}</a>` : ''}</small></td>
      <td><span title="${esc(dataHora(l.criado_em))}">${esc(relativo(l.criado_em))}</span><br><small class="muted">${esc(ORIGENS[l.origem] || l.origem)}${l.pagina ? ' · <span class="mono">' + esc(l.pagina.slice(0, 40)) + '</span>' : ''}</small></td>
      <td>${l.utm_campaign ? `<span class="mono">${esc(l.utm_campaign)}</span><br><small class="muted">${esc(l.utm_source || '')}</small>` : '<small class="muted">Direto / orgânico</small>'}</td>
      <td><select class="select select--sm" data-status="${l.id}" aria-label="Situação de ${esc(l.nome || l.email || l.whatsapp)}">${Object.entries(SITUACOES).map(([k, [t]]) => `<option value="${k}"${k === l.status ? ' selected' : ''}>${t}</option>`).join('')}</select></td>
      <td class="acoes">${l.whatsapp ? `<a class="btn btn--secondary btn--sm" href="https://wa.me/${esc(l.whatsapp)}" target="_blank" rel="noopener" data-chamar="${l.id}">${icon('chat', 14)} WhatsApp</a>` : ''}
        ${['superadmin', 'store_admin', 'gerente'].includes(ctx.role) ? `<button type="button" class="btn btn--ghost btn--icon btn--sm" data-excluir="${l.id}" title="Excluir (pedido do titular, LGPD)" aria-label="Excluir lead">${icon('trash', 14)}</button>` : ''}</td></tr>`;

  box.innerHTML = cabecalho('Leads', 'Quem deixou e-mail ou WhatsApp no formulário “Receba ofertas” da loja (sem precisar criar conta) e os contatos importados dos seus formulários. Use para avisar lançamentos, reposições e cupons.',
    (ctx.abre('recuperacao-email') ? '<a class="btn btn--secondary" href="#/recuperacao-email">Recuperação por e-mail</a>' : '') +
    `<button type="button" class="btn btn--primary" data-importar>${icon('upload', 16)} Importar contatos</button><button type="button" class="btn btn--secondary" data-csv ${lista.length ? '' : 'disabled'}>${icon('download', 16)} Exportar CSV</button>`) +
    `<div class="chips" role="group" aria-label="Período">${[7, 30, 90].map((n) => `<button type="button" class="chip" data-dias="${n}" aria-pressed="${n === periodo}">Últimos ${n} dias</button>`).join('')}</div>` +
    `<section class="kpis mt-2">` +
      kpi('Leads no período', num(d.periodo), `${num(d.hoje)} hoje · ${num(d.total)} no total`, 'green') +
      kpi('Taxa de captação', pct(d.periodo, d.visitantes), `leads ÷ ${num(d.visitantes)} visitante(s)`) +
      kpi('Com WhatsApp', num(d.com_whatsapp), `${num(d.com_email)} com e-mail`) +
      kpi('Vieram de anúncios', num(d.de_campanha), pct(d.de_campanha, d.periodo) + ' dos leads do período') +
      kpi('Viraram compra', num(d.compraram), pct(d.compraram, d.periodo) + ' (mesmo e-mail em pedido pago)', d.compraram ? 'green' : '') +
      kpi('Aguardando contato', num(d.novos), 'situação “Novo”', d.novos ? 'amber' : '') + '</section>' +
    '<div class="grid-3-1 mt-3">' +
    `<section class="card"><div class="card-head"><div><h2>Leads por dia</h2><p>Cadastros novos (horário de Brasília).</p></div></div><div class="card-body">${d.periodo
      ? graficoBarras(d.por_dia.map((p) => ({ rotulo: dia(p.dia), valor: p.leads, dica: dia(p.dia) + ': ' + p.leads + ' lead(s)' })), { formato: (v) => num(v) + ' lead(s)' })
      : empty({ icone: 'users', titulo: 'Nenhum lead no período', texto: 'O formulário fica no rodapé de todas as páginas da loja. Divulgue um cupom para quem se cadastrar.' })}</div></section>` +
    `<section class="card"><div class="card-head"><h2>De onde vieram</h2></div><div class="card-body">${d.por_origem.length
      ? '<ol class="rank">' + d.por_origem.map((o) => `<li><b>${esc(ORIGENS[o.origem] || o.origem)}</b><span class="muted">${num(o.leads)}</span><span class="bar"><i class="w-${Math.max(5, Math.round((o.leads / maxOrigem) * 20) * 5)}"></i></span></li>`).join('') + '</ol>' +
        (d.por_campanha.length ? '<h3 class="mt-2 small">Por campanha</h3><ol class="rank">' + d.por_campanha.slice(0, 8).map((c) => `<li><b class="mono" title="${esc(c.utm_source)}">${esc(c.utm_campaign)}</b><span class="muted">${num(c.leads)}</span></li>`).join('') + '</ol>' : '')
      : empty({ icone: 'chart', titulo: 'Sem dados no período' })}</div></section></div>` +
    `<section class="card mt-3"><div class="card-head"><div><h2>Contatos</h2><p>${num(lista.length)} no período${situacao ? ' com a situação “' + esc(SITUACOES[situacao][0]) + '”' : ''}. Só fale com quem autorizou (todos aqui marcaram o consentimento).</p></div></div>` +
      `<form class="toolbar" data-filtro role="search"><label class="search">${icon('search', 18)}<input type="search" name="busca" maxlength="100" value="${esc(busca)}" placeholder="Buscar nome, e-mail, WhatsApp ou campanha" aria-label="Buscar leads"></label>` +
      `<select class="select" name="status" aria-label="Situação"><option value="">Todas as situações</option>${Object.entries(SITUACOES).map(([k, [t]]) => `<option value="${k}"${k === situacao ? ' selected' : ''}>${t}</option>`).join('')}</select>` +
      `<button class="btn btn--primary">${icon('filter', 16)} Filtrar</button>${busca || situacao ? '<button type="button" class="btn btn--ghost" data-limpar>Limpar</button>' : ''}</form>` +
    (lista.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Contato</th><th>Cadastro</th><th>Campanha</th><th>Situação</th><th></th></tr></thead><tbody>${lista.map(linha).join('')}</tbody></table></div>`
      : `<div class="card-body">${empty({ icone: 'users', titulo: busca || situacao ? 'Nenhum lead com esse filtro' : 'Nenhum lead no período' })}</div>`) + '</section>';

  for (const b of box.querySelectorAll('[data-dias]')) b.onclick = () => { periodo = Number(b.dataset.dias); ctx.recarregar(); };
  box.querySelector('[data-filtro]').onsubmit = (e) => { e.preventDefault(); busca = e.target.busca.value.trim(); situacao = e.target.status.value; ctx.recarregar(); };
  box.querySelector('[data-limpar]')?.addEventListener('click', () => { busca = ''; situacao = ''; ctx.recarregar(); });
  for (const s of box.querySelectorAll('[data-status]')) s.onchange = async () => {
    s.disabled = true;
    try { await call(ctx, 'status', { id: Number(s.dataset.status), status: s.value }); ctx.aviso('Situação atualizada.'); } catch (err) { ctx.falha(err); ctx.recarregar(); }
    s.disabled = false;
  };
  for (const b of box.querySelectorAll('[data-excluir]')) b.onclick = async () => {
    if (!(await confirmar({ titulo: 'Excluir este lead?', texto: 'Apaga de vez o contato (use quando a pessoa pedir para sair ou o cadastro for indevido). Não dá para desfazer.', ok: 'Excluir', perigo: true }))) return;
    carregando(b, async () => { try { await call(ctx, 'excluir', { id: Number(b.dataset.excluir) }); ctx.aviso('Lead excluído.'); ctx.recarregar(); } catch (err) { ctx.falha(err); } });
  };
  // Chamou no WhatsApp um lead "Novo": passa para "Contatado" (dá para voltar na coluna Situação).
  for (const a of box.querySelectorAll('[data-chamar]')) a.addEventListener('click', async () => {
    const s = box.querySelector(`[data-status="${a.dataset.chamar}"]`);
    if (!s || s.value !== 'novo') return;
    s.value = 'contatado';
    try { await call(ctx, 'status', { id: Number(a.dataset.chamar), status: 'contatado' }); } catch { s.value = 'novo'; }
  });
  box.querySelector('[data-importar]').onclick = () => importar(ctx);
  box.querySelector('[data-csv]').onclick = () => exportar('leads-' + new Date().toISOString().slice(0, 10),
    ['Nome', 'E-mail', 'WhatsApp', 'Situação', 'Cadastro', 'Origem', 'Página', 'utm_source', 'utm_medium', 'utm_campaign', 'Cadastros'],
    lista.map((l) => [l.nome, l.email, l.whatsapp ? '+' + l.whatsapp : '', SITUACOES[l.status]?.[0] || l.status, dataHora(l.criado_em), ORIGENS[l.origem] || l.origem, l.pagina, l.utm_source, l.utm_medium, l.utm_campaign, l.cadastros]));
}

/**
 * Importação em massa (migração 037, sc_leads_importar): cola a lista do formulário (ou escolhe o CSV), confere a
 * prévia e grava. Mesmo WhatsApp ou e-mail não duplica. Depois os contatos aparecem na lista como "Novo" para chamar.
 */
function importar(ctx) {
  let lidos = { linhas: [], validos: [] }, salvou = false;
  const d = painelLateral({ titulo: 'Importar contatos', largura: 'lg',
    subtitulo: 'Cole os contatos do seu formulário (Google Forms, Instagram, planilha) ou escolha o arquivo CSV. Um contato por linha.',
    aoFechar: () => { if (salvou) { periodo = 7; situacao = 'novo'; busca = ''; ctx.recarregar(); } },
    corpo: '<form class="stack imp-form" data-form novalidate>' +
      campo('Contatos', '<textarea name="texto" rows="8" spellcheck="false" placeholder="Nome, WhatsApp, e-mail (um por linha)&#10;Maria Souza, (11) 91234-5678&#10;João; 21987654321; joao@email.com"></textarea>',
        'Pode colar direto do Google Planilhas ou do Excel, com ou sem a linha de títulos. Números sem o 55 recebem o código do Brasil.') +
      `<div><label class="btn btn--secondary btn--sm">${icon('upload', 14)} Escolher arquivo CSV<input type="file" name="arquivo" accept=".csv,.txt,text/csv,text/plain" hidden></label></div>` +
      campo('De onde vieram', `<select class="select" name="origem">${ORIGENS_IMPORTACAO.map((k) => `<option value="${k}">${esc(ORIGENS[k].replace(' (importado)', ''))}</option>`).join('')}</select>`,
        'Aparece na coluna Cadastro e no quadro “De onde vieram”.') +
      '<label class="check"><input type="checkbox" name="consentimento"> Essas pessoas deixaram o contato e autorizaram receber mensagens da ' + esc(nome) + '.</label>' +
      '<div data-previa aria-live="polite"></div>' +
      `<div class="drawer-foot"><button type="button" class="btn btn--ghost" data-fechar>Cancelar</button><button class="btn btn--primary" data-enviar disabled>${icon('upload', 16)} Importar</button></div></form>` });
  const form = d.corpo.querySelector('[data-form]');
  const previa = d.corpo.querySelector('[data-previa]');
  const enviar = d.corpo.querySelector('[data-enviar]');
  d.proteger(() => !salvou && form.texto.value.trim() !== '');

  const linhaPrevia = (l) => `<tr><td class="muted">${l.linha}</td><td>${esc(l.nome || '—')}</td><td class="mono">${l.whatsapp ? esc(fone(l.whatsapp)) : `<s class="muted">${esc(l.bruto || '—')}</s>`}</td><td>${esc(l.email || '—')}</td>` +
    `<td>${l.erro === 'invalido' ? badge('Sem WhatsApp ou e-mail válido', 'danger') : l.erro === 'repetido' ? badge('Repetido na lista', 'plain') : badge('OK', 'success')}</td></tr>`;
  const atualizar = () => {
    lidos = lerContatos(form.texto.value);
    const n = lidos.validos.length;
    const invalidos = lidos.linhas.filter((l) => l.erro === 'invalido');
    const repetidos = lidos.linhas.filter((l) => l.erro === 'repetido').length;
    const demais = n > MAX_CONTATOS;
    enviar.disabled = !n || demais;
    enviar.innerHTML = `${icon('upload', 16)} Importar${n ? ' ' + num(n) + ' contato' + (n > 1 ? 's' : '') : ''}`;
    if (!lidos.linhas.length) { previa.innerHTML = ''; return; }
    // Primeiro as linhas com problema (para corrigir), depois as que vão entrar.
    const mostrar = [...invalidos, ...lidos.linhas.filter((l) => l.erro !== 'invalido')].slice(0, 80);
    previa.innerHTML = `<p><b>${num(n)}</b> pronto${n === 1 ? '' : 's'} para importar` +
      (invalidos.length ? ` · <span class="txt-erro">${num(invalidos.length)} sem WhatsApp ou e-mail válido (ficam de fora)</span>` : '') +
      (repetidos ? ` · ${num(repetidos)} repetido${repetidos > 1 ? 's' : ''} na lista (entra uma vez)` : '') +
      (lidos.cabecalho ? ' · linha de títulos reconhecida' : '') + '</p>' +
      (demais ? `<p class="txt-erro">Importe até ${num(MAX_CONTATOS)} contatos por vez: divida a lista.</p>` : '') +
      `<div class="table-wrap imp-previa"><table class="table"><thead><tr><th>Linha</th><th>Nome</th><th>WhatsApp</th><th>E-mail</th><th></th></tr></thead><tbody>${mostrar.map(linhaPrevia).join('')}</tbody></table></div>` +
      (lidos.linhas.length > mostrar.length ? `<p class="field-help">Mostrando ${num(mostrar.length)} de ${num(lidos.linhas.length)} linhas.</p>` : '');
  };
  form.texto.addEventListener('input', atualizar);
  form.arquivo.onchange = async () => {
    const f = form.arquivo.files[0];
    form.arquivo.value = '';
    if (!f) return;
    if (f.size > 2 * 1024 * 1024) { ctx.falha(new Error('Arquivo muito grande (máximo 2 MB). Divida a lista.')); return; }
    form.texto.value = await textoDoArquivo(f);
    atualizar();
  };
  form.onsubmit = (e) => {
    e.preventDefault();
    if (!lidos.validos.length || lidos.validos.length > MAX_CONTATOS) return;
    if (!form.consentimento.checked) { ctx.falha(new Error('Confirme que essas pessoas autorizaram receber mensagens.')); form.consentimento.focus(); return; }
    carregando(enviar, async () => {
      try {
        const r = await ctx.request('/rest/v1/rpc/sc_leads_importar', { dados: { origem: form.origem.value, consentimento: true,
          contatos: lidos.validos.map(({ nome, whatsapp, email }) => ({ nome, whatsapp, email })) } });
        salvou = true;
        ctx.aviso(`${num(r.novos)} contato(s) importado(s).`);
        d.corpo.innerHTML = '<div class="stack">' + empty({ icone: 'check', titulo: 'Contatos importados',
          texto: `${num(r.novos)} novo(s)${r.atualizados ? ` · ${num(r.atualizados)} já estava(m) na lista (completamos nome, e-mail ou WhatsApp que faltavam)` : ''}${r.ignorados ? ` · ${num(r.ignorados)} ignorado(s)` : ''}. ` +
            'Eles aparecem na lista com a situação “Novo”. Clique em WhatsApp para chamar: a situação passa para “Contatado”.' }) +
          '<div class="drawer-foot"><button type="button" class="btn btn--primary" data-fechar>Ver contatos</button></div></div>';
      } catch (err) {
        ctx.falha(/sc_leads_importar|PGRST202|schema cache/i.test(String(err?.message)) ? new Error('Rode a migração 037_leads_importar.sql no SQL Editor do Supabase para liberar a importação.') : err);
      }
    });
  };
}
