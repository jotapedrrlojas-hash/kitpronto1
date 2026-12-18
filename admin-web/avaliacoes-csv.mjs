// Importação de avaliações reais por planilha (CSV). Sem dependências: roda no painel e nos testes.
// Colunas (cabeçalho obrigatório, em qualquer ordem): produto; nome; nota; comentario; titulo; data; canal.
// Separador ";" (Excel em português) ou ",". Aspas duplas para textos com separador ou quebra de linha.

export const CANAIS = { whatsapp: 'WhatsApp', instagram: 'Instagram', marketplace: 'Marketplace', email: 'E-mail', loja: 'Loja física', outro: 'Outro' };
const APELIDOS = { produto: 'produto', slug: 'produto', identificador: 'produto', nome: 'nome', cliente: 'nome', nota: 'nota', estrelas: 'nota',
  comentario: 'comentario', comentário: 'comentario', texto: 'comentario', avaliacao: 'comentario', avaliação: 'comentario', titulo: 'titulo', título: 'titulo',
  data: 'data', canal: 'canal', origem: 'canal' };
const CANAL_APELIDOS = { 'e-mail': 'email', email: 'email', 'whats': 'whatsapp', 'whatsapp': 'whatsapp', 'zap': 'whatsapp', 'insta': 'instagram', 'instagram': 'instagram',
  'marketplace': 'marketplace', 'mercado livre': 'marketplace', 'shopee': 'marketplace', 'loja': 'loja', 'loja física': 'loja', 'loja fisica': 'loja', 'outro': 'outro' };

export function lerCsv(texto) {
  const t = String(texto ?? '').replace(/^﻿/, '');
  const primeira = t.split(/\r?\n/, 1)[0] ?? '';
  const sep = (primeira.match(/;/g) || []).length >= (primeira.match(/,/g) || []).length ? ';' : ',';
  const linhas = []; let linha = [], campo = '', aspas = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (aspas) {
      if (c === '"' && t[i + 1] === '"') { campo += '"'; i++; } else if (c === '"') aspas = false; else campo += c;
    } else if (c === '"' && campo === '') aspas = true;
    else if (c === sep) { linha.push(campo); campo = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && t[i + 1] === '\n') i++;
      linha.push(campo); campo = '';
      if (linha.some((v) => v.trim())) linhas.push(linha);
      linha = [];
    } else campo += c;
  }
  linha.push(campo);
  if (linha.some((v) => v.trim())) linhas.push(linha);
  return linhas;
}

const dataIso = (v) => {
  const s = String(v ?? '').trim();
  if (!s) return '';
  let m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  return m ? s : null;
};

/** Valida as linhas e devolve os itens no formato de sc_avaliacao_extra('importar'). Erros citam a linha da planilha. */
export function avaliacoesDoCsv(texto, { hoje = new Date().toISOString().slice(0, 10) } = {}) {
  const linhas = lerCsv(texto);
  if (!linhas.length) return { itens: [], erros: ['A planilha está vazia.'] };
  const cab = linhas[0].map((c) => APELIDOS[c.trim().toLowerCase()] ?? null);
  const faltam = ['produto', 'nome', 'nota', 'comentario'].filter((c) => !cab.includes(c));
  if (faltam.length) return { itens: [], erros: ['Faltam colunas no cabeçalho: ' + faltam.join(', ') + '.'] };
  const itens = [], erros = [];
  linhas.slice(1).forEach((l, i) => {
    const n = i + 2, o = {};
    cab.forEach((c, j) => { if (c) o[c] = String(l[j] ?? '').trim(); });
    const e = [];
    const produto = o.produto.toLowerCase();
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(produto)) e.push('produto deve ser o identificador (ex.: chuteira-x-campo)');
    const nota = Number(String(o.nota).replace(',', '.'));
    if (!Number.isInteger(nota) || nota < 1 || nota > 5) e.push('nota de 1 a 5');
    if (o.nome.length < 2 || o.nome.length > 60) e.push('nome de 2 a 60 caracteres');
    if (o.comentario.length < 10 || o.comentario.length > 2000) e.push('comentário de 10 a 2000 caracteres');
    const data = dataIso(o.data);
    if (data === null) e.push('data em DD/MM/AAAA');
    else if (data && data > hoje) e.push('data no futuro');
    let canal = '';
    if (o.canal) { canal = CANAL_APELIDOS[o.canal.toLowerCase()] ?? null; if (!canal) e.push('canal inválido (WhatsApp, Instagram, Marketplace, E-mail, Loja ou Outro)'); }
    if (e.length) erros.push(`Linha ${n}: ${e.join('; ')}.`);
    else itens.push({ produto, nome: o.nome, nota, comentario: o.comentario, titulo: (o.titulo ?? '').slice(0, 120), data, canal });
  });
  if (itens.length > 300) erros.push('Máximo de 300 avaliações por arquivo. Divida a planilha.');
  return { itens, erros };
}

export const MODELO_CSV = '﻿produto;nome;nota;comentario;titulo;data;canal\r\n' +
  'identificador-do-produto;Nome do cliente;5;"Texto exatamente como o cliente escreveu";;01/12/2026;WhatsApp\r\n';
