// Integrações e Campanhas (UTM) — migração 023 (sc_marketing).
// Integrações: status real informado pelo servidor da loja + IDs dos pixels (Meta, TikTok, Google) salvos aqui.
// Campanhas: links prontos para Meta Ads e TikTok Ads e resultado por campanha (visitas, pedidos pagos e receita).
import { esc, icon, brl, num, badge, cabecalho, painelLateral, carregando, campo, dataHora, empty, confirmar } from './ui.js';
import { escolherProdutos } from './seletor-produtos.js';
import { resumoLeads } from './leads.js';
import { loja, nome } from './conexao.js';

const call = (ctx, acao, dados = {}) => ctx.request('/rest/v1/rpc/sc_marketing', { acao, dados });
const semMigracao = `<div class="notice notice--warning">${icon('alert', 18)}<div>Rode a migração <span class="mono">023_marketing_integracoes.sql</span> no SQL Editor do Supabase para liberar esta tela.</div></div>`;
const ESTADO = { ligado: ['Ligado', 'success'], desligado: ['Desligado', 'neutral'], atencao: ['Atenção', 'warning'] };

/* ================================================================== INTEGRAÇÕES */
const PIXELS = [
  ['meta', 'Pixel da Meta (Facebook e Instagram Ads)', '123456789012345', 'Gerenciador de Eventos da Meta → Fontes de dados → seu pixel → copie o ID (só números).'],
  ['tiktok', 'Pixel do TikTok Ads', 'C4ABCDEF12345678', 'TikTok Ads Manager → Ferramentas → Eventos → Eventos da web → seu pixel → copie o ID.'],
  ['ga4', 'Google Analytics 4 (opcional)', 'G-ABC123XYZ', 'Google Analytics → Administrador → Fluxos de dados → seu site → ID de métricas (começa com G-).'],
];

export async function integracoes(box, ctx) {
  let d;
  try { d = await call(ctx, 'integracoes'); } catch (err) {
    if (!ctx.ativo()) return;
    box.innerHTML = cabecalho('Integrações', 'Serviços conectados à loja.') + semMigracao;
    return;
  }
  if (!ctx.ativo()) return;
  const itens = d.status?.itens ?? [];
  const pixelItem = (id) => itens.find((i) => i.id === id);
  // Pixel: variável do servidor tem prioridade; senão vale o ID salvo aqui.
  const estadoPixel = (id) => {
    const s = pixelItem(id);
    if (s?.origem === 'env') return { estado: 'ligado', detalhe: 'Definido na variável de ambiente do servidor (tem prioridade sobre o painel).', valor: s.valor, fixo: true };
    if (d.pixels[id]) return { estado: 'ligado', detalhe: 'Salvo no painel. A loja usa este ID em até 1 minuto.', valor: d.pixels[id] };
    return { estado: 'desligado', detalhe: s?.detalhe || 'Não configurado.' };
  };
  const linha = (nome, estado, detalhe, valor = '') => `<li class="integ"><span class="integ-nome"><b>${esc(nome)}</b><small>${esc(detalhe)}</small>${valor ? `<small class="mono">${esc(valor)}</small>` : ''}</span>${badge(...ESTADO[estado] ?? ['—', 'neutral'])}</li>`;
  const grupos = [...new Set(itens.map((i) => i.grupo))];

  box.innerHTML = cabecalho('Integrações', 'Situação real dos serviços da loja, informada pelo servidor. Chaves e senhas ficam só no servidor (Vercel) e nunca aparecem aqui.') +
    (d.reportado ? `<p class="muted"><small>Status informado pela loja em ${esc(dataHora(d.reportado))}. Ele é atualizado sempre que a loja é publicada ou reiniciada.</small></p>`
      : `<div class="notice notice--warning">${icon('alert', 18)}<div>A loja ainda não informou o status. Ele aparece depois da próxima publicação na Vercel (com a migração 023 já aplicada).</div></div>`) +
    '<div class="grid-2 mt-2"><div class="stack">' +
    // Pixels (editáveis)
    `<section class="card"><div class="card-head"><div><h2>Anúncios: pixels</h2><p>Com o pixel, a Meta e o TikTok recebem visualização de produto, carrinho, início de checkout e compra paga — e os anúncios otimizam para vendas.</p></div></div>` +
    `<form class="card-body form" data-pixels><ul class="integ-lista">${PIXELS.map(([id, nome]) => { const e = estadoPixel(id); return linha(nome, e.estado, e.detalhe, e.valor); }).join('')}</ul>` +
    PIXELS.map(([id, nome, ex, ajuda]) => { const e = estadoPixel(id); return campo(esc(nome), `<input name="${id}" value="${esc(d.pixels[id])}" placeholder="${esc(ex)}" autocomplete="off" class="mono"${e.fixo ? ' disabled' : ''}>`, esc(e.fixo ? 'Para trocar, altere a variável de ambiente na Vercel.' : ajuda)); }).join('') +
    `<div class="notice">${icon('info', 18)}<div>Os pixels só carregam para quem aceita a medição no aviso de cookies (LGPD). A compra é enviada uma vez por pedido, apenas quando o pagamento é confirmado.</div></div>` +
    `<div class="row"><button class="btn btn--primary">${icon('check', 16)} Salvar pixels</button></div></form></section>` +
    '</div><div class="stack">' +
    grupos.filter((g) => g !== 'Anúncios e medição').map((g) => `<section class="card"><div class="card-head"><div><h2>${esc(g)}</h2></div></div><div class="card-body"><ul class="integ-lista">` +
      itens.filter((i) => i.grupo === g).map((i) => linha(i.nome, i.estado, i.detalhe, i.valor)).join('') + '</ul></div></section>').join('') +
    `<section class="card"><div class="card-head"><div><h2>Medição</h2></div></div><div class="card-body"><ul class="integ-lista">` +
      itens.filter((i) => i.grupo === 'Anúncios e medição' && !PIXELS.some(([id]) => id === i.id)).map((i) => linha(i.nome, i.estado, i.detalhe, i.valor)).join('') + '</ul>' +
      `<p class="mt-2"><a href="#/campanhas">${icon('megaphone', 16)} Ver resultados por campanha</a></p></div></section>` +
    '</div></div>' +
    '<div class="mt-2" data-whatsapp></div>' +
    `<div class="notice mt-2">${icon('info', 18)}<div>Pagamentos, frete, rastreio e dados da empresa dependem de chaves secretas e são configurados nas variáveis de ambiente da Vercel. Depois de alterar uma variável, publique a loja de novo para o status atualizar aqui.</div></div>`;

  confirmacaoWhatsapp(box.querySelector('[data-whatsapp]'), ctx);
  const f = box.querySelector('[data-pixels]');
  f.onsubmit = (e) => { e.preventDefault(); carregando(f.querySelector('.btn--primary'), async () => {
    const v = Object.fromEntries(new FormData(f));
    try { await call(ctx, 'salvar_pixels', { meta: v.meta ?? d.pixels.meta, tiktok: v.tiktok ?? d.pixels.tiktok, ga4: v.ga4 ?? d.pixels.ga4 }); ctx.aviso('Pixels salvos. A loja passa a usá-los em até 1 minuto.'); ctx.recarregar(); }
    catch (err) { ctx.falha(err); }
  }); };
}

/* ================================================================== CONFIRMAÇÃO PELO WHATSAPP (migração 036) */
// Texto sugerido para cadastrar na Meta (categoria Utilidade, idioma Português (BR)). As variáveis são fixas:
// {{1}} primeiro nome, {{2}} número do pedido, {{3}} valor total.
export const MODELO_SUGERIDO = `Olá, {{1}}! Recebemos o pagamento do seu pedido #{{2}} no valor de {{3}}. ✅ Agora vamos separar e enviar o seu kit. Você acompanha a entrega em ${(loja || '').replace(/^https?:\/\//, '') || 'nosso site'}/rastrear-pedido. Obrigado por comprar na ${nome}!`;
const ESTADO_ENVIO = { sent: ['Enviada', 'success'], failed: ['Falhou', 'danger'], skipped: ['Não enviada', 'neutral'], pending: ['Enviando', 'warning'] };
const MOTIVO = {
  meta_132001: 'Modelo não existe nesse idioma ou ainda não foi aprovado pela Meta.',
  meta_132000: 'O modelo não tem exatamente 3 variáveis ({{1}}, {{2}} e {{3}}).',
  meta_131026: 'O número do cliente não tem WhatsApp.',
  meta_190: 'Token da Meta inválido ou expirado (troque na Vercel).',
  telefone_invalido: 'Celular do pedido incompleto.',
  sem_resposta: 'A Meta não respondeu a tempo.',
};

async function confirmacaoWhatsapp(alvo, ctx) {
  if (!alvo || !['superadmin', 'store_admin', 'gerente'].includes(ctx.role)) return;
  let w;
  try { w = await ctx.request('/rest/v1/rpc/sc_whatsapp_confirmacao', { acao: 'ver', dados: {} }); }
  catch { alvo.innerHTML = `<div class="notice notice--warning">${icon('alert', 18)}<div>Para ligar a confirmação de pagamento pelo WhatsApp, rode a migração <span class="mono">036_pedido_manual_whatsapp.sql</span> no SQL Editor do Supabase.</div></div>`; return; }
  if (!ctx.ativo()) return;
  const servidor = w.servidor?.estado === 'ligado';
  alvo.innerHTML = `<section class="card"><div class="card-head"><div><h2>${icon('whatsapp', 18)} Confirmação de pagamento pelo WhatsApp</h2><p>Assim que o pagamento do pedido é confirmado no site, o cliente recebe uma mensagem automática no WhatsApp (API oficial da Meta). Pedidos manuais não recebem.</p></div>${badge(...(w.ligado && servidor ? ['Ligada', 'success'] : w.ligado ? ['Falta configurar', 'warning'] : ['Desligada', 'neutral']))}</div>` +
    '<form class="card-body form" data-whats-form>' +
    (servidor ? '' : `<div class="notice notice--warning">${icon('alert', 18)}<div><b>Falta conectar a conta da Meta.</b> ${esc(w.servidor?.detalhe || 'Cadastre WHATSAPP_CLOUD_TOKEN e WHATSAPP_PHONE_NUMBER_ID nas variáveis da Vercel e publique a loja de novo.')}</div></div>`) +
    `<label class="check"><input type="checkbox" name="ligado"${w.ligado ? ' checked' : ''}> Enviar a confirmação automática</label>` +
    '<div class="form-grid">' +
    campo('Nome do modelo aprovado na Meta', `<input class="input mono" name="modelo" maxlength="512" placeholder="pagamento_confirmado" value="${esc(w.modelo)}" autocomplete="off">`, 'Exatamente como aparece no WhatsApp Manager (minúsculas e _).') +
    campo('Idioma do modelo', `<input class="input mono" name="idioma" maxlength="6" value="${esc(w.idioma || 'pt_BR')}">`, 'Português (BR) = pt_BR.') + '</div>' +
    `<details class="mt-1"><summary>Texto sugerido para criar o modelo na Meta</summary><p class="muted"><small>WhatsApp Manager → Modelos de mensagem → Criar modelo → categoria <b>Utilidade</b>, idioma <b>Português (BR)</b>. Cole o texto abaixo (as 3 variáveis precisam ficar nessa ordem) e aguarde a aprovação.</small></p><pre class="mono pre-wrap" data-modelo-texto>${esc(MODELO_SUGERIDO)}</pre><button type="button" class="btn btn--ghost btn--sm" data-copiar>${icon('copy', 15)} Copiar texto</button><p class="muted"><small>{{1}} = primeiro nome · {{2}} = número do pedido · {{3}} = valor total. Exemplo: “Olá, Ana! Recebemos o pagamento do seu pedido #1042 no valor de R$ 299,90…”.</small></p></details>` +
    `<div class="row"><button class="btn btn--primary">${icon('check', 16)} Salvar</button></div></form>` +
    (w.envios.length ? '<div class="card-body"><h3>Últimos envios</h3><ul class="integ-lista">' + w.envios.map((e) => { const [t, tom] = ESTADO_ENVIO[e.estado] || [e.estado, 'neutral']; return `<li class="integ"><span class="integ-nome"><b>Pedido #${esc(e.numero)}</b><small>${esc(dataHora(e.quando))}${e.motivo ? ' · ' + esc(MOTIVO[e.motivo] || e.motivo) : ''}</small></span>${badge(t, tom)}</li>`; }).join('') + '</ul></div>' : '') +
    '</section>';
  const copiar = alvo.querySelector('[data-copiar]');
  if (copiar) copiar.onclick = () => navigator.clipboard?.writeText(MODELO_SUGERIDO).then(() => ctx.aviso('Texto copiado.'), () => ctx.falha(new Error('Não foi possível copiar. Selecione o texto e copie.')));
  const f = alvo.querySelector('[data-whats-form]');
  f.onsubmit = (e) => { e.preventDefault(); carregando(f.querySelector('.btn--primary'), async () => {
    try {
      await ctx.request('/rest/v1/rpc/sc_whatsapp_confirmacao', { acao: 'salvar', dados: { ligado: f.ligado.checked, modelo: f.modelo.value.trim(), idioma: f.idioma.value.trim() } });
      ctx.aviso(f.ligado.checked ? (servidor ? 'Confirmação pelo WhatsApp ligada.' : 'Salvo. A mensagem começa a sair quando a conta da Meta estiver conectada na Vercel.') : 'Confirmação pelo WhatsApp desligada.');
      confirmacaoWhatsapp(alvo, ctx);
    } catch (err) { ctx.falha(err); }
  }); };
}

/* ================================================================== CAMPANHAS (UTM) */
const PLATAFORMAS = {
  meta: { nome: 'Meta Ads', sub: 'Facebook e Instagram', source: 'meta', medium: 'cpc' },
  tiktok: { nome: 'TikTok Ads', sub: 'Anúncios no TikTok', source: 'tiktok', medium: 'cpc' },
  google: { nome: 'Google Ads', sub: 'Pesquisa e Shopping', source: 'google', medium: 'cpc' },
  instagram: { nome: 'Instagram orgânico', sub: 'Bio, stories e posts', source: 'instagram', medium: 'social' },
  whatsapp: { nome: 'WhatsApp', sub: 'Listas e status', source: 'whatsapp', medium: 'mensagem' },
  influenciador: { nome: 'Influenciador', sub: 'Parcerias e cupons', source: 'influenciador', medium: 'parceria' },
  email: { nome: 'E-mail', sub: 'Newsletter', source: 'email', medium: 'email' },
  outro: { nome: 'Outro', sub: 'Qualquer origem', source: '', medium: '' },
};
// Campos dinâmicos: a própria plataforma troca pelo nome do anúncio e do conjunto/grupo de anúncios.
const DINAMICOS = {
  meta: { utm_content: '{{ad.name}}', utm_term: '{{adset.name}}' },
  tiktok: { utm_content: '__CID_NAME__', utm_term: '__AID_NAME__', utm_id: '__CID__' },
};
const DESTINOS = [['/', 'Página inicial'], ['/catalogo', 'Todas as chuteiras'], ['/colecao/premium', 'Coleção Premium'], ['/colecao/ofertas', 'Ofertas']];
const slug = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
const pct = (a, b) => (b ? (Math.round((a * 1000) / b) / 10).toLocaleString('pt-BR') + '%' : '—');

/** Parâmetros UTM da campanha (com os campos dinâmicos da plataforma, sem codificar as chaves {{ }} e __X__). */
export function parametrosUtm(c) {
  const p = [['utm_source', c.origem], ['utm_medium', c.meio], ['utm_campaign', c.utm_campaign], ...Object.entries(DINAMICOS[c.plataforma] ?? {})];
  return p.map(([k, v]) => k + '=' + (/^(\{\{[a-z_.]+\}\}|__[A-Z_]+__)$/.test(v) ? v : encodeURIComponent(v))).join('&');
}
export function linkCampanha(loja, c) {
  const destino = c.destino || '/';
  return loja.replace(/\/$/, '') + destino + (destino.includes('?') ? '&' : '?') + parametrosUtm(c);
}

async function copiar(ctx, texto) {
  try { await navigator.clipboard.writeText(texto); ctx.aviso('Copiado.'); } catch { ctx.falha(Error('Não foi possível copiar. Selecione o texto manualmente.')); }
}

function mostrarLink(ctx, c) {
  const plat = PLATAFORMAS[c.plataforma] ?? PLATAFORMAS.outro;
  const url = linkCampanha(ctx.loja, c), site = ctx.loja.replace(/\/$/, '') + (c.destino || '/'), params = parametrosUtm(c);
  const d = painelLateral({ titulo: c.nome, subtitulo: plat.nome + ' · identificador ' + c.utm_campaign, largura: 'lg' });
  const bloco = (rotulo, valor, ajuda = '') => `<div class="field"><span class="field-label">${rotulo}</span><div class="copy-box"><span class="mono quebra">${esc(valor)}</span><button type="button" class="btn btn--secondary btn--sm" data-copiar="${esc(valor)}">Copiar</button></div>${ajuda ? `<small class="field-help">${ajuda}</small>` : ''}</div>`;
  const passos = {
    meta: '<ol class="passos"><li>No Gerenciador de Anúncios, abra o <b>anúncio</b> (não a campanha).</li><li>Em <b>Destino → URL do site</b>, cole a página.</li><li>Em <b>Parâmetros de URL</b>, cole os parâmetros. A Meta troca <span class="mono">{{ad.name}}</span> e <span class="mono">{{adset.name}}</span> pelos nomes do anúncio e do conjunto.</li><li>Faça o mesmo em todos os anúncios da campanha.</li></ol>',
    tiktok: '<ol class="passos"><li>No TikTok Ads Manager, abra o <b>anúncio</b>.</li><li>Em <b>Destino → URL</b>, cole o link completo (já com os parâmetros).</li><li>O TikTok troca <span class="mono">__CID_NAME__</span> e <span class="mono">__AID_NAME__</span> pelos nomes do anúncio e do grupo de anúncios.</li><li>Faça o mesmo em todos os anúncios da campanha.</li></ol>',
  }[c.plataforma] ?? '<ol class="passos"><li>Use o link completo onde for divulgar (bio, mensagem, botão, e-mail).</li><li>Cada pedido feito a partir dele em até 30 dias conta para esta campanha.</li></ol>';
  d.corpo.innerHTML = '<div class="stack">' +
    (c.plataforma === 'meta' ? bloco('URL do site', site) + bloco('Parâmetros de URL', params) + bloco('Link completo (para testar)', url)
      : bloco('Link completo do anúncio', url)) +
    `<section class="fieldset"><h3>Como usar</h3>${passos}</section>` +
    `<div class="notice">${icon('info', 18)}<div>Abra o link uma vez para testar: a visita aparece nesta tela em alguns minutos. Pedidos pagos de quem chegou por ele (em até 30 dias, último clique) entram no resultado da campanha.</div></div></div>`;
  d.corpo.addEventListener('click', (e) => { const b = e.target.closest('[data-copiar]'); if (b) copiar(ctx, b.dataset.copiar); });
}

function novaCampanha(ctx, aoCriar) {
  const d = painelLateral({ titulo: 'Nova campanha', subtitulo: 'Gera o link com UTM para o anúncio e passa a medir visitas, pedidos e receita.', largura: 'lg' });
  let plataforma = 'meta', utmManual = false;
  d.corpo.innerHTML = '<form class="form">' +
    `<div class="field"><span class="field-label">Onde vai anunciar</span><div class="plat-grid">${Object.entries(PLATAFORMAS).map(([k, p]) => `<button type="button" class="plat${k === plataforma ? ' is-on' : ''}" data-plat="${k}" aria-pressed="${k === plataforma}"><b>${esc(p.nome)}</b><small>${esc(p.sub)}</small></button>`).join('')}</div></div>` +
    campo('Nome da campanha', '<input name="nome" required minlength="2" maxlength="120" placeholder="Black Friday Society">') +
    campo('Identificador (utm_campaign)', '<input name="utm" required maxlength="80" class="mono" placeholder="black-friday-society">', 'Gerado pelo nome. Só letras minúsculas, números e hífen. Não muda depois de criado.') +
    '<div class="form-grid">' + campo('Origem (utm_source)', '<input name="origem" required maxlength="100" class="mono">') + campo('Mídia (utm_medium)', '<input name="meio" required maxlength="100" class="mono">') + '</div>' +
    `<div class="field"><span class="field-label">Página de destino</span><div class="chips" data-destinos>${DESTINOS.map(([v, n], i) => `<button type="button" class="chip" data-destino="${esc(v)}" aria-pressed="${i === 0}">${esc(n)}</button>`).join('')}<button type="button" class="chip" data-destino-produto>${icon('image', 14)} Um produto</button></div>` +
    '<input name="destino" value="/" maxlength="300" class="mono mt-1" aria-label="Caminho da página de destino"><small class="field-help">Caminho dentro da loja, começando com “/”.</small></div>' +
    `<output data-previa></output>` +
    `<div class="drawer-foot"><button type="button" class="btn btn--secondary" data-fechar>Cancelar</button><button class="btn btn--primary">${icon('check', 16)} Criar campanha</button></div></form>`;
  const f = d.corpo.querySelector('form');
  const previa = () => {
    const c = { plataforma, origem: f.origem.value.trim(), meio: f.meio.value.trim(), utm_campaign: f.utm.value.trim(), destino: f.destino.value.trim() || '/' };
    d.corpo.querySelector('[data-previa]').innerHTML = c.utm_campaign && c.origem && c.meio
      ? `<div class="field"><span class="field-label">Prévia do link</span><div class="copy-box"><span class="mono quebra">${esc(linkCampanha(ctx.loja, c))}</span></div></div>` : '';
  };
  const aplicarPlataforma = () => {
    const p = PLATAFORMAS[plataforma];
    f.origem.value = p.source; f.meio.value = p.medium;
    for (const b of d.corpo.querySelectorAll('[data-plat]')) { const on = b.dataset.plat === plataforma; b.classList.toggle('is-on', on); b.setAttribute('aria-pressed', String(on)); }
    previa();
  };
  d.corpo.addEventListener('click', async (e) => {
    const p = e.target.closest('[data-plat]');
    if (p) { plataforma = p.dataset.plat; return aplicarPlataforma(); }
    const dest = e.target.closest('[data-destino]');
    const prod = e.target.closest('[data-destino-produto]');
    if (dest || prod) {
      if (prod) {
        const r = await escolherProdutos(ctx, { titulo: 'Produto de destino', subtitulo: 'O anúncio leva direto para a página deste produto.', multiplo: false, publicados: true });
        if (!r?.length) return;
        f.destino.value = '/produto/' + r[0].slug;
      } else f.destino.value = dest.dataset.destino;
      for (const b of d.corpo.querySelectorAll('[data-destinos] .chip')) b.setAttribute('aria-pressed', String(b === (dest || prod)));
      previa();
    }
  });
  f.nome.oninput = () => { if (!utmManual) f.utm.value = slug(f.nome.value); previa(); };
  f.utm.oninput = () => { utmManual = true; f.utm.value = f.utm.value.toLowerCase().replace(/[^a-z0-9-]/g, '-'); previa(); };
  f.origem.oninput = f.meio.oninput = f.destino.oninput = previa;
  aplicarPlataforma();
  d.proteger(() => Boolean(f.nome.value));
  f.onsubmit = (e) => { e.preventDefault(); carregando(f.querySelector('.btn--primary'), async () => {
    const c = { nome: f.nome.value.trim(), plataforma, utm_campaign: slug(f.utm.value), origem: f.origem.value.trim().toLowerCase(), meio: f.meio.value.trim().toLowerCase(), destino: f.destino.value.trim() || '/' };
    if (!c.destino.startsWith('/') || c.destino.startsWith('//')) return ctx.falha(Error('A página de destino precisa começar com “/” (uma página desta loja).'));
    try {
      await call(ctx, 'criar', c);
      d.proteger(null); d.fechar(); ctx.aviso('Campanha criada. Copie o link e cole no anúncio.');
      aoCriar(c);
    } catch (err) { ctx.falha(err); }
  }); };
}

let periodo = 30, filtroPlat = '';
const FILTROS = [['', 'Todas'], ['tiktok', 'TikTok Ads'], ['meta', 'Meta Ads'], ['google', 'Google'], ['outras', 'Outras']];
const pctN = (a, b) => (b ? (Math.round((a * 1000) / b) / 10).toLocaleString('pt-BR') + '%' : '—');
const roas = (receita, gasto) => (gasto ? (Math.round((receita / gasto) * 100) / 100).toLocaleString('pt-BR') + '×' : '—');

/* ------------------------------------------------------------------ TikTok Ads (migração 031, sc_ads) */
const STATUS_TT = { ENABLE: ['Ativa', 'success'], DISABLE: ['Pausada', 'neutral'], DELETE: ['Excluída', 'neutral'] };
function secaoTikTok(ads, ctx) {
  if (!ads) return `<section class="card mt-2"><div class="card-head"><div><h2>${icon('chart', 18)} TikTok Ads: dados da conta de anúncios</h2></div></div><div class="card-body">${semMigracaoAds}</div></section>`;
  const sync = ads.sincronizacao, lista = ads.campanhas;
  if (!sync && !lista.length) {
    return `<section class="card mt-2 tt-conectar"><div class="card-head"><div><h2>${icon('chart', 18)} Conecte o TikTok Ads para ver investimento, cliques e retorno</h2>` +
      '<p>Com a conexão, o painel mostra o gasto real de cada campanha ao lado das vendas e leads que ela trouxe para a loja (ROAS e custo por venda).</p></div></div><div class="card-body">' +
      '<ol class="passos"><li>Em <b>TikTok for Business Developers</b> (business-api.tiktok.com/portal), crie um app com acesso à <b>Marketing API</b> e permissão de leitura de <b>relatórios</b> e <b>campanhas</b>.</li>' +
      '<li>Autorize o app na sua conta de anúncios e gere o <b>Access Token</b> de longo prazo.</li>' +
      '<li>Copie o <b>ID da conta de anúncios</b> (Advertiser ID, só números), que aparece no topo do TikTok Ads Manager.</li>' +
      '<li>Na Vercel, projeto da loja → Settings → Environment Variables, cadastre <span class="mono">TIKTOK_ADS_ACCESS_TOKEN</span>, <span class="mono">TIKTOK_ADS_ADVERTISER_ID</span> e <span class="mono">CRON_SECRET</span> (texto aleatório de 32+ caracteres, para a atualização diária) e faça o redeploy.</li>' +
      '<li>Volte aqui e clique em <b>Atualizar agora</b>.</li></ol>' +
      `<p class="muted small">Nunca cole o token no chat ou no painel: ele fica só na Vercel. <a href="#/integracoes">Ver status em Integrações</a>.</p>` +
      `<div class="row"><button type="button" class="btn btn--secondary" data-tt-sync>${icon('refresh', 16)} Atualizar agora</button></div></div></section>`;
  }
  const t = lista.reduce((a, c) => ({ gasto: a.gasto + Number(c.gasto_centavos), impr: a.impr + Number(c.impressoes), cliques: a.cliques + Number(c.cliques),
    conv: a.conv + Number(c.conversoes), visitas: a.visitas + c.visitas, leads: a.leads + c.leads, pagos: a.pagos + c.pagos, receita: a.receita + Number(c.receita_centavos) }),
  { gasto: 0, impr: 0, cliques: 0, conv: 0, visitas: 0, leads: 0, pagos: 0, receita: 0 });
  const k = (titulo, valor, nota, tom = '') => `<article class="kpi${tom ? ' kpi--' + tom : ''}"><span class="kpi-top">${esc(titulo)}</span><strong>${esc(valor)}</strong><small class="muted">${nota}</small></article>`;
  const opcoes = (c) => '<option value="">Sem vínculo</option>' + ads.painel.map((p) => `<option value="${p.id}"${p.utm_campaign === c.utm_campaign ? ' selected' : ''}>${esc(p.nome)} (${esc(p.utm_campaign)})</option>`).join('');
  const linha = (c) => { const [st, tom] = STATUS_TT[c.status] || [c.status || '—', 'neutral']; return `<tr>
    <td class="cell-first"><b>${esc(c.nome || 'Campanha ' + c.id)}</b> ${badge(st, tom)}<br><small class="muted mono">${esc(c.id)}</small></td>
    <td class="num strong">${esc(brl(c.gasto_centavos))}</td><td class="num">${num(c.impressoes)}</td><td class="num">${num(c.cliques)}</td>
    <td class="num">${pctN(Number(c.cliques), Number(c.impressoes))}</td><td class="num">${Number(c.cliques) ? esc(brl(Math.round(c.gasto_centavos / c.cliques))) : '—'}</td>
    <td class="num">${num(c.conversoes)}</td><td class="num">${num(c.visitas)}</td><td class="num">${num(c.leads)}</td><td class="num">${num(c.pagos)}</td>
    <td class="num strong">${esc(brl(c.receita_centavos))}</td><td class="num">${roas(Number(c.receita_centavos), Number(c.gasto_centavos))}</td>
    <td>${ads.painel.length ? `<select class="select select--sm" data-vincular="${esc(c.id)}" aria-label="Campanha do painel ligada a ${esc(c.nome || c.id)}">${opcoes(c)}</select>` : '<small class="muted">Crie a campanha TikTok no painel</small>'}</td></tr>`; };
  return `<section class="card mt-2"><div class="card-head"><div><h2>${icon('chart', 18)} TikTok Ads: dados reais da conta de anúncios</h2>` +
    `<p>Gasto, impressões, cliques e conversões vêm da API oficial do TikTok; visitas, leads, pedidos pagos e receita vêm da loja (último clique em até 30 dias). ` +
    (sync ? `Última atualização: <b>${esc(dataHora(sync.sincronizado_em))}</b>${sync.ok ? '' : ' — ' + badge('Falhou', 'danger') + ' ' + esc(sync.mensagem || '')}.` : '') + '</p></div>' +
    `<button type="button" class="btn btn--secondary btn--sm" data-tt-sync>${icon('refresh', 14)} Atualizar agora</button></div>` +
    `<div class="card-body"><section class="kpis">` +
      k('Investimento', brl(t.gasto), 'gasto no TikTok no período') +
      k('Cliques', num(t.cliques), pctN(t.cliques, t.impr) + ' de CTR · ' + num(t.impr) + ' impressões') +
      k('Custo por clique', t.cliques ? brl(Math.round(t.gasto / t.cliques)) : '—', 'gasto ÷ cliques') +
      k('Vendas na loja', num(t.pagos), (t.pagos ? brl(Math.round(t.gasto / t.pagos)) : '—') + ' de custo por venda', t.pagos ? 'green' : '') +
      k('Receita', brl(t.receita), 'ROAS ' + roas(t.receita, t.gasto) + ' (receita ÷ gasto)', t.receita > t.gasto ? 'green' : t.gasto ? 'amber' : '') +
      k('Leads', num(t.leads), (t.leads ? brl(Math.round(t.gasto / t.leads)) : '—') + ' por lead') + '</section></div>' +
    (lista.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Campanha no TikTok</th><th class="num">Gasto</th><th class="num">Impressões</th><th class="num">Cliques</th><th class="num">CTR</th><th class="num">CPC</th><th class="num" title="Conversões contadas pelo pixel do TikTok">Conv. TikTok</th><th class="num">Visitas</th><th class="num">Leads</th><th class="num">Pagos</th><th class="num">Receita</th><th class="num">ROAS</th><th>Campanha do painel</th></tr></thead><tbody>${lista.map(linha).join('')}</tbody></table></div>`
      : `<div class="card-body">${empty({ icone: 'chart', titulo: 'Nenhum gasto no período', texto: 'Quando as campanhas do TikTok veicularem, os números aparecem aqui depois da próxima atualização.' })}</div>`) +
    '<div class="card-body"><p class="muted small">Valores na moeda da conta de anúncios. Para ligar as vendas da loja a uma campanha do TikTok, use o link gerado em “Nova campanha” (plataforma TikTok Ads) nos anúncios dela; se o nome da campanha no TikTok for igual ao identificador, o vínculo é automático; se não, escolha na última coluna.</p></div></section>';
}
const semMigracaoAds = `<div class="notice notice--warning">${icon('alert', 18)}<div>Rode a migração <span class="mono">031_leads_tiktok_ads.sql</span> no SQL Editor do Supabase para ver as métricas do TikTok Ads e os leads por campanha.</div></div>`;

export async function campanhasUtm(box, ctx) {
  let d, ads, ld, cs;
  try {
    [d, ads, ld, cs] = await Promise.all([call(ctx, 'campanhas', { dias: periodo }),
      ctx.request('/rest/v1/rpc/sc_ads', { acao: 'tiktok', dados: { dias: periodo } }).catch(() => null), resumoLeads(ctx, periodo),
      // Gasto por campanha (TikTok sincronizado + gasto manual), migração 055. Sem ela, as colunas de custo ficam fora.
      ctx.request('/rest/v1/rpc/sc_custos_campanha', { dados: { dias: periodo } }).catch(() => null)]);
  } catch (err) {
    if (!ctx.ativo()) return;
    box.innerHTML = cabecalho('Campanhas (UTM)', 'Links de anúncio e resultado por campanha.') + semMigracao;
    return;
  }
  if (!ctx.ativo()) return;
  const leadsPor = new Map((ld?.por_campanha || []).map((c) => [c.utm_campaign, c.leads]));
  const conhecidas = ['tiktok', 'meta', 'google'];
  const daPlat = (c) => !filtroPlat || (filtroPlat === 'outras' ? !conhecidas.includes(c.plataforma) : c.plataforma === filtroPlat);
  const custos = cs?.custos ?? null, gastoDe = (u) => Number(custos?.[u]?.total || 0);
  const lista = d.campanhas.filter(daPlat).map((c) => ({ ...c, leads: leadsPor.get(c.utm_campaign) || 0, gasto: gastoDe(c.utm_campaign) })), ativas = lista.filter((c) => c.ativa);
  const outras = d.outras.filter(() => !filtroPlat || filtroPlat === 'outras').map((o) => ({ ...o, leads: leadsPor.get(o.utm_campaign) || 0, gasto: gastoDe(o.utm_campaign) }));
  const tot = ativas.reduce((a, c) => ({ visitas: a.visitas + c.visitas, pagos: a.pagos + c.pagos, leads: a.leads + c.leads, receita: a.receita + Number(c.receita_centavos), gasto: a.gasto + c.gasto }), { visitas: 0, pagos: 0, leads: 0, receita: 0, gasto: 0 });
  // Custo por pedido pago = investimento ÷ pedidos pagos da campanha no período. Sem venda, mostra o gasto "sem venda".
  const cpp = (c) => (!custos ? '' : `<td class="num">${c.gasto ? esc(brl(c.gasto)) : '—'}</td><td class="num strong">${c.gasto && c.pagos ? esc(brl(Math.round(c.gasto / c.pagos))) : c.gasto ? '<span class="text-warning">sem venda</span>' : '—'}</td>`);
  const cabCusto = custos ? '<th class="num">Investimento</th><th class="num">Custo por pedido pago</th>' : '';
  const plat = (c) => PLATAFORMAS[c.plataforma]?.nome || c.origem || '—';
  const linhaCampanha = (c) => `<tr${c.ativa ? '' : ' class="is-off"'}><td class="cell-first"><b>${esc(c.nome)}</b><br><small class="muted">${esc(plat(c))}${c.utm_campaign ? ' · <span class="mono">' + esc(c.utm_campaign) + '</span>' : ''}</small>${c.ativa ? '' : ' ' + badge('Arquivada', 'neutral')}</td>` +
    `<td class="num">${num(c.visitas)}</td><td class="num">${num(c.leads)}</td><td class="num">${num(c.pedidos)}</td><td class="num">${num(c.pagos)}</td><td class="num strong">${esc(brl(c.receita_centavos))}</td>` +
    `<td class="num">${pct(c.pagos, c.visitas)}</td><td class="num">${c.pagos ? esc(brl(Math.round(c.receita_centavos / c.pagos))) : '—'}</td>` + cpp(c) +
    `<td class="acoes">${c.utm_campaign ? `<button type="button" class="btn btn--secondary btn--sm" data-link="${c.id}">${icon('external', 14)} Link</button>` : '<small class="muted">Sem identificador</small>'}` +
    `<button type="button" class="btn btn--ghost btn--sm" data-arquivar="${c.id}" data-ativa="${c.ativa}">${c.ativa ? 'Arquivar' : 'Reativar'}</button></td></tr>`;

  box.innerHTML = cabecalho('Campanhas', 'Crie o link de cada anúncio (TikTok, Meta e outros) e acompanhe investimento, visitas, leads, pedidos pagos e receita de cada campanha.',
    `<button type="button" class="btn btn--primary" data-nova>${icon('plus', 16)} Nova campanha</button>`) +
    `<div class="row row--filtros"><div class="chips" role="group" aria-label="Período">${[7, 30, 90].map((n) => `<button type="button" class="chip" data-dias="${n}" aria-pressed="${n === periodo}">Últimos ${n} dias</button>`).join('')}</div>` +
    `<div class="chips" role="group" aria-label="Plataforma">${FILTROS.map(([k, t]) => `<button type="button" class="chip" data-plat-filtro="${k}" aria-pressed="${k === filtroPlat}">${esc(t)}</button>`).join('')}</div></div>` +
    `<section class="kpis mt-2">` +
      [['Visitas de campanhas', num(tot.visitas), 'visitantes únicos por dia'], ['Leads de campanhas', num(tot.leads), pct(tot.leads, tot.visitas) + ' das visitas'], ['Pedidos pagos', num(tot.pagos), 'de quem chegou por campanha'],
        ['Receita de campanhas', brl(tot.receita), 'pedidos pagos no período'], ['Conversão', pct(tot.pagos, tot.visitas), 'pedidos pagos ÷ visitas'],
        ...(custos ? [['Custo por pedido pago', tot.gasto && tot.pagos ? brl(Math.round(tot.gasto / tot.pagos)) : '—', tot.gasto ? brl(tot.gasto) + ' investidos ÷ ' + num(tot.pagos) + ' pago(s)' : 'sem gasto lançado no período']] : [])]
        .map(([t, v, s]) => `<article class="kpi"><span class="kpi-top">${esc(t)}</span><strong>${esc(v)}</strong><small class="muted">${esc(s)}</small></article>`).join('') + '</section>' +
    (!filtroPlat || filtroPlat === 'tiktok' ? secaoTikTok(ads, ctx) : '') +
    `<section class="card mt-2"><div class="card-head"><div><h2>Suas campanhas</h2><p>Visitas vêm do contador anônimo da loja; pedidos e receita vêm dos pagamentos confirmados (último clique em até 30 dias).${custos ? ' Investimento = gasto do TikTok sincronizado (campanha ligada ou com o mesmo nome) + gasto manual lançado em Tráfego pago com o mesmo identificador.' : ''}</p></div></div>` +
    (lista.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Campanha</th><th class="num">Visitas</th><th class="num">Leads</th><th class="num">Pedidos</th><th class="num">Pagos</th><th class="num">Receita</th><th class="num">Conversão</th><th class="num">Ticket médio</th>${cabCusto}<th></th></tr></thead><tbody>${lista.map(linhaCampanha).join('')}</tbody></table></div>`
      : `<div class="card-body">${empty({ icone: 'megaphone', titulo: filtroPlat ? 'Nenhuma campanha desta plataforma' : 'Nenhuma campanha ainda', texto: 'Crie uma campanha, copie o link e cole no anúncio do TikTok ou da Meta.' })}</div>`) + '</section>' +
    (outras.length ? `<section class="card mt-2"><div class="card-head"><div><h2>Outras campanhas detectadas</h2><p>Links com UTM que chegaram à loja sem estar cadastrados aqui (ex.: criados direto no gerenciador de anúncios).</p></div></div>` +
      `<div class="table-wrap"><table class="table"><thead><tr><th>utm_campaign</th><th class="num">Visitas</th><th class="num">Leads</th><th class="num">Pedidos</th><th class="num">Pagos</th><th class="num">Receita</th>${cabCusto}</tr></thead><tbody>` +
      outras.map((o) => `<tr><td class="mono">${esc(o.utm_campaign)}</td><td class="num">${num(o.visitas)}</td><td class="num">${num(o.leads)}</td><td class="num">${num(o.pedidos)}</td><td class="num">${num(o.pagos)}</td><td class="num">${esc(brl(o.receita_centavos))}</td>${cpp(o)}</tr>`).join('') + '</tbody></table></div></section>' : '') +
    `<div class="notice mt-2">${icon('info', 18)}<div>Para os anúncios otimizarem para vendas, configure também o pixel da Meta e do TikTok em <a href="#/integracoes">Integrações</a>. ${d.medindo_desde ? 'Visitas por campanha medidas desde ' + esc(new Date(d.medindo_desde + 'T12:00:00').toLocaleDateString('pt-BR')) + '.' : 'Ainda não chegou nenhuma visita por link de campanha.'}</div></div>`;

  box.querySelector('[data-nova]').onclick = () => novaCampanha(ctx, (c) => { ctx.recarregar(); mostrarLink(ctx, c); });
  for (const b of box.querySelectorAll('[data-dias]')) b.onclick = () => { periodo = Number(b.dataset.dias); ctx.recarregar(); };
  for (const b of box.querySelectorAll('[data-plat-filtro]')) b.onclick = () => { filtroPlat = b.dataset.platFiltro; ctx.recarregar(); };
  for (const b of box.querySelectorAll('[data-tt-sync]')) b.onclick = () => carregando(b, async () => {
    try { const r = await ctx.chamarLoja('/api/tiktok-ads/sincronizar'); ctx.aviso(r.mensagem || 'Campanhas atualizadas.'); ctx.recarregar(); } catch (err) { ctx.falha(err); }
  });
  for (const s of box.querySelectorAll('[data-vincular]')) s.onchange = async () => {
    s.disabled = true;
    try { await ctx.request('/rest/v1/rpc/sc_ads', { acao: 'vincular', dados: { ads_campanha_id: s.dataset.vincular, id: s.value ? Number(s.value) : null } }); ctx.aviso('Vínculo salvo.'); ctx.recarregar(); }
    catch (err) { s.disabled = false; ctx.falha(err); }
  };
  for (const b of box.querySelectorAll('[data-link]')) b.onclick = () => mostrarLink(ctx, lista.find((c) => String(c.id) === b.dataset.link));
  for (const b of box.querySelectorAll('[data-arquivar]')) b.onclick = async () => {
    const ativa = b.dataset.ativa === 'true';
    if (ativa && !(await confirmar({ titulo: 'Arquivar campanha?', texto: 'O link continua funcionando e os resultados ficam guardados. Ela só sai do topo da lista.', ok: 'Arquivar' }))) return;
    carregando(b, async () => { try { await call(ctx, ativa ? 'arquivar' : 'reativar', { id: b.dataset.arquivar }); ctx.recarregar(); } catch (err) { ctx.falha(err); } });
  };
}
