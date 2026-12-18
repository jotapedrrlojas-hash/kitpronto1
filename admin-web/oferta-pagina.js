// Aba "Pré-página da oferta" (Marketing): edita os textos da /oferta (quiz dos anúncios) com prévia ao vivo
// e publica só a /oferta — o resto do rascunho da página inicial continua esperando (migração 055).
import { esc, icon, badge, cabecalho, carregando, campo, confirmar, dataHora } from './ui.js';
import { OFERTA_CAMPOS, limparOferta, textosOferta } from './oferta-textos.mjs';
import { carregarHome } from './home-estado.js';

/** Igual à loja: as duas últimas palavras do título ficam em destaque. */
const destaque = (texto) => {
  const w = String(texto).split(' ');
  return w.length > 2 ? w.slice(0, -2).map(esc).join(' ') + ' <span>' + w.slice(-2).map(esc).join(' ') + '</span>' : esc(texto);
};

/** Miniatura da /oferta com os textos atuais (o quiz real tem fotos dos pisos e a promoção principal). */
const previa = (t) => `<div class="oferta-previa" aria-label="Prévia dos textos">
<p class="oferta-previa__kicker">${esc(t.kicker)}</p>
<h3 class="oferta-previa__titulo">${destaque(t.title)}</h3>
<p class="oferta-previa__texto">${esc(t.text)}</p>
<div class="oferta-previa__passo"><b>${esc(t.q1)}</b><div class="oferta-previa__opcoes"><span>Campo</span><span>Society</span><span>Futsal</span><span>Trava mista</span></div></div>
<div class="oferta-previa__passo"><b>${esc(t.q2)}</b><div class="oferta-previa__opcoes oferta-previa__opcoes--num"><span>38</span><span>39</span><span>40</span><span>41</span><span>42</span></div></div>
<span class="oferta-previa__botao">${esc(t.button)}</span>
<span class="oferta-previa__pular">${esc(t.skip)}</span>
</div>`;

export async function ofertaPagina(box, ctx) {
  const h = await carregarHome(ctx);
  if (!ctx.ativo()) return;
  const link = ctx.loja + '/oferta';
  const publicado = limparOferta(h.publicado?.offer_page);
  const salvo = limparOferta(h.config.offer_page); // rascunho, se houver; senão o publicado
  let textos = { ...salvo };
  const inicial = JSON.stringify(textos);
  const sujo = () => JSON.stringify(limparOferta(textos)) !== inicial;
  const pendente = () => sujo() || JSON.stringify(salvo) !== JSON.stringify(publicado);
  ctx.sujo = sujo;

  box.innerHTML = cabecalho('Pré-página da oferta',
    'Página do quiz usada nos anúncios (/oferta): o cliente escolhe o piso e a numeração e cai no catálogo filtrado. A oferta em destaque é a promoção principal (Marketing → Brindes e descontos) e as fotos dos pisos vêm dos cards de categorias.',
    `<button type="button" class="btn btn--secondary" data-copiar>${icon('copy', 16)} Copiar link</button>` +
    `<a class="btn btn--ghost" href="${esc(link)}" target="_blank" rel="noopener">${icon('external', 16)} Ver página</a>`) +
    '<div class="oferta-aba"><section class="card"><div class="card-head"><div><h2>Textos</h2><p>Campo vazio usa o texto padrão (em cinza).</p></div><span data-situacao></span></div><div class="card-body form">' +
    OFERTA_CAMPOS.map(([k, rotulo, max, padrao]) => campo(rotulo, k === 'text'
      ? `<textarea data-oferta="${k}" maxlength="${max}" rows="3" placeholder="${esc(padrao)}">${esc(textos[k] || '')}</textarea>`
      : `<input data-oferta="${k}" maxlength="${max}" value="${esc(textos[k] || '')}" placeholder="${esc(padrao)}">`)).join('') +
    `<div class="oferta-aba__acoes"><button type="button" class="btn btn--primary" data-publicar-oferta>${icon('check', 16)} Publicar na /oferta</button>` +
    `<button type="button" class="btn btn--ghost btn--sm" data-desfazer>${icon('close', 14)} Desfazer alterações</button>` +
    `<button type="button" class="btn btn--ghost btn--sm" data-padrao>Voltar aos textos padrão</button></div>` +
    `<small class="field-help">Publicar muda só a /oferta, em até 1 minuto. Outras mudanças no rascunho da página inicial continuam esperando.${h.publicadoEm ? ` Última publicação da vitrine: ${esc(dataHora(h.publicadoEm))}.` : ''}</small>` +
    '</div></section><section class="card"><div class="card-head"><div><h2>Prévia</h2><p>Só os textos; na loja aparecem também as fotos dos pisos e a promoção.</p></div></div><div class="card-body" data-previa></div></section></div>';

  const situacao = box.querySelector('[data-situacao]');
  const atualizar = () => {
    box.querySelector('[data-previa]').innerHTML = previa(textosOferta(textos));
    situacao.innerHTML = sujo() ? badge('Alterações não publicadas', 'warning') : pendente() ? badge('Salvo, falta publicar', 'warning') : badge('No ar', 'success');
    box.querySelector('[data-publicar-oferta]').disabled = !pendente();
    box.querySelector('[data-desfazer]').hidden = !sujo();
    box.querySelector('[data-padrao]').hidden = !Object.keys(limparOferta(textos)).length;
  };
  const preencher = () => { for (const inp of box.querySelectorAll('[data-oferta]')) inp.value = textos[inp.dataset.oferta] || ''; atualizar(); };
  for (const inp of box.querySelectorAll('[data-oferta]')) inp.oninput = () => {
    const v = inp.value.replace(/\s+/g, ' ').trim();
    if (v) textos[inp.dataset.oferta] = v; else delete textos[inp.dataset.oferta];
    atualizar();
  };
  box.querySelector('[data-desfazer]').onclick = () => { textos = { ...salvo }; preencher(); };
  box.querySelector('[data-padrao]').onclick = () => { textos = {}; preencher(); };
  box.querySelector('[data-copiar]').onclick = async () => {
    try { await navigator.clipboard.writeText(link); ctx.aviso('Link da /oferta copiado.'); } catch { prompt('Copie o link:', link); }
  };
  const publicar = box.querySelector('[data-publicar-oferta]');
  publicar.onclick = () => carregando(publicar, async () => {
    if (!(await confirmar({ titulo: 'Publicar na /oferta?', texto: 'Os textos aparecem na /oferta em até 1 minuto. O restante da loja não muda.', ok: 'Publicar' }))) return;
    try {
      if (sujo()) await h.salvar({ ...structuredClone(h.config), offer_page: limparOferta(textos) });
      await h.publicarParte('offer_page');
      ctx.sujo = null; ctx.aviso('Pré-página publicada.'); ctx.recarregar();
    } catch (e) {
      ctx.falha(/Ação inválida|Parte inválida/.test(e.message) ? Error('Rode a migração 055_vitrine_campanhas.sql no Supabase para publicar só a /oferta.') : e);
    }
  });
  atualizar();
}
