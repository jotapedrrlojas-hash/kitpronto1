// Fase 11: Configurações → Banco de dados → Migrações. Mostra o que já rodou no banco (detectado pelo servidor,
// sem tabela de versão), o que falta na ordem certa e o SQL para copiar e colar no SQL Editor do Supabase.
// Somente leitura: o painel nunca roda migração; quem roda é você, no Supabase.
import { esc, icon, num, badge, dataHora, painelLateral } from './ui.js';

const chamar = (ctx, dados) => ctx.chamarLoja('/api/painel/migracoes', dados);

async function copiar(ctx, arquivo, reverter = false) {
  const r = await chamar(ctx, { acao: 'sql', arquivo, reverter });
  try { await navigator.clipboard.writeText(r.sql); ctx.aviso(`SQL ${reverter ? 'da reversão ' : ''}de ${arquivo} copiado. Cole no SQL Editor do Supabase e clique em Run.`); }
  catch { verSql(ctx, arquivo, reverter, r.sql); }
}

function verSql(ctx, arquivo, reverter, sql) {
  const p = painelLateral({ titulo: `${reverter ? 'Reversão' : 'Migração'} ${arquivo}`, largura: 'lg',
    subtitulo: reverter ? 'Desfaz a migração. Só rode se precisar voltar atrás.' : 'Cole no SQL Editor do Supabase e clique em Run.',
    corpo: `<textarea class="sql-bloco mono" readonly rows="24" aria-label="SQL de ${esc(arquivo)}">${esc(sql)}</textarea>` +
      `<div class="row mt-2"><button type="button" class="btn btn--primary" data-copiar-tudo>${icon('copy', 16)} Copiar tudo</button></div>` });
  const t = p.corpo.querySelector('textarea');
  t.onfocus = () => t.select();
  p.corpo.querySelector('[data-copiar-tudo]').onclick = async () => {
    try { await navigator.clipboard.writeText(sql); ctx.aviso('SQL copiado.'); } catch { t.focus(); t.select(); ctx.aviso('Selecionado: use Ctrl+C para copiar.'); }
  };
}

export async function migracoesBanco(box, ctx) {
  let r;
  try { r = await chamar(ctx, { acao: 'estado' }); }
  catch (e) {
    if (!ctx.ativo()) return;
    box.innerHTML = `<section class="card"><h2>Migrações</h2><p class="muted">${esc(e.message)}</p>` +
      '<p class="muted"><small>Sem o servidor da loja, confira colando <span class="mono">db/verificar_migracoes.sql</span> no SQL Editor do Supabase.</small></p></section>';
    return;
  }
  if (!ctx.ativo()) return;
  const faltam = r.migracoes.filter((m) => !m.aplicada);
  const linha = (m) => `<li class="mig-item"><div><b class="mono">${esc(m.arquivo)}</b><span>${esc(m.titulo)}</span></div><div class="mig-acoes">` +
    `<button type="button" class="btn btn--primary btn--sm" data-copiar="${esc(m.arquivo)}">${icon('copy', 14)} Copiar SQL</button>` +
    `<button type="button" class="btn btn--secondary btn--sm" data-ver="${esc(m.arquivo)}">${icon('eye', 14)} Ver</button></div></li>`;
  box.innerHTML = '<section class="card"><div class="card-head"><div><h2>Migrações do banco</h2>' +
    '<p class="muted"><small>Conferido direto no banco pelo que cada migração cria. O painel não roda nada: você cola o SQL no Supabase.</small></p></div>' +
    `<button type="button" class="btn btn--secondary btn--sm" data-conferir>${icon('refresh', 14)} Conferir de novo</button></div>` +
    `<div class="kpis mt-2"><article class="kpi"><span class="kpi-top">Rodadas</span><strong>${num(r.aplicadas)} de ${num(r.total)}</strong><small>Da 013 em diante</small></article>` +
    `<article class="kpi"><span class="kpi-top">Falta rodar</span><strong>${num(faltam.length)}</strong><small>${faltam.length ? 'Próxima: ' + esc(r.proxima) : 'Banco em dia'}</small></article></div>` +
    (r.fora_de_ordem.length ? `<div class="notice notice--warning mt-2">${icon('alert', 18)}<div>Rodaram depois de uma que está faltando: <span class="mono">${r.fora_de_ordem.map(esc).join(', ')}</span>. Rode as que faltam na ordem do número e leia o cabeçalho de cada arquivo antes (ele diz se depende de outra).</div></div>` : '') +
    (faltam.length
      ? `<h3 class="mt-2">Rode nesta ordem</h3><ol class="mig-lista">${faltam.map(linha).join('')}</ol>` +
        '<p class="muted"><small>Como rodar: Supabase → SQL Editor → New query → cole o SQL → Run. Espere “Success” antes da próxima e depois clique em “Conferir de novo”.</small></p>'
      : `<div class="notice notice--success mt-2">${icon('check', 18)}<div>Todas as migrações já rodaram neste banco.</div></div>`) +
    `<details class="mt-2"><summary>Todas as migrações (${num(r.total)})</summary><div class="table-wrap"><table class="table"><thead><tr><th>Arquivo</th><th>O que libera</th><th>Situação</th><th>Reversão</th></tr></thead><tbody>` +
    r.migracoes.map((m) => `<tr><td class="mono nowrap">${esc(m.arquivo)}</td><td>${esc(m.titulo)}</td><td>${m.aplicada ? badge(m.so_dados ? 'Rodada (só dados)' : 'Rodada', 'success') : badge('Falta rodar', 'warning')}</td>` +
      `<td>${m.reversao ? `<button type="button" class="btn btn--ghost btn--sm" data-reverter="${esc(m.arquivo)}">Ver reversão</button>` : '<span class="muted">—</span>'}</td></tr>`).join('') +
    `</tbody></table></div></details><p class="muted mt-2"><small>Conferido em ${esc(dataHora(r.conferido))}.</small></p></section>`;
  box.querySelector('[data-conferir]').onclick = () => ctx.recarregar();
  box.addEventListener('click', async (ev) => {
    const b = ev.target.closest('[data-copiar],[data-ver],[data-reverter]');
    if (!b) return;
    b.disabled = true;
    try {
      if (b.dataset.copiar) await copiar(ctx, b.dataset.copiar);
      else {
        const reverter = Boolean(b.dataset.reverter), arquivo = b.dataset.ver || b.dataset.reverter;
        const x = await chamar(ctx, { acao: 'sql', arquivo, reverter });
        verSql(ctx, arquivo, reverter, x.sql);
      }
    } catch (e) { ctx.falha(e); } finally { b.disabled = false; }
  });
}
