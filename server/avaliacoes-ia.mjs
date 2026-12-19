/**
 * IA nas avaliações (Fase 5) — API da Anthropic pelo SDK oficial (@anthropic-ai/sdk).
 *
 * Regra da loja: a IA NUNCA escreve avaliação. Ela só:
 *   - corrige ortografia e pontuação de um texto do cliente, sem mudar o sentido (o painel mostra o antes e o depois);
 *   - lê o print de uma conversa e transcreve o que o cliente escreveu, palavra por palavra (o painel revisa antes de importar);
 *   - sugere uma resposta da LOJA (assinada pela loja, editável antes de publicar);
 *   - resume pontos fortes e reclamações das avaliações aprovadas (uso interno).
 *
 * Variável (só na Vercel): ANTHROPIC_API_KEY. Opcional: ANTHROPIC_MODELO (padrão claude-opus-5-5).
 * Saída sempre em JSON validado (output_config.format), esforço baixo (tarefas curtas) e fallback do servidor ligado
 * (se o modelo recusar por política, a própria API tenta outro modelo na mesma chamada).
 */
import Anthropic from '@anthropic-ai/sdk';
import { site } from './store-config.mjs';

export function avaliacoesIaConfig(env = process.env) {
  if (!env.ANTHROPIC_API_KEY) return null;
  const model = env.ANTHROPIC_MODELO || 'claude-opus-5-5';
  if (!/^claude-[a-z0-9.-]{3,60}$/.test(model)) return { error: 'ANTHROPIC_MODELO inválido' };
  return { apiKey: env.ANTHROPIC_API_KEY, model };
}

export class IaError extends Error {
  constructor(code, status = 502) { super(code); this.code = code; this.status = status; }
}

const SISTEMA = `Você ajuda a equipe da ${site.name}, loja brasileira de kits de material escolar, a cuidar de avaliações de clientes. ` +
  'Regra absoluta: você nunca inventa, completa ou reescreve a opinião de um cliente. Escreva em português do Brasil.';

const objeto = (props) => ({ type: 'object', properties: props, required: Object.keys(props), additionalProperties: false });
const texto = { type: 'string' };
const SCHEMAS = {
  corrigir: objeto({ titulo: texto, comentario: texto }),
  resposta: objeto({ resposta: texto }),
  resumo: objeto({ resumo: texto, pontos_fortes: { type: 'array', items: texto }, reclamacoes: { type: 'array', items: texto } }),
  ler_print: objeto({ mensagens: { type: 'array', items: objeto({ nome: texto, texto, nota: { type: 'integer' } }) }, observacao: texto }),
};

/** Diferença por palavras (para o painel mostrar o antes e o depois). */
export function diferencaPalavras(antes, depois) {
  const a = String(antes).split(/(\s+)/), b = String(depois).split(/(\s+)/);
  const n = a.length, m = b.length;
  if (n * m > 400_000) return [{ tipo: 'removido', texto: antes }, { tipo: 'adicionado', texto: depois }];
  const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = [];
  const push = (tipo, t) => { const u = out.at(-1); if (u?.tipo === tipo) u.texto += t; else out.push({ tipo, texto: t }); };
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { push('igual', a[i]); i++; j++; } else if (L[i + 1][j] >= L[i][j + 1]) push('removido', a[i++]); else push('adicionado', b[j++]);
  }
  while (i < n) push('removido', a[i++]);
  while (j < m) push('adicionado', b[j++]);
  return out;
}

/**
 * Proteção contra "correção" que muda o sentido: a correção só é aceita se as palavras mudarem pouco
 * (ortografia, acento, pontuação). Retorna a fração de palavras alteradas.
 */
export function proporcaoAlterada(antes, depois) {
  const norm = (s) => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
  const a = norm(antes), b = norm(depois);
  if (!a.length) return b.length ? 1 : 0;
  const d = diferencaPalavras(a.join(' '), b.join(' '));
  const mudou = d.filter((x) => x.tipo !== 'igual').reduce((s, x) => s + x.texto.split(/\s+/).filter(Boolean).length, 0);
  return mudou / (a.length + b.length);
}

export function createAvaliacoesIA({ client, model = 'claude-opus-5-5' }) {
  async function pedir(acao, conteudo, maxTokens = 4000) {
    let res;
    try {
      res = await client.beta.messages.create({
        model, max_tokens: maxTokens, system: SISTEMA,
        betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
        output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMAS[acao] } },
        messages: [{ role: 'user', content: conteudo }],
      });
    } catch (e) {
      if (e instanceof Anthropic.AuthenticationError) throw new IaError('chave_invalida', 503);
      if (e instanceof Anthropic.RateLimitError) throw new IaError('limite', 429);
      if (e instanceof Anthropic.BadRequestError) throw new IaError('pedido_invalido', 400);
      if (e instanceof Anthropic.APIError) throw new IaError('api_' + (e.status ?? 'erro'));
      throw new IaError('sem_resposta');
    }
    if (res.stop_reason === 'refusal') throw new IaError('recusado', 422);
    if (res.stop_reason === 'max_tokens') throw new IaError('longo_demais', 422);
    const bloco = res.content.find((b) => b.type === 'text');
    try { return JSON.parse(bloco?.text ?? ''); } catch { throw new IaError('resposta_invalida'); }
  }

  return {
    /** Ortografia e pontuação, sem mudar o sentido. Recusa a correção se mexer demais no texto. */
    async corrigir({ titulo = '', comentario }) {
      const r = await pedir('corrigir', `Corrija apenas ortografia, acentuação, pontuação e letras maiúsculas do título e do comentário abaixo, escritos por um cliente. ` +
        'Não troque palavras por sinônimos, não acrescente nem remova informações, não mude o tom, gírias ou emojis, não deixe o texto "mais bonito". ' +
        'Se não houver erro, devolva igual. Título vazio continua vazio.\n\n' +
        `<titulo>${titulo}</titulo>\n<comentario>${comentario}</comentario>`);
      const novo = { titulo: String(r.titulo ?? '').trim().slice(0, 120), comentario: String(r.comentario ?? '').trim().slice(0, 2000) };
      const alterada = proporcaoAlterada(comentario, novo.comentario);
      if (alterada > 0.35) throw new IaError('mudou_demais', 422);
      return { ...novo, mudou: novo.comentario !== comentario.trim() || novo.titulo !== titulo.trim(),
        diferenca: diferencaPalavras(comentario.trim(), novo.comentario), diferenca_titulo: diferencaPalavras(titulo.trim(), novo.titulo) };
    },
    /** Sugestão de resposta pública da loja (a equipe edita antes de publicar). */
    async resposta({ nota, comentario, nome = '', produto = '' }) {
      const r = await pedir('resposta', `Sugira uma resposta curta (até 400 caracteres), cordial e humana, assinada pela loja, para esta avaliação de ${nota} estrela(s)` +
        `${produto ? ' do produto ' + produto : ''}. Agradeça pelo nome se houver. Em nota baixa, reconheça o problema e convide a falar com o atendimento ` +
        '(WhatsApp ou página de contato), sem prometer reembolso, troca ou prazo. Não invente fatos sobre o pedido.\n\n' +
        `<cliente>${nome}</cliente>\n<avaliacao>${comentario}</avaliacao>`, 1500);
      return { resposta: String(r.resposta ?? '').trim().slice(0, 1000) };
    },
    /** Resumo interno: pontos fortes e reclamações mais citados. */
    async resumo({ produto = '', avaliacoes }) {
      const lista = avaliacoes.slice(0, 200).map((a, i) => `<avaliacao n="${i + 1}" nota="${a.nota}">${String(a.comentario).slice(0, 1200)}</avaliacao>`).join('\n');
      const r = await pedir('resumo', `Resuma para a equipe interna o que os clientes dizem${produto ? ' sobre ' + produto : ''}: até 5 pontos fortes e até 5 reclamações, ` +
        'cada um em uma frase curta e só o que aparece em mais de uma avaliação ou é grave. Resumo geral em até 3 frases. Não cite nomes.\n\n' + lista, 3000);
      return { resumo: String(r.resumo ?? ''), pontos_fortes: (r.pontos_fortes ?? []).slice(0, 5).map(String), reclamacoes: (r.reclamacoes ?? []).slice(0, 5).map(String) };
    },
    /** Lê o print de uma conversa e transcreve as mensagens do cliente como estão (sem corrigir). */
    async lerPrint({ imagem, tipo }) {
      const r = await pedir('ler_print', [
        { type: 'image', source: { type: 'base64', media_type: tipo, data: imagem } },
        { type: 'text', text: 'Este é um print de conversa (WhatsApp, Instagram ou similar) em que clientes falam de chuteiras compradas na loja. ' +
          'Transcreva, exatamente como está escrito (sem corrigir nem resumir), cada depoimento de cliente sobre o produto ou a compra. ' +
          'Ignore mensagens da loja. "nome": o nome ou apelido que aparece no print, ou "" se não houver. "nota": estrelas se o cliente deu nota explícita, senão 0. ' +
          'Em "observacao", diga em uma frase o que não deu para ler, ou "".' },
      ], 4000);
      return { mensagens: (r.mensagens ?? []).slice(0, 50).map((m) => ({ nome: String(m.nome ?? '').slice(0, 60), texto: String(m.texto ?? '').slice(0, 2000),
        nota: Number.isInteger(m.nota) && m.nota >= 1 && m.nota <= 5 ? m.nota : null })).filter((m) => m.texto.trim()), observacao: String(r.observacao ?? '') };
    },
  };
}

export function createAnthropicClient({ apiKey }) {
  return new Anthropic({ apiKey, timeout: 25_000, maxRetries: 1 });
}
