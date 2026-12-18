// Dados do Dashboard por período: uma chamada só (sc_dashboard, migração 058) ou, sem ela, as chamadas antigas em paralelo.
import { periodoAnterior } from './graficos-calc.mjs';

let semRpc = false;
/** O banco ainda não tem a função (migração pendente)? */
export const funcaoAusente = (e) => e?.status === 404 || e?.code === 'PGRST202' || e?.code === '42883';
export const temChamadaUnica = () => !semRpc;
export const chavePeriodo = (ini, fim, agr) => [ini, fim, agr].join('|');

const lado = (x) => ({ resumo: x.resumo, rel: x.relatorio, ger: x.geral, leads: x.leads, pix: x.pix });

export async function carregarPeriodo(ctx, ini, fim, agr, signal) {
  if (!semRpc) {
    try {
      const r = await ctx.request('/rest/v1/rpc/sc_dashboard', { inicio: ini, fim, agrupamento: agr }, 'POST', { signal });
      return { atual: { ...lado(r.atual), pix: { ...r.atual.pix, ultimos: r.pix_ultimos } }, anterior: lado(r.anterior) };
    } catch (e) {
      if (!funcaoAusente(e)) throw e;
      semRpc = true;
    }
  }
  const [pIni, pFim] = periodoAnterior(ini, fim);
  const [atual, anterior] = await Promise.all([partes(ctx, ini, fim, agr, signal, true), partes(ctx, pIni, pFim, agr, signal, false)]);
  return { atual, anterior };
}

async function partes(ctx, inicio, fim, agrupamento, signal, obrigatorio) {
  const rpc = (nome, dados) => ctx.request('/rest/v1/rpc/' + nome, dados, 'POST', { signal });
  const nulo = () => null;
  const comLeads = ['superadmin', 'store_admin', 'gerente', 'marketing', 'atendimento'].includes(ctx.role);
  const comPix = ['superadmin', 'store_admin', 'gerente', 'financeiro', 'atendimento'].includes(ctx.role);
  const resumo = rpc('sc_painel', { acao: 'resumo', dados: { inicio, fim } });
  const [r, rel, ger, leads, pix] = await Promise.all([
    obrigatorio ? resumo : resumo.catch(nulo),
    rpc('sc_relatorio', { inicio, fim, agrupamento }).catch(nulo),
    rpc('sc_relatorios', { acao: 'geral', dados: { inicio, fim } }).catch(nulo),
    comLeads ? rpc('sc_leads', { acao: 'resumo', dados: { inicio, fim } }).catch(nulo) : null,
    comPix ? ctx.servidor('/api/painel/pix-avulso/resumo?' + new URLSearchParams({ inicio, fim, agrupamento }), undefined, { signal }).catch(nulo) : null,
  ]);
  // Cancelada no meio: as partes que viraram null não podem ser guardadas como se fossem o resultado.
  if (signal?.aborted) throw Object.assign(Error('Busca cancelada.'), { code: 'CANCELADO' });
  return { resumo: r, rel, ger, leads, pix };
}
