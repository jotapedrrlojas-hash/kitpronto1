// Recuperação por e-mail (Marketing → Leads, migração 059): quem pode receber, por que os outros ficam de fora, texto com
// prévia, teste para o próprio usuário, envio manual um a um e histórico. O Gmail e os segredos ficam só no servidor da loja.
import { esc, icon, num, badge, cabecalho, carregando, campo, confirmar, empty, dataHora, painelLateral } from './ui.js';

const API = '/api/painel/recuperacao-email';
const chamar = (ctx, acao, dados = {}) => ctx.chamarLoja(API, { acao, ...dados });

export const MOTIVOS = {
  sem_aceite: ['Sem aceite registrado', 'warning'], descadastrado: ['Descadastrado', 'danger'], ja_comprou: ['Já comprou', 'success'],
  descartado: ['Lead descartado', 'neutral'], email_invalido: ['E-mail inválido', 'danger'], ja_recebeu: ['Recebeu há menos de 30 dias', 'info'],
  nao_encontrado: ['Contato não encontrado', 'neutral'], limite_dia: ['Limite de 24 horas', 'warning'],
};
const SITUACOES = { enviado: ['Enviado', 'success'], falhou: ['Falhou', 'danger'], incerto: ['Conferir no Gmail', 'warning'], enviando: ['Enviando', 'info'] };
const ORIGENS = { rodape: 'Rodapé', home: 'Página inicial', produto: 'Página de produto', catalogo: 'Catálogo', popup: 'Pop-up (WhatsApp)', site: 'Site', formulario: 'Formulário importado',
  instagram: 'Instagram (importado)', tiktok: 'TikTok (importado)', meta: 'Facebook/Meta (importado)', evento: 'Evento (importado)', importado: 'Importado', equipe: 'Registrado pela equipe' };
const selo = (mapa, k) => badge(...(mapa[k] || [k, 'neutral']));
const MAX_LINHAS = 200;

/**
 * Desenha o HTML real do e-mail. O painel bloqueia style="" (política de segurança), então só as tags conhecidas são
 * recriadas e o estilo entra por propriedade. Os links não abrem.
 */
function desenharEmail(alvo, html) {
  const copiar = (de, para) => {
    for (const n of de.childNodes) {
      if (n.nodeType === Node.TEXT_NODE) para.append(n.textContent);
      if (n.nodeType !== Node.ELEMENT_NODE || !['DIV', 'P', 'A', 'BR'].includes(n.tagName)) continue;
      const e = document.createElement(n.tagName === 'A' ? 'span' : n.tagName.toLowerCase());
      e.style.cssText = n.getAttribute('data-estilo') || '';
      if (n.tagName === 'A') e.title = n.getAttribute('href') || '';
      copiar(n, e);
      para.append(e);
    }
  };
  alvo.replaceChildren();
  copiar(new DOMParser().parseFromString(html.replaceAll(' style="', ' data-estilo="'), 'text/html').body, alvo);
}

export async function recuperacaoEmail(box, ctx) {
  const titulo = cabecalho('Recuperação por e-mail', 'Chame de volta quem autorizou receber ofertas por e-mail e ainda não comprou. Cada pessoa recebe um e-mail só dela, com link para sair.');
  let d, h;
  try { [d, h] = await Promise.all([chamar(ctx, 'estado'), chamar(ctx, 'historico')]); } catch (e) {
    if (!ctx.ativo()) return;
    box.innerHTML = titulo + `<div class="notice notice--warning">${icon('alert', 18)}<div>${esc(e.message)}</div></div>`;
    return;
  }
  if (!ctx.ativo()) return;

  d.aceite ??= { pode: false, origem: 'equipe' }; // loja ainda na versão anterior durante a publicação
  const conectado = d.conexao.situacao === 'conectado';
  const contatos = new Map(d.contatos.map((c) => [c.email, c]));
  const podem = d.contatos.filter((c) => !c.motivos.length).map((c) => c.email);
  const marcados = new Set();
  const aRegistrar = new Set(); // contatos sem aceite escolhidos para registrar (só no filtro "Sem aceite")
  let origemFiltro = '';
  let filtro = 'podem', busca = '', enviando = false, parar = false;
  const livres = Math.max(0, d.limite.dia - d.limite.usados);

  const avisoConexao = () => {
    const c = d.conexao;
    if (c.situacao === 'conectado') {
      return `<div class="notice notice--success">${icon('check', 18)}<div><b>Gmail conectado</b> em ${esc(dataHora(c.conectado_em))}. Os e-mails saem de ${esc(d.remetente)}; a loja só tem permissão para enviar, não lê a caixa de entrada.` +
        (c.pode ? '<div class="row"><button type="button" class="btn btn--ghost btn--sm" data-desconectar>Desconectar</button></div>' : '') + '</div></div>';
    }
    const texto = c.situacao === 'sem_chaves' ? `Falta cadastrar na Vercel: <span class="mono">${esc(c.faltam.join(', '))}</span>. Depois publique a loja de novo.`
      : c.situacao === 'expirado' ? 'A autorização do Gmail venceu ou foi removida. Conecte de novo para enviar.' : `Entre com <b>${esc(d.remetente)}</b> e autorize só o envio.`;
    return `<div class="notice notice--warning">${icon('alert', 18)}<div><b>Gmail não conectado.</b> ${texto} Você já pode escrever e ver a prévia.` +
      (c.pode ? `<br><small>Endereço de retorno para o Google Cloud: <span class="mono recup-quebra">${esc(c.redirecionamento)}</span></small>` : '<br><small>Só o dono da conta conecta o Gmail.</small>') +
      (c.pode && c.situacao !== 'sem_chaves' ? '<div class="row"><button type="button" class="btn btn--primary btn--sm" data-conectar>Conectar Gmail</button></div>' : '') + '</div></div>';
  };
  const kpi = (t, v, s, tom = '') => `<article class="kpi${tom ? ' kpi--' + tom : ''}"><span class="kpi-top">${esc(t)}</span><strong>${num(v)}</strong><small class="muted">${esc(s)}</small></article>`;
  const m = d.motivos;

  box.innerHTML = titulo + avisoConexao() +
    (m.sem_aceite ? `<div class="notice mt-2">${icon('info', 18)}<div><b>${num(m.sem_aceite)} contato(s) sem aceite de e-mail.</b> Lista importada (CSV do TikTok, planilha) e pop-up do WhatsApp não provam que a pessoa aceitou receber e-mail. O aceite é gravado sozinho quando ela envia o formulário “Receba ofertas” da loja com o e-mail.${d.aceite.pode ? ' Se elas já aceitaram por outro caminho, registre como foi.<div class="row"><button type="button" class="btn btn--secondary btn--sm" data-ir-aceite>Registrar aceite</button></div>' : ''}</div></div>` : '') +
    '<section class="kpis mt-2">' + kpi('Podem receber', d.elegiveis, `de ${num(d.total)} contato(s) com e-mail`, d.elegiveis ? 'green' : '') + kpi('Sem aceite', m.sem_aceite || 0, 'não recebem', m.sem_aceite ? 'amber' : '') +
      kpi('Já compraram', m.ja_comprou || 0, 'mesmo e-mail ou celular') + kpi('Descadastrados', m.descadastrado || 0, 'pediram para sair') +
      kpi('Envios em 24 horas', d.limite.usados, `limite de ${num(d.limite.dia)}, com os testes`) + '</section>' +
    '<div class="oferta-aba mt-3"><section class="card"><div class="card-head"><div><h2>Mensagem</h2><p>O botão “Ver o catálogo” e o link de descadastro entram sozinhos.</p></div></div><form class="card-body form" data-texto>' +
      campo('Assunto', `<input name="assunto" maxlength="120" value="${esc(d.padrao.assunto)}">`) +
      campo('Mensagem', `<textarea name="mensagem" maxlength="4000" rows="11">${esc(d.padrao.mensagem)}</textarea>`, 'Use {nome} para o primeiro nome. Quem não informou o nome recebe o texto sem ele. Linha em branco separa parágrafos.') +
      `<div class="oferta-aba__acoes"><button type="button" class="btn btn--secondary" data-teste ${conectado ? '' : 'disabled'}>Enviar teste para mim</button><small class="field-help">Vai só para ${esc(d.meu_email || 'o seu e-mail')}.</small></div></form></section>` +
      '<section class="card"><div class="card-head"><div><h2>Prévia</h2><p>Igual ao e-mail que sai.</p></div><label class="check"><input type="checkbox" data-sem-nome> Sem nome</label></div><div class="card-body"><p class="recup-assunto" data-assunto></p><div class="recup-email" data-email aria-live="polite"></div></div></section></div>' +
    `<section class="card mt-3"><div class="card-head"><div><h2>Destinatários</h2><p data-selecao></p></div><div class="page-actions"><button type="button" class="btn btn--primary" data-enviar disabled>Enviar</button><button type="button" class="btn btn--secondary" data-parar hidden>Parar</button></div></div>` +
      (d.liberado ? '' : `<div class="card-body"><div class="notice">${icon('info', 18)}<div>O envio para clientes está <b>desligado</b>. Para liberar, cadastre <span class="mono">EMAIL_RECUPERACAO_ENVIO=ligado</span> na Vercel e publique a loja de novo. O teste para você já funciona com o Gmail conectado.</div></div></div>`) +
      '<div class="card-body recup-progresso" data-progresso role="status" hidden></div>' +
      `<div class="toolbar"><div class="chips" role="group" aria-label="Filtro" data-filtros></div><label class="search">${icon('search', 18)}<input type="search" data-busca maxlength="100" placeholder="Buscar nome ou e-mail" aria-label="Buscar contatos"></label></div><div class="toolbar" data-aceite-barra hidden></div><div data-lista></div></section>` +
    `<section class="card mt-3"><div class="card-head"><div><h2>Histórico</h2><p>Últimos ${num(h.envios.length)} envio(s). “Enviado” quer dizer que o Gmail aceitou; se o endereço não existir, o aviso chega na caixa do Gmail.</p></div></div>` +
      (h.envios.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Quando</th><th>Para</th><th>Assunto</th><th>Situação</th></tr></thead><tbody>${h.envios.map((e) => `<tr><td>${esc(dataHora(e.criado_em))}</td><td class="recup-quebra">${esc(e.email || 'Contato apagado')}</td>` +
        `<td>${e.tipo === 'teste' ? badge('Teste', 'plain') : esc(e.assunto)}</td><td>${selo(SITUACOES, e.situacao)}${e.descadastrado ? ' ' + badge('Descadastrou', 'neutral') : ''}${e.explicacao ? `<br><small class="muted">${esc(e.explicacao)}</small>` : ''}</td></tr>`).join('')}</tbody></table></div>`
        : `<div class="card-body">${empty({ icone: 'history', titulo: 'Nenhum envio ainda', texto: 'Testes e envios aparecem aqui, inclusive os que falharem.' })}</div>`) + '</section>' +
    `<section class="card mt-3"><div class="card-head"><div><h2>Descadastrar um e-mail</h2><p>Para quem pediu para sair pelo WhatsApp ou por telefone. Vale para sempre.</p></div></div><form class="toolbar" data-sair><label class="search">${icon('close', 18)}<input type="email" name="email" required maxlength="254" placeholder="cliente@email.com" aria-label="E-mail para descadastrar"></label><button class="btn btn--secondary">Descadastrar</button></form></section>`;

  const $ = (s) => box.querySelector(s);
  const form = $('[data-texto]');
  const texto = () => ({ assunto: form.assunto.value, mensagem: form.mensagem.value });
  const original = JSON.stringify(texto());
  ctx.sujo = () => enviando || JSON.stringify(texto()) !== original;

  /* Prévia: montada pelo servidor, com o mesmo código do envio. Só a última resposta vale. */
  let pedido = 0, espera;
  const previa = async () => {
    const n = ++pedido;
    try {
      const p = await chamar(ctx, 'previa', { ...texto(), sem_nome: $('[data-sem-nome]').checked });
      if (n !== pedido || !ctx.ativo()) return;
      $('[data-assunto]').textContent = p.assunto;
      desenharEmail($('[data-email]'), p.html);
    } catch (e) {
      if (n !== pedido || !ctx.ativo()) return;
      $('[data-assunto]').textContent = '';
      $('[data-email]').textContent = e.message;
    }
  };
  form.oninput = () => { clearTimeout(espera); espera = setTimeout(previa, 500); };
  form.onsubmit = (e) => e.preventDefault();
  $('[data-sem-nome]').onchange = previa;
  previa();

  /* Lista */
  const filtros = [['podem', 'Podem receber', d.elegiveis], ...Object.keys(MOTIVOS).filter((k) => m[k]).map((k) => [k, MOTIVOS[k][0], m[k]]), ['todos', 'Todos', d.total]];
  const filtrados = () => d.contatos.filter((c) => (filtro === 'todos' || (filtro === 'podem' ? !c.motivos.length : c.motivos.includes(filtro)))
    && (filtro !== 'sem_aceite' || !origemFiltro || c.origem === origemFiltro)
    && (!busca || `${c.nome || ''} ${c.email}`.toLocaleLowerCase('pt-BR').includes(busca)));
  const resumo = () => {
    const n = marcados.size;
    $('[data-selecao]').textContent = `${num(n)} selecionado(s). Ainda cabem ${num(livres)} envio(s) nestas 24 horas.`;
    const b = $('[data-enviar]');
    b.disabled = enviando || !n || !conectado || !d.liberado || n > livres;
    b.textContent = n ? `Enviar para ${num(n)}` : 'Enviar';
  };
  const registrando = () => d.aceite.pode && filtro === 'sem_aceite';
  const resumoAceite = () => {
    const b = $('[data-registrar]');
    if (!b) return;
    b.disabled = !aRegistrar.size;
    b.textContent = aRegistrar.size ? `Registrar aceite de ${num(aRegistrar.size)}` : 'Registrar aceite';
  };
  const barraAceite = () => {
    const barra = $('[data-aceite-barra]');
    barra.hidden = !registrando();
    if (barra.hidden) return;
    const origens = [...new Set(d.contatos.filter((c) => c.motivos.includes('sem_aceite')).map((c) => c.origem || ''))].filter(Boolean).sort();
    barra.innerHTML = `<select class="select" data-origem aria-label="De onde veio o contato"><option value="">Todas as origens</option>${origens.map((o) => `<option value="${esc(o)}" ${o === origemFiltro ? 'selected' : ''}>${esc(ORIGENS[o] || o)}</option>`).join('')}</select>` +
      '<button type="button" class="btn btn--primary" data-registrar disabled>Registrar aceite</button><small class="field-help">Marque na lista quem já aceitou receber ofertas por e-mail.</small>';
    $('[data-origem]').onchange = (e) => { origemFiltro = e.target.value; aRegistrar.clear(); desenhar(); };
    $('[data-registrar]').onclick = abrirAceite;
  };
  const desenhar = () => {
    barraAceite();
    $('[data-filtros]').innerHTML = filtros.map(([k, t, n]) => `<button type="button" class="chip" data-f="${k}" aria-pressed="${k === filtro}">${esc(t)} <span class="n">${num(n)}</span></button>`).join('');
    for (const b of box.querySelectorAll('[data-f]')) b.onclick = () => { filtro = b.dataset.f; aRegistrar.clear(); desenhar(); };
    const todos = filtrados();
    const lista = todos.slice(0, MAX_LINHAS);
    // No filtro "Sem aceite" a seleção serve para registrar o aceite; nos demais, para enviar.
    const selecao = registrando() ? aRegistrar : marcados;
    const liberadoPara = (c) => (registrando() ? true : !c.motivos.length);
    const enviaveis = todos.filter(liberadoPara).map((c) => c.email);
    $('[data-lista]').innerHTML = lista.length ? `<div class="table-wrap"><table class="table"><thead><tr><th><input type="checkbox" data-todos aria-label="Selecionar todos deste filtro" ${enviaveis.length ? '' : 'disabled'}></th><th>Contato</th><th>Aceite de e-mail</th><th>Situação</th></tr></thead><tbody>${lista.map((c) =>
      `<tr><td><input type="checkbox" data-email-sel="${esc(c.email)}" aria-label="Selecionar ${esc(c.email)}" ${liberadoPara(c) ? '' : 'disabled'} ${selecao.has(c.email) ? 'checked' : ''}></td>` +
      `<td class="cell-first"><b>${esc(c.nome || 'Sem nome')}</b><br><small class="muted recup-quebra">${esc(c.email)}</small></td>` +
      `<td>${c.aceite_em ? `${esc(dataHora(c.aceite_em))}<br><small class="muted">${esc(ORIGENS[c.aceite_origem] || c.aceite_origem)}${c.aceite_pagina ? ' · <span class="mono recup-quebra">' + esc(c.aceite_pagina.slice(0, 40)) + '</span>' : ''}</small><details class="recup-prova"><summary>${c.aceite_origem === d.aceite.origem ? 'Como aceitou' : 'Texto aceito'}</summary>${esc(c.aceite_texto)}</details>${c.aceite_origem === d.aceite.origem && d.aceite.pode ? `<button type="button" class="btn btn--ghost btn--sm" data-remover-aceite="${esc(c.email)}">Remover aceite</button>` : ''}`
        : `<small class="muted">Não registrado · ${esc(ORIGENS[c.origem] || c.origem || '')}</small>`}</td>` +
      `<td><div class="recup-selos">${c.motivos.length ? c.motivos.map((k) => selo(MOTIVOS, k)).join(' ') : badge('Pode receber', 'success')}</div></td></tr>`).join('')}</tbody></table></div>` +
      (todos.length > lista.length ? `<p class="field-help recup-mais">Mostrando ${num(lista.length)} de ${num(todos.length)}. Use a busca para achar os demais.</p>` : '')
      : `<div class="card-body">${empty({ icone: 'users', titulo: busca || filtro !== 'podem' ? 'Nenhum contato com esse filtro' : 'Ninguém pode receber ainda', texto: filtro === 'podem' && !busca ? 'Entram aqui os contatos que enviarem o formulário “Receba ofertas” da loja com o e-mail a partir de agora.' : '' })}</div>`;
    const todosMarcados = $('[data-todos]');
    if (todosMarcados) {
      todosMarcados.checked = enviaveis.length > 0 && enviaveis.every((e) => selecao.has(e));
      todosMarcados.onchange = () => { for (const e of enviaveis) if (todosMarcados.checked) selecao.add(e); else selecao.delete(e); desenhar(); };
    }
    for (const i of box.querySelectorAll('[data-email-sel]')) i.onchange = () => { if (i.checked) selecao.add(i.dataset.emailSel); else selecao.delete(i.dataset.emailSel); resumo(); resumoAceite(); };
    for (const b of box.querySelectorAll('[data-remover-aceite]')) b.onclick = async () => {
      if (!(await confirmar({ titulo: 'Remover o aceite?', texto: `${b.dataset.removerAceite} deixa de receber e-mails até ter um aceite de novo.`, ok: 'Remover' }))) return;
      carregando(b, async () => { try { ctx.aviso((await chamar(ctx, 'remover_aceite', { email: b.dataset.removerAceite })).mensagem); ctx.sujo = null; ctx.recarregar(); } catch (e) { ctx.falha(e); } });
    };
    resumo(); resumoAceite();
  };
  /** A equipe declara como as pessoas aceitaram; o registro guarda quem, quando e a explicação. */
  function abrirAceite() {
    const emails = [...aRegistrar];
    const popup = emails.filter((e) => contatos.get(e)?.origem === 'popup').length;
    const p = painelLateral({ titulo: `Registrar aceite de ${num(emails.length)} contato(s)`, modal: true, largura: 'md', corpo: '<form class="form" data-form-aceite>' +
      (popup ? `<div class="notice notice--warning">${icon('alert', 18)}<div>${num(popup)} veio/vieram do pop-up, que autoriza só o <b>WhatsApp</b>. Registre só se também aceitaram por e-mail.</div></div>` : '') +
      campo('Onde elas aceitaram?', `<select class="select" name="canal" required><option value="">Escolha</option>${Object.entries(d.aceite.canais).map(([k, t]) => `<option value="${esc(k)}">${esc(t)}</option>`).join('')}</select>`) +
      campo('Como foi o aceite?', '<textarea name="prova" required minlength="10" maxlength="300" rows="3"></textarea>', 'Copie o texto que elas aceitaram ou diga onde está a prova (print, formulário, conversa).') +
      '<label class="check"><input type="checkbox" name="declaro" required> <span>Confirmo que essas pessoas aceitaram receber ofertas por e-mail.</span></label>' +
      '<p class="field-help">Quem já comprou, foi descartado ou se descadastrou continua sem receber.</p>' +
      '<div class="modal-actions"><button class="btn btn--primary">Registrar aceite</button></div></form>' });
    const f = p.el.querySelector('[data-form-aceite]');
    f.onsubmit = (e) => {
      e.preventDefault();
      const dados = { canal: f.canal.value, prova: f.prova.value, declaro: f.declaro.checked };
      carregando(e.submitter, async () => {
        let n = 0;
        try {
          for (let i = 0; i < emails.length; i += d.aceite.lote) n += (await chamar(ctx, 'registrar_aceite', { ...dados, emails: emails.slice(i, i + d.aceite.lote) })).registrados;
        } catch (erro) {
          ctx.falha(erro);
          if (!n) return;
        }
        p.fechar(true);
        ctx.aviso(`Aceite registrado para ${num(n)} contato(s).`, 'success');
        ctx.sujo = null;
        ctx.recarregar();
      });
    };
  }
  const irAceite = $('[data-ir-aceite]');
  if (irAceite) irAceite.onclick = () => { filtro = 'sem_aceite'; desenhar(); $('[data-aceite-barra]').scrollIntoView({ block: 'center' }); };
  $('[data-busca]').oninput = (e) => { busca = e.target.value.trim().toLocaleLowerCase('pt-BR'); desenhar(); };
  desenhar();

  /* Teste, conexão e descadastro manual */
  const acao = (seletor, fn) => { const b = $(seletor); if (b) b.onclick = () => carregando(b, async () => { try { await fn(); } catch (e) { ctx.falha(e); } }); };
  acao('[data-teste]', async () => { ctx.aviso((await chamar(ctx, 'teste', texto())).mensagem); });
  acao('[data-conectar]', async () => {
    const { url } = await chamar(ctx, 'conectar');
    ctx.sujo = null;
    location.assign(url);
  });
  acao('[data-desconectar]', async () => {
    if (!(await confirmar({ titulo: 'Desconectar o Gmail?', texto: 'Nenhum e-mail sai até alguém conectar de novo. O histórico continua.', ok: 'Desconectar', perigo: true }))) return;
    ctx.aviso((await chamar(ctx, 'desconectar')).mensagem);
    ctx.recarregar();
  });
  $('[data-sair]').onsubmit = async (e) => {
    e.preventDefault();
    const email = e.target.email.value.trim();
    if (!(await confirmar({ titulo: 'Descadastrar este e-mail?', texto: `${email} não recebe mais e-mails por aqui. Não dá para desfazer pelo painel.`, ok: 'Descadastrar' }))) return;
    carregando(e.submitter, async () => { try { ctx.aviso((await chamar(ctx, 'descadastrar', { email })).mensagem); ctx.sujo = null; ctx.recarregar(); } catch (err) { ctx.falha(err); } });
  };

  /* Envio: lotes pequenos, um destinatário por e-mail; o servidor confere cada um de novo antes de enviar. */
  $('[data-parar]').onclick = () => { parar = true; $('[data-parar]').disabled = true; };
  $('[data-enviar]').onclick = async () => {
    const fila = podem.filter((e) => marcados.has(e) && contatos.has(e));
    if (!fila.length || enviando) return;
    if (!(await confirmar({ titulo: `Enviar para ${num(fila.length)} pessoa(s)?`, texto: `Assunto: “${form.assunto.value.trim()}”. Os e-mails saem de ${d.remetente} e não dá para cancelar depois de enviados.`, ok: 'Enviar agora' }))) return;
    const total = fila.length;
    const conta = { enviado: 0, falhou: 0, incerto: 0, pulado: 0 };
    const progresso = $('[data-progresso]');
    const mostrar = (fim = '') => {
      const feitos = Object.values(conta).reduce((a, b) => a + b, 0);
      progresso.hidden = false;
      progresso.innerHTML = `<b>${num(feitos)} de ${num(total)}</b> · ${num(conta.enviado)} enviado(s)` + (conta.falhou ? ` · ${num(conta.falhou)} com falha` : '') + (conta.incerto ? ` · ${num(conta.incerto)} para conferir no Gmail` : '') +
        (conta.pulado ? ` · ${num(conta.pulado)} não podia(m) mais receber` : '') + (fim ? `<br>${esc(fim)}` : '<br><small class="muted">Não feche esta tela.</small>');
    };
    enviando = true; parar = false;
    resumo(); mostrar();
    for (const c of form.elements) c.disabled = true;
    $('[data-parar]').hidden = false;
    let fim = 'Envio concluído.';
    try {
      const { campanha } = await chamar(ctx, 'criar', texto());
      while (fila.length && !parar) {
        const r = await chamar(ctx, 'enviar', { campanha, emails: fila.splice(0, d.lote) });
        for (const x of r.resultados) conta[x.situacao] += 1;
        fila.unshift(...r.restantes);
        if (r.parar) { fim = r.parar; break; }
        mostrar();
      }
      if (parar) fim = 'Envio parado. Quem falta pode receber depois.';
    } catch (e) {
      fim = `${e.message} Parte pode ter sido enviada: confira o histórico. Ninguém recebe duas vezes.`;
    }
    enviando = false;
    if (!ctx.ativo()) return;
    mostrar(fim);
    $('[data-parar]').hidden = true;
    ctx.sujo = null;
    ctx.aviso(`${num(conta.enviado)} e-mail(s) enviado(s).`, conta.enviado ? 'success' : 'info');
    $('[data-enviar]').hidden = true;
    progresso.insertAdjacentHTML('beforeend', '<div class="row mt-2"><button type="button" class="btn btn--secondary btn--sm" data-atualizar>Atualizar lista e histórico</button></div>');
    $('[data-atualizar]').onclick = () => ctx.recarregar();
  };
}
