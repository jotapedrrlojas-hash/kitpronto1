/**
 * Marketing → Leads → "Recuperação por e-mail" (migração 059).
 *
 *   POST /api/painel/recuperacao-email { acao, ... }  → painel (token da sessão + perfil ativo em sports.admins)
 *     estado | historico                              contatos com os motivos de exclusão, conexão, limite e envios
 *     previa { assunto, mensagem }                    HTML e texto exatamente como vão no e-mail
 *     teste { assunto, mensagem }                     um e-mail só para o endereço de quem está logado
 *     criar { assunto, mensagem }                     congela o texto de uma campanha
 *     enviar { campanha, emails }                     envia um a um (até LOTE por chamada); o banco confere cada um de novo
 *     descadastrar { email }                          pedido feito por outro canal (WhatsApp, telefone)
 *     registrar_aceite { emails, canal, prova, declaro }  a equipe declara como as pessoas aceitaram (só gerência)
 *     remover_aceite { email }                        desfaz só o que foi registrado pela equipe
 *     conectar | desconectar                          conta do Gmail (só o dono)
 *   GET  /api/gmail/callback                          volta do Google depois da autorização
 *   GET/POST /descadastro/:token                      link do e-mail (página e "um clique" do Gmail)
 *
 * O envio para clientes só funciona com EMAIL_RECUPERACAO_ENVIO=ligado na Vercel. Sem ela, só o teste.
 */
import express from 'express';
import { createHash, randomBytes } from 'node:crypto';
import { rateLimit } from 'express-rate-limit';
import { limitar } from './limite-banco.mjs';
import { esc } from './store-markup.mjs';
import { site } from './store-config.mjs';
import { GMAIL_REMETENTE, ErroGmail, montarMime } from './gmail.mjs';

export const PERFIS_RECUPERACAO = ['superadmin', 'store_admin', 'gerente', 'marketing'];
const PERFIS_CONEXAO = ['superadmin'];
const PERFIS_ACEITE = ['superadmin', 'store_admin', 'gerente'];
/** Aceite declarado pela equipe: fica separado do que a própria pessoa marcou no formulário da loja. */
export const ACEITE_MANUAL = 'equipe';
export const CANAIS_ACEITE = { site: 'Formulário do site', anuncio: 'Formulário de anúncio (TikTok, Instagram, Facebook)', conversa: 'WhatsApp ou outra conversa', presencial: 'Pessoalmente', outro: 'Outro' };
const MAX_ACEITES = 100;
/** Teto próprio em 24 h (o Gmail gratuito bloqueia perto de 500 por dia e a conta também é usada no atendimento). */
export const LIMITE_DIA = 100;
export const LOTE = 5;
const PRAZO_LOTE_MS = 12_000; // a função da Vercel tem 30 s: depois disto não começa outro envio
export const UTM_CAMPANHA = 'recuperacao-email';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const hash = (s) => createHash('sha256').update(s).digest('hex');
const novoToken = () => randomBytes(32).toString('base64url');

export const PADRAO = {
  assunto: '{nome}, sua próxima chuteira está aqui',
  mensagem: 'Oi, {nome}!\n\nVocê deixou seu e-mail na SportsChuteiras para receber novidades. Separamos os modelos de campo, society, futsal e trava mista em um só lugar para você escolher com calma.\n\nFicou em dúvida sobre numeração ou tipo de solado? É só responder este e-mail que a gente ajuda.',
};

const MENSAGENS = {
  GOOGLE_SEM_RESPOSTA: 'O Google não respondeu. Tente de novo em instantes.',
  AUTORIZACAO_EXPIRADA: 'O Gmail não está conectado ou a autorização venceu. O dono da conta precisa conectar o Gmail de novo.',
  CLIENTE_INVALIDO: 'O Google não reconheceu as credenciais. Confira GMAIL_OAUTH_CLIENT_ID e GMAIL_OAUTH_CLIENT_SECRET na Vercel.',
  REDIRECIONAMENTO_DIFERENTE: 'O endereço de retorno não está cadastrado no Google Cloud. Copie o endereço mostrado no painel.',
  GOOGLE_RECUSOU: 'O Google recusou a autorização. Tente conectar de novo.',
  ESCOPO_DIFERENTE: 'A permissão concedida não foi só a de enviar e-mails, então a conexão foi recusada. Conecte de novo e marque a permissão de envio.',
  SEM_TOKEN_DE_ATUALIZACAO: 'O Google não devolveu a autorização permanente. Remova o acesso em myaccount.google.com/permissions e conecte de novo.',
  SEM_RESPOSTA: 'O Gmail não respondeu a tempo: o e-mail pode ter saído. Confira em "Enviados" no Gmail; a loja não envia de novo.',
  LIMITE_DO_GMAIL: 'O Gmail atingiu o limite de envios. Espere até 24 horas.',
  SEM_PERMISSAO: 'O Gmail recusou: confira se a Gmail API está ativada no projeto do Google Cloud e conecte de novo.',
};
export const mensagemErro = (codigo) => MENSAGENS[codigo]
  ?? (/^GMAIL_5/.test(codigo ?? '') ? 'O Gmail teve uma falha: o e-mail pode ter saído. Confira em "Enviados" no Gmail; a loja não envia de novo.' : 'O Gmail recusou este envio.');

/** Primeiro nome, só letras. O campo é livre no site: não deixa entrar link ou texto de terceiros no e-mail. */
export const primeiroNome = (nome) => /^\p{L}[\p{L}'’-]{1,29}$/u.exec(String(nome ?? '').trim().split(/\s+/)[0] ?? '')?.[0] ?? '';
/** Troca {nome}; sem nome, tira também a vírgula ao lado ("Oi, {nome}!" → "Oi!", "{nome}, sua…" → "Sua…"). */
export function personalizar(texto, nome) {
  const n = primeiroNome(nome);
  if (n) return texto.replaceAll('{nome}', () => n);
  return texto.replace(/(^|\n)\{nome\},?[ \t]*(\S?)/g, (_, ini, c) => ini + c.toLocaleUpperCase('pt-BR')).replace(/,?[ \t]*\{nome\}/g, '');
}

/** Valida o que foi digitado no painel. Retorna { assunto, mensagem } ou { erro }. */
export function lerTexto(body = {}) {
  const assunto = String(body.assunto ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  const mensagem = String(body.mensagem ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  if (assunto.length < 3 || assunto.length > 120) return { erro: 'O assunto precisa ter de 3 a 120 caracteres.' };
  if (mensagem.length < 10 || mensagem.length > 4000) return { erro: 'A mensagem precisa ter de 10 a 4.000 caracteres.' };
  const solta = /\{(?!nome\})[^}\n]*\}/.exec(assunto + '\n' + mensagem);
  if (solta) return { erro: `${solta[0].slice(0, 40)} não existe. O único campo automático é {nome}.` };
  return { assunto, mensagem };
}

export function linkCatalogo(origem, conteudo = 'botao') {
  const u = new URL('/catalogo', origem);
  u.search = new URLSearchParams({ utm_source: 'email', utm_medium: 'email', utm_campaign: UTM_CAMPANHA, utm_content: conteudo }).toString();
  return u.toString();
}

/** Monta assunto, texto e HTML. Tudo o que vem do painel ou do lead é escapado. */
export function montarEmail({ assunto, mensagem, nome = '', aceiteEm = null, aceiteManual = false, origem, conteudo, linkDescadastro, teste = false }) {
  const corpo = personalizar(mensagem, nome);
  const catalogo = linkCatalogo(origem, conteudo);
  const data = aceiteEm ? ' em ' + new Date(aceiteEm).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '';
  const motivo = teste ? 'E-mail de teste, enviado só para quem está logado no painel.'
    : aceiteManual ? 'Você recebeu este e-mail porque autorizou receber ofertas da SportsChuteiras por e-mail.'
    : `Você recebeu este e-mail porque autorizou ofertas por e-mail no site da SportsChuteiras${data}.`;
  const cnpj = site.company.cnpj?.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, 'CNPJ $1.$2.$3/$4-$5');
  const empresa = [site.company.legalName, cnpj].filter(Boolean).join(' · ');
  const paragrafos = corpo.split(/\n{2,}/).map((p) => `<p style="margin:0 0 16px;font-size:16px;line-height:1.55;color:#1b2333">${esc(p).replaceAll('\n', '<br>')}</p>`).join('');
  const html = '<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>' +
    '<body style="margin:0;padding:0;background:#f2f5fa"><div style="max-width:560px;margin:0 auto;padding:24px 16px;font-family:Arial,Helvetica,sans-serif">' +
    '<div style="background:#05070d;border-radius:14px 14px 0 0;padding:20px 24px;color:#ffffff;font-size:20px;font-weight:bold">SportsChuteiras<div style="font-size:12px;font-weight:normal;color:#b9c4d8;margin-top:4px">O futebol começa nos seus pés.</div></div>' +
    `<div style="background:#ffffff;border-radius:0 0 14px 14px;padding:24px">${paragrafos}` +
    `<p style="margin:24px 0 8px"><a href="${esc(catalogo)}" style="display:inline-block;background:#086bff;color:#ffffff;text-decoration:none;font-weight:bold;font-size:16px;padding:14px 24px;border-radius:10px">Ver o catálogo</a></p></div>` +
    `<p style="margin:16px 8px 0;font-size:12px;line-height:1.5;color:#5b667a">${esc(motivo)}${empresa ? '<br>' + esc(empresa) : ''}<br>` +
    `<a href="${esc(linkDescadastro)}" style="color:#5b667a">Não quero mais receber e-mails</a></p></div></body></html>`;
  const texto = `${corpo}\n\nVer o catálogo: ${catalogo}\n\n--\n${motivo}${empresa ? '\n' + empresa : ''}\nNão quero mais receber: ${linkDescadastro}\n`;
  return { assunto: personalizar(assunto, nome) || 'SportsChuteiras', texto, html };
}

const codigoBanco = (error) => (/^[A-Z0-9_]{1,40}$/.test(error?.code ?? '') ? error.code : 'SEM_CODIGO');

/** gmail: cliente de gmail.mjs (ou null, com faltam = variáveis ausentes). liberado: envio para clientes ligado. */
export function createRecuperacaoEmail({ db, auth, gmail = null, faltam = [], origem, allowedOrigins = [], painelUrl = null, liberado = false,
  limiteDia = LIMITE_DIA, pausaMs = 1100, porMinuto = 90, log = console.error }) {
  const router = express.Router();
  const base = '/api/painel/recuperacao-email';
  const origins = new Set(allowedOrigins.filter(Boolean));
  const responde = (res, status, mensagem, extra = {}) => res.status(status).json({ ok: status < 300, mensagem, ...extra });
  const auditar = (quem, acao, alvo) => db.query('INSERT INTO sports.admin_audit (actor_id, action, entity_id) VALUES ($1, $2, $3)',
    [quem, 'recuperacao_email.' + acao, alvo]).catch((e) => log('recuperacao_email.auditoria', codigoBanco(e)));

  router.use(base, (req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex', Vary: 'Origin' });
    const origin = req.get('origin');
    if (origin) {
      if (!origins.has(origin)) return responde(res, 403, 'Origem não autorizada.');
      res.set({ 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Max-Age': '600' });
    }
    if (req.method === 'OPTIONS') return res.status(204).end();
    if (req.method !== 'POST') return responde(res, 405, 'Método não aceito.');
    next();
  });
  router.use(base, rateLimit({ windowMs: 60_000, limit: porMinuto, standardHeaders: 'draft-8', legacyHeaders: false,
    handler: (_q, res) => responde(res, 429, 'Muitas requisições. Aguarde um minuto.') }));
  router.use(base, express.json({ limit: '24kb' }));
  router.use(base, async (req, res, next) => {
    try {
      const token = /^Bearer ([\w.-]{8,4000})$/.exec(req.get('authorization') ?? '')?.[1];
      if (!token) return responde(res, 401, 'Entre no painel novamente.');
      const { data, error } = await auth.getUser(token);
      if (error || !UUID.test(data?.user?.id ?? '')) return responde(res, 401, 'Sessão expirada. Entre no painel novamente.');
      const { rows: [a] } = await db.query('SELECT role::text AS role FROM sports.admins WHERE subject_id = $1 AND active', [data.user.id]);
      if (!PERFIS_RECUPERACAO.includes(a?.role)) return responde(res, 403, 'Seu perfil não pode usar a recuperação por e-mail.');
      req.admin = { id: data.user.id, role: a.role, email: String(data.user.email ?? '').toLowerCase() };
      const { rows: [m] } = await db.query("SELECT to_regclass('sports.email_envios') IS NOT NULL AS ok");
      if (!m.ok) return responde(res, 409, 'Rode a migração 059_recuperacao_email.sql no SQL Editor do Supabase para liberar esta tela.');
      next();
    } catch (e) { next(e); }
  });

  const conexao = async () => (await db.query('SELECT token_cifrado, situacao, conectado_em FROM sports.gmail_conexao WHERE singleton')).rows[0] ?? { situacao: 'desconectado' };
  // Só marca a conexão que falhou: não derruba uma reconexão feita no meio do envio.
  const marcarExpirada = async (codigo, cifrado) => {
    if (codigo === 'AUTORIZACAO_EXPIRADA') await db.query("UPDATE sports.gmail_conexao SET situacao = 'expirado' WHERE singleton AND token_cifrado = $1", [cifrado]);
  };
  /** Token de acesso só para esta requisição (não fica guardado). */
  async function abrirGmail() {
    const { token_cifrado: cifrado, situacao } = await conexao();
    if (!gmail || !cifrado || situacao !== 'conectado') throw new ErroGmail('AUTORIZACAO_EXPIRADA', { parar: true });
    try { return { cifrado, acesso: await gmail.acesso(gmail.decifrar(cifrado)) }; }
    catch (e) { await marcarExpirada(e.codigo, cifrado); throw e; }
  }

  /** Reserva no banco, envia e registra o resultado. Devolve { email, situacao, motivo?, codigo?, parar? }. */
  async function enviarUm({ tipo, campanha = null, email, assunto, mensagem, quem, sessao }) {
    const token = novoToken();
    const { rows: [{ r }] } = await db.query('SELECT sports.email_reservar($1, $2, $3, $4, $5, $6) AS r', [tipo, campanha, email, hash(token), quem, limiteDia]);
    if (!r.id) return { email, situacao: 'pulado', motivo: r.motivo, parar: r.motivo === 'limite_dia' };
    let fim;
    try {
      // Aceite declarado pela equipe: o rodapé não pode dizer que foi marcado no site, nem a data do registro.
      const { rows: [a] } = await db.query('SELECT origem FROM sports.email_aceites WHERE email = $1 ORDER BY aceito_em DESC, id DESC LIMIT 1', [email]);
      const link = `${origem}/descadastro/${token}`;
      const m = montarEmail({ assunto, mensagem, nome: r.nome, aceiteEm: r.aceite_em, aceiteManual: a?.origem === ACEITE_MANUAL, origem, conteudo: campanha ? campanha.slice(0, 8) : 'teste', linkDescadastro: link, teste: tipo === 'teste' });
      const mime = montarMime({ ...m, assunto: (tipo === 'teste' ? '[Teste] ' : '') + m.assunto, para: email, linkDescadastro: link });
      fim = { situacao: 'enviado', gmailId: await gmail.enviar(sessao.acesso, mime) };
    } catch (e) {
      fim = e instanceof ErroGmail ? { situacao: e.resultado, codigo: e.codigo, parar: e.parar } : { situacao: 'falhou', codigo: 'ERRO_INTERNO', parar: true };
      log('recuperacao_email.envio', fim.codigo);
    }
    // Se este registro falhar, a linha continua "enviando" e, por segurança, o contato não recebe de novo.
    await db.query('UPDATE sports.email_envios SET situacao = $2, codigo = $3, gmail_id = $4, concluido_em = now() WHERE id = $1',
      [r.id, fim.situacao, fim.codigo ?? null, fim.gmailId ?? null]).catch((e) => { fim.parar = true; log('recuperacao_email.registro', codigoBanco(e)); });
    await marcarExpirada(fim.codigo, sessao.cifrado);
    return { email, situacao: fim.situacao, codigo: fim.codigo, parar: fim.parar };
  }

  const acoes = {
    async estado(req, res) {
      const c = await conexao();
      const { rows: contatos } = await db.query(`SELECT email, nome, origem, criado_em, aceite_em, aceite_origem, aceite_pagina, aceite_texto, motivos
        FROM sports.email_contatos() ORDER BY cardinality(motivos) = 0 DESC, aceite_em DESC NULLS LAST, criado_em DESC`);
      const { rows: [u] } = await db.query("SELECT count(*)::int AS n FROM sports.email_envios WHERE situacao <> 'falhou' AND criado_em > now() - interval '24 hours'");
      const motivos = {};
      for (const x of contatos) for (const m of x.motivos) motivos[m] = (motivos[m] ?? 0) + 1;
      const dono = PERFIS_CONEXAO.includes(req.admin.role);
      responde(res, 200, '', { remetente: GMAIL_REMETENTE, meu_email: req.admin.email, liberado, lote: LOTE, limite: { dia: limiteDia, usados: u.n },
        conexao: { faltam, situacao: gmail ? c.situacao : 'sem_chaves', conectado_em: c.conectado_em ?? null, pode: dono, redirecionamento: dono ? `${origem}/api/gmail/callback` : null },
        aceite: { pode: PERFIS_ACEITE.includes(req.admin.role), canais: CANAIS_ACEITE, lote: MAX_ACEITES, origem: ACEITE_MANUAL },
        padrao: PADRAO, total: contatos.length, elegiveis: contatos.filter((x) => !x.motivos.length).length, motivos, contatos: contatos.slice(0, 2000) });
    },
    async historico(_req, res) {
      // "enviando" há mais de 5 min: a função caiu no meio; trata como incerto (não reenvia).
      const { rows } = await db.query(`SELECT e.id, e.tipo, e.email, e.codigo, e.criado_em, c.assunto, e.campanha_id,
          CASE WHEN e.situacao = 'enviando' AND e.criado_em < now() - interval '5 minutes' THEN 'incerto' ELSE e.situacao END AS situacao,
          EXISTS (SELECT 1 FROM sports.email_descadastros d WHERE d.email = e.email) AS descadastrado
        FROM sports.email_envios e LEFT JOIN sports.email_campanhas c ON c.id = e.campanha_id ORDER BY e.criado_em DESC LIMIT 300`);
      responde(res, 200, '', { envios: rows.map((e) => ({ ...e, explicacao: e.codigo ? mensagemErro(e.codigo) : null })) });
    },
    async previa(req, res) {
      const t = lerTexto(req.body);
      if (t.erro) return responde(res, 400, t.erro);
      responde(res, 200, '', montarEmail({ ...t, nome: req.body.sem_nome === true ? '' : 'Ana', aceiteEm: new Date(), origem, conteudo: 'previa', linkDescadastro: origem + '/descadastro/previa' }));
    },
    async teste(req, res) {
      const t = lerTexto(req.body);
      if (t.erro) return responde(res, 400, t.erro);
      if (!req.admin.email) return responde(res, 400, 'Sua conta do painel não tem e-mail.');
      // O destino é sempre o e-mail da sessão: qualquer endereço enviado no corpo é ignorado.
      const r = await enviarUm({ tipo: 'teste', email: req.admin.email, ...t, quem: req.admin.id, sessao: await abrirGmail() });
      await auditar(req.admin.id, 'teste', r.situacao);
      if (r.situacao === 'enviado') return responde(res, 200, 'Teste enviado para ' + req.admin.email + '.');
      return responde(res, r.motivo ? 429 : 502, r.motivo ? `Limite de ${limiteDia} e-mails em 24 horas atingido.` : mensagemErro(r.codigo));
    },
    async criar(req, res) {
      const t = lerTexto(req.body);
      if (t.erro) return responde(res, 400, t.erro);
      if (!liberado) return responde(res, 403, 'O envio para clientes está desligado. Cadastre EMAIL_RECUPERACAO_ENVIO=ligado na Vercel quando quiser liberar.');
      const { rows: [c] } = await db.query('INSERT INTO sports.email_campanhas (assunto, mensagem, criado_por) VALUES ($1, $2, $3) RETURNING id', [t.assunto, t.mensagem, req.admin.id]);
      await auditar(req.admin.id, 'criar', c.id);
      responde(res, 201, '', { campanha: c.id });
    },
    async enviar(req, res) {
      const inicio = Date.now();
      if (!liberado) return responde(res, 403, 'O envio para clientes está desligado.');
      const { campanha, emails } = req.body;
      if (typeof campanha !== 'string' || !UUID.test(campanha) || !Array.isArray(emails) || !emails.length || emails.length > LOTE
        || !emails.every((e) => typeof e === 'string' && e.length <= 254)) return responde(res, 400, 'Envio inválido.');
      const { rows: [c] } = await db.query('SELECT assunto, mensagem FROM sports.email_campanhas WHERE id = $1 AND criado_por = $2', [campanha, req.admin.id]);
      if (!c) return responde(res, 404, 'Campanha não encontrada.');
      const fila = [...new Set(emails.map((e) => e.trim().toLowerCase()))];
      const sessao = await abrirGmail();
      const resultados = [];
      let parar = null;
      while (fila.length && !parar && Date.now() - inicio < PRAZO_LOTE_MS) {
        const r = await enviarUm({ tipo: 'campanha', campanha, email: fila.shift(), ...c, quem: req.admin.id, sessao });
        if (r.parar) parar = r.motivo === 'limite_dia' ? `Limite de ${limiteDia} e-mails em 24 horas atingido. Continue amanhã.` : mensagemErro(r.codigo);
        resultados.push({ email: r.email, situacao: r.situacao, motivo: r.motivo, codigo: r.codigo });
        // Ritmo abaixo do limite por minuto da API (100 unidades por envio, 6.000 por minuto).
        if (r.situacao !== 'pulado') await new Promise((ok) => setTimeout(ok, pausaMs));
      }
      await auditar(req.admin.id, 'enviar', `${campanha}:${resultados.filter((r) => r.situacao === 'enviado').length}`);
      responde(res, 200, '', { resultados, restantes: fila, parar });
    },
    async descadastrar(req, res) {
      const email = String(req.body.email ?? '').trim().toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 254) return responde(res, 400, 'Confira o e-mail informado.');
      await db.query("INSERT INTO sports.email_descadastros (email, origem) VALUES ($1, 'painel') ON CONFLICT (email) DO NOTHING", [email]);
      await auditar(req.admin.id, 'descadastrar', null);
      responde(res, 200, 'Descadastrado. Esse e-mail não recebe mais nada por aqui.');
    },
    async registrar_aceite(req, res) {
      if (!PERFIS_ACEITE.includes(req.admin.role)) return responde(res, 403, 'Só a gerência registra o aceite.');
      const { emails, canal, declaro } = req.body;
      const prova = String(req.body.prova ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
      if (!Array.isArray(emails) || !emails.length || emails.length > MAX_ACEITES || !emails.every((e) => typeof e === 'string' && e.length <= 254)) return responde(res, 400, 'Selecione os contatos.');
      if (typeof canal !== 'string' || !Object.hasOwn(CANAIS_ACEITE, canal)) return responde(res, 400, 'Escolha onde as pessoas aceitaram.');
      if (prova.length < 10 || prova.length > 300) return responde(res, 400, 'Explique como elas aceitaram (de 10 a 300 caracteres).');
      if (declaro !== true) return responde(res, 400, 'Confirme que essas pessoas aceitaram receber ofertas por e-mail.');
      // Só quem está sem aceite: nunca sobrepõe o formulário da loja, e o descadastro continua valendo.
      const { rows } = await db.query(`INSERT INTO sports.email_aceites (email, lead_id, origem, texto)
        SELECT c.email, c.lead_id, $2, $3 FROM sports.email_contatos() c WHERE c.email = ANY($1::text[]) AND 'sem_aceite' = ANY(c.motivos) RETURNING id`,
      [[...new Set(emails.map((e) => e.trim().toLowerCase()))], ACEITE_MANUAL, `${CANAIS_ACEITE[canal]}: ${prova}`]);
      await auditar(req.admin.id, 'registrar_aceite', `${canal}:${rows.length}`);
      responde(res, 200, `Aceite registrado para ${rows.length} contato(s).`, { registrados: rows.length });
    },
    async remover_aceite(req, res) {
      if (!PERFIS_ACEITE.includes(req.admin.role)) return responde(res, 403, 'Só a gerência remove o aceite.');
      const email = String(req.body.email ?? '').trim().toLowerCase();
      const { rows } = await db.query('DELETE FROM sports.email_aceites WHERE email = $1 AND origem = $2 RETURNING id', [email, ACEITE_MANUAL]);
      if (!rows.length) return responde(res, 404, 'Esse contato não tem aceite registrado pela equipe.');
      await auditar(req.admin.id, 'remover_aceite', null);
      responde(res, 200, 'Aceite removido. O contato não recebe mais e-mails por aqui.');
    },
    async conectar(req, res) {
      if (!PERFIS_CONEXAO.includes(req.admin.role)) return responde(res, 403, 'Só o dono da conta conecta o Gmail.');
      if (!gmail) return responde(res, 409, 'Cadastre na Vercel: ' + faltam.join(' e ') + '.');
      const estado = novoToken();
      await db.query(`INSERT INTO sports.gmail_conexao (singleton, estado_hash, estado_expira, estado_por) VALUES (true, $1, now() + interval '10 minutes', $2)
        ON CONFLICT (singleton) DO UPDATE SET estado_hash = excluded.estado_hash, estado_expira = excluded.estado_expira, estado_por = excluded.estado_por`, [hash(estado), req.admin.id]);
      responde(res, 200, '', { url: gmail.urlAutorizacao(estado) });
    },
    async desconectar(req, res) {
      if (!PERFIS_CONEXAO.includes(req.admin.role)) return responde(res, 403, 'Só o dono da conta desconecta o Gmail.');
      const c = await conexao();
      let revogado = false;
      if (gmail && c.token_cifrado) { try { revogado = await gmail.revogar(gmail.decifrar(c.token_cifrado)); } catch { /* chave trocada: só apaga daqui */ } }
      await db.query("UPDATE sports.gmail_conexao SET token_cifrado = NULL, situacao = 'desconectado', conectado_em = NULL, estado_hash = NULL WHERE singleton");
      await auditar(req.admin.id, 'desconectar', null);
      responde(res, 200, revogado ? 'Gmail desconectado.' : 'Desconectado da loja. Confira também em myaccount.google.com/permissions.');
    },
  };
  router.post(base, async (req, res, next) => {
    const nome = req.body?.acao;
    if (typeof nome !== 'string' || !Object.hasOwn(acoes, nome)) return responde(res, 400, 'Ação inválida.');
    try { await acoes[nome](req, res); } catch (e) {
      if (e instanceof ErroGmail) return responde(res, 502, mensagemErro(e.codigo));
      next(e);
    }
  });
  router.use(base, (error, _req, res, _next) => {
    if (error?.type?.startsWith('entity.')) return responde(res, 400, 'Dados inválidos.');
    log('recuperacao_email', codigoBanco(error));
    responde(res, 500, 'Não foi possível concluir agora. Tente de novo.');
  });

  // Volta do Google. O "state" vale uma vez, por 10 minutos, e só é criado por um dono logado no painel.
  function pagina(res, status, titulo, texto) {
    res.status(status).set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" });
    res.type('html').send(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(titulo)}</title></head>` +
      `<body><h1>${esc(titulo)}</h1><p>${esc(texto)}</p>${painelUrl ? `<p><a href="${esc(painelUrl)}">Voltar ao painel</a></p>` : ''}</body></html>`);
  }
  const callbackLimite = limitar('gmail-callback', { windowMs: 60_000, limit: 20, standardHeaders: false, legacyHeaders: false,
    handler: (_q, res) => pagina(res, 429, 'Muitas tentativas', 'Aguarde um minuto.') });
  router.get('/api/gmail/callback', callbackLimite, async (req, res) => {
    const { state, code, error } = req.query;
    try {
      if (!gmail || typeof state !== 'string' || !TOKEN.test(state)) return pagina(res, 400, 'Link inválido', 'Abra o painel e clique em Conectar Gmail.');
      const { rows: [c] } = await db.query(`UPDATE sports.gmail_conexao SET estado_hash = NULL WHERE singleton AND estado_hash = $1 AND estado_expira > now()
        AND EXISTS (SELECT 1 FROM sports.admins a WHERE a.subject_id = estado_por AND a.active AND a.role = 'superadmin') RETURNING estado_por`, [hash(state)]);
      if (!c) return pagina(res, 400, 'Link vencido', 'Volte ao painel e clique em Conectar Gmail de novo.');
      if (error || typeof code !== 'string' || !code || code.length > 2000) return pagina(res, 400, 'Gmail não conectado', 'A autorização foi cancelada. Nada mudou.');
      const refresh = await gmail.trocarCodigo(code);
      await db.query("UPDATE sports.gmail_conexao SET token_cifrado = $1, situacao = 'conectado', conectado_em = now(), conectado_por = $2 WHERE singleton", [gmail.cifrar(refresh), c.estado_por]);
      await auditar(c.estado_por, 'conectar', null);
      return pagina(res, 200, 'Gmail conectado', `Volte ao painel, envie um teste para você e confira se o remetente é ${GMAIL_REMETENTE}.`);
    } catch (e) {
      log('recuperacao_email.callback', e instanceof ErroGmail ? e.codigo : codigoBanco(e));
      return pagina(res, 502, 'Gmail não conectado', e instanceof ErroGmail ? mensagemErro(e.codigo) : 'Não foi possível concluir agora. Tente de novo pelo painel.');
    }
  });
  return router;
}

/**
 * Página de descadastro (na loja, com o visual da loja). O GET só mostra o botão: antivírus e leitores que abrem links
 * sozinhos não descadastram ninguém. O POST vale para o botão e para o "Cancelar inscrição" do Gmail (RFC 8058).
 */
export function createDescadastro({ db, render, log = console.error }) {
  const router = express.Router();
  function mostrar(res, status, corpo) {
    res.set('X-Robots-Tag', 'noindex');
    render(res, { title: 'Descadastro de e-mails', description: 'Pare de receber e-mails da SportsChuteiras.',
      body: `<article class="wrap block page"><h1 class="page-title">DESCADASTRO DE E-MAILS</h1><div class="tracking-shell" aria-live="polite">${corpo}</div></article>` }, status);
  }
  const invalido = (res) => mostrar(res, 404, '<p>Este link não é válido. Abra o link direto do e-mail que você recebeu ou fale com o atendimento.</p>');
  const limite = limitar('descadastro', { windowMs: 60_000, limit: 120, standardHeaders: false, legacyHeaders: false,
    handler: (_q, res) => mostrar(res, 429, '<p>Muitas tentativas. Aguarde um minuto e tente de novo.</p>') });
  router.get('/descadastro/:token', limite, (req, res) => {
    if (!TOKEN.test(req.params.token)) return invalido(res);
    mostrar(res, 200, `<form class="tracking-form" method="post" action="/descadastro/${esc(req.params.token)}"><p>Confirme para não receber mais e-mails de ofertas da SportsChuteiras. Os avisos dos seus pedidos continuam normalmente.</p><button class="button button--primary">Não quero mais receber</button></form>`);
  });
  router.post('/descadastro/:token', limite, express.urlencoded({ extended: false, limit: '2kb', parameterLimit: 5 }), async (req, res) => {
    if (!TOKEN.test(req.params.token)) return invalido(res);
    try {
      const { rows: [{ r }] } = await db.query('SELECT sports.email_descadastrar($1, $2) AS r', [hash(req.params.token), req.body?.['List-Unsubscribe'] === 'One-Click' ? 'um_clique' : 'link']);
      if (r === 'invalido') return invalido(res);
      mostrar(res, 200, r === 'teste' ? '<p>Este link veio de um e-mail de teste: nada foi alterado. Nos e-mails de verdade, o cliente é descadastrado aqui.</p>'
        : '<p><b>Pronto.</b> Você não vai mais receber e-mails de ofertas da SportsChuteiras.</p>');
    } catch (e) {
      log('descadastro', codigoBanco(e));
      mostrar(res, 500, '<p>Não foi possível concluir agora. Tente de novo em instantes.</p>');
    }
  });
  return router;
}
