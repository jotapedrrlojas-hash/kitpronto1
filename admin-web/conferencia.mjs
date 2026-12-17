// Conferência da importação (Fase 8, migração 054). Sem dependências do navegador: usado pelo painel e pelos testes.
// * situacaoParecido: o que fazer com uma pasta que lembra um produto já cadastrado.
// * avisosPublicacao: o que conferir antes de publicar (capa, categoria, solado, estoque padrão não conferido).

const sem = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Departamento que o nome indica, ou null quando o nome não diz (aí vale a categoria escolhida). */
export function departamentoDoNome(nome) {
  const t = sem(nome).trim();
  if (/^bola\b/.test(t)) return 'bolas';
  if (/^luvas?\b/.test(t)) return 'acessorios-luva';
  if (/^(camisa|camiseta|uniforme)\b/.test(t)) return 'camisas';
  if (/^(bolsa|mala|mochila|sacola|porta[- ]chuteiras?)\b/.test(t)) return 'bolsas';
  if (/^(garrafa|squeeze|cantil|coqueteleira)\b/.test(t)) return 'garrafas';
  if (/^(chuteira|tenis de futsal)\b/.test(t)) return 'chuteiras';
  return null;
}

/** Solado que o nome indica pela sigla ou palavra (IC, TF, SG, FG…), ou null quando o nome não diz. */
export function soladoDoNome(nome) {
  const n = String(nome ?? '');
  if (/\b(ic|in|futsal|indoor)\b/i.test(n)) return 'futsal';
  if (/\b(tf|turf|society)\b/i.test(n)) return 'society';
  if (/\bsg\b|trava[\s-]+mista/i.test(n)) return 'trava-mista';
  if (/\b(fg|mg|ag|campo)\b/i.test(n)) return 'campo';
  return null;
}

/** Solado que o atributo "Tipo de trava" indica, ou null. */
export function soladoDoAtributo(texto) {
  const t = sem(texto);
  if (!t) return null;
  if (/mist|alumin|metal|rosca/.test(t)) return 'trava-mista';
  if (/\blis[ao]\b|indoor|futsal|quadra/.test(t)) return 'futsal';
  if (/society|turf|sintetic|grama artificial|cravinhos?|pequen/.test(t)) return 'society';
  if (/\bcampo\b|grama natural|\bfg\b/.test(t)) return 'campo';
  return null;
}

const NOME_SOLADO = { campo: 'Campo', society: 'Society', futsal: 'Futsal', 'trava-mista': 'Trava mista' };
const SOLADOS = new Set(Object.keys(NOME_SOLADO));

/**
 * Avisos antes de publicar. info: uma linha de sc_importar_conferencia('checar').
 * Devolve [{ chave, texto }] — nada impede a publicação; o lojista decide.
 */
export function avisosPublicacao(info) {
  if (!info) return [];
  const avisos = [];
  if (!info.capa) avisos.push({ chave: 'capa', texto: 'Sem foto de capa: o produto aparece sem imagem na loja.' });
  const dep = departamentoDoNome(info.nome);
  const ehLuva = info.categoria === 'luvas-goleiro';
  const depReal = ehLuva ? 'acessorios-luva' : info.departamento;
  if (dep && dep !== depReal && !(dep === 'chuteiras' && info.categoria === 'infantil')) {
    avisos.push({ chave: 'categoria', texto: `Categoria "${info.categoria_nome}" não combina com o nome do produto. Confira a categoria.` });
  }
  if (info.departamento === 'chuteiras' && SOLADOS.has(info.categoria)) {
    const pelo = soladoDoNome(info.nome), attr = soladoDoAtributo(info.tipo_trava);
    if (pelo && pelo !== info.categoria) avisos.push({ chave: 'solado', texto: `O nome indica solado ${NOME_SOLADO[pelo]}, mas a categoria é ${NOME_SOLADO[info.categoria]}.` });
    else if (attr && attr !== info.categoria) avisos.push({ chave: 'solado', texto: `O tipo de trava ("${info.tipo_trava}") indica ${NOME_SOLADO[attr]}, mas a categoria é ${NOME_SOLADO[info.categoria]}.` });
  }
  if (info.estoque_conferido === false) {
    avisos.push({ chave: 'estoque', texto: `Numerações e estoque ilimitado criados pela importação (${info.numeracoes} tamanho${info.numeracoes === 1 ? '' : 's'}) ainda não conferidos. Confira em "Numerações e preços" quais tamanhos você tem de verdade.` });
  }
  return avisos;
}

/** Resumo de avisos de vários produtos: "2 sem capa, 1 com estoque não conferido". */
export function resumoAvisos(lista) {
  const n = { capa: 0, categoria: 0, solado: 0, estoque: 0 };
  for (const info of lista) for (const a of avisosPublicacao(info)) n[a.chave]++;
  const partes = [n.capa && `${n.capa} sem capa`, n.categoria && `${n.categoria} com categoria a conferir`, n.solado && `${n.solado} com solado a conferir`, n.estoque && `${n.estoque} com estoque não conferido`];
  return partes.filter(Boolean).join(', ');
}

/**
 * Pasta x produtos parecidos (sc_importar_conferencia('parecidos')).
 * 'duplicado': mesmo endereço, ou mesmo nome e mesma cor — provavelmente já cadastrado (sai desmarcado).
 * 'outra_cor': mesmo nome, outra cor — vira mais uma cor do mesmo modelo (segue marcado).
 * null: nada parecido.
 */
export function situacaoParecido(candidatos = []) {
  const dup = candidatos.find((c) => c.exato) ?? candidatos.find((c) => c.mesma_cor);
  if (dup) return { tipo: 'duplicado', alvo: dup };
  if (candidatos.length) return { tipo: 'outra_cor', alvo: candidatos[0] };
  return null;
}

/** Quantas fotos novas cabem no produto existente (limite de 16). */
export const vagasFotos = (alvo, max = 16) => Math.max(0, max - Number(alvo?.total_fotos ?? 0));
