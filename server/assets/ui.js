/* Loja — comportamentos de tela. Nada vai para terceiros; a única medição é o funil anônimo próprio (POST /e).
   Tudo aqui é melhoria progressiva: a loja funciona sem JavaScript. */
(function () {
  'use strict';

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };
  var mobile = window.matchMedia('(max-width: 899px)');
  var calm = window.matchMedia('(prefers-reduced-motion: reduce)');
  var brl = function (cents) {
    return (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  };

  /* Aviso rápido no rodapé da tela. */
  var toastEl = $('[data-toast]');
  var toastTimer;
  var toast = function (text) {
    if (!toastEl) return;
    toastEl.textContent = text;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.hidden = true; }, 3200);
  };

  /* Menu do celular: fecha no X, no Esc e ao tocar fora do painel. */
  var mnav = $('[data-mnav]');
  if (mnav) {
    var closeNav = function () { mnav.removeAttribute('open'); };
    $$('[data-close-mnav]', mnav).forEach(function (b) { b.addEventListener('click', closeNav); });
    mnav.addEventListener('click', function (e) { if (e.target === mnav) closeNav(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && mnav.open) { closeNav(); $('summary', mnav).focus(); } });
    mnav.addEventListener('toggle', function () {
      document.documentElement.style.overflow = mnav.open ? 'hidden' : '';
      if (mnav.open) { var s = $('input', mnav); if (s && !mobile.matches) s.focus(); }
    });
  }

  /* Catálogo: no celular os filtros viram gaveta, fechada por padrão. */
  var panel = $('.filter-panel[data-collapse-mobile]');
  if (panel) {
    if (mobile.matches) panel.removeAttribute('open');
    var closeFilters = function () { panel.removeAttribute('open'); };
    $$('[data-close-filters]', panel).forEach(function (b) { b.addEventListener('click', closeFilters); });
    panel.addEventListener('toggle', function () {
      if (mobile.matches) document.documentElement.style.overflow = panel.open ? 'hidden' : '';
    });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && panel.open && mobile.matches) closeFilters(); });
    panel.addEventListener('click', function (e) {
      if (mobile.matches && e.target === panel) closeFilters();
    });
    /* No computador, mudar um filtro já aplica (no celular o cliente confirma em "Ver resultados"). */
    var filtros = $('#filtros');
    if (filtros) {
      filtros.addEventListener('change', function (e) {
        var t = e.target;
        if (!t || mobile.matches || t.type === 'number' || t.type === 'search' || t.type === 'text') return;
        submitWithLoading(filtros);
      });
    }
  }
  var submitWithLoading = function (form) {
    var grid = $('[data-grid]');
    if (grid) grid.classList.add('is-loading');
    if (form.requestSubmit) form.requestSubmit(); else form.submit();
  };
  $$('[data-autosubmit]').forEach(function (el) {
    el.addEventListener('change', function () {
      var form = el.form || el.closest('form');
      if (form) submitWithLoading(form);
    });
  });

  /* Home: banner principal com troca automática (pausa ao interagir e respeita "reduzir movimento"). */
  var hero = $('[data-hero]');
  var track = hero && $('[data-hero-track]', hero);
  var dots = hero ? $$('[data-hero-dot]', hero) : [];
  if (track && dots.length > 1) {
    var current = 0;
    var go = function (i) {
      current = (i + dots.length) % dots.length;
      track.scrollTo({ left: track.clientWidth * current, behavior: calm.matches ? 'auto' : 'smooth' });
    };
    var mark = function () {
      var i = Math.round(track.scrollLeft / Math.max(1, track.clientWidth));
      current = i;
      dots.forEach(function (d, n) { d.setAttribute('aria-selected', n === i ? 'true' : 'false'); });
    };
    dots.forEach(function (d, i) { d.addEventListener('click', function (e) { e.preventDefault(); go(i); stop(); }); });
    track.addEventListener('scroll', function () { window.requestAnimationFrame(mark); }, { passive: true });
    var timer = null;
    var stop = function () { clearInterval(timer); timer = null; };
    var start = function () { if (!calm.matches && !timer) timer = setInterval(function () { go(current + 1); }, 6500); };
    hero.addEventListener('pointerenter', stop);
    hero.addEventListener('focusin', stop);
    hero.addEventListener('pointerleave', start);
    track.addEventListener('touchstart', stop, { passive: true });
    document.addEventListener('visibilitychange', function () { if (document.hidden) stop(); else start(); });
    start();
  }

  /* Produto: galeria com miniaturas, lupa ao passar o mouse e foto ampliada. */
  var gallery = $('[data-gallery]');
  if (gallery) {
    var slides = $$('[data-slide]', gallery);
    var thumbs = $$('[data-thumb]', gallery);
    var stage = $('[data-zoom]', gallery);
    var dialog = $('[data-zoom-dialog]');
    var showSlide = function (i) {
      slides.forEach(function (s, n) { s.classList.toggle('is-on', n === i); });
      thumbs.forEach(function (t, n) { t.classList.toggle('is-on', n === i); t.setAttribute('aria-pressed', n === i ? 'true' : 'false'); });
    };
    thumbs.forEach(function (t, i) { t.addEventListener('click', function () { showSlide(i); }); });
    var active = function () { return $('.slide.is-on img', gallery) || $('img', stage); };
    if (stage && window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
      stage.addEventListener('pointermove', function (e) {
        var r = stage.getBoundingClientRect();
        var img = active();
        if (!img) return;
        img.style.setProperty('--zx', ((e.clientX - r.left) / r.width * 100).toFixed(1) + '%');
        img.style.setProperty('--zy', ((e.clientY - r.top) / r.height * 100).toFixed(1) + '%');
        stage.classList.add('is-zooming');
      });
      stage.addEventListener('pointerleave', function () { stage.classList.remove('is-zooming'); });
    }
    /* Deslizar no celular troca a foto. */
    if (stage && slides.length > 1) {
      var x0 = null;
      stage.addEventListener('touchstart', function (e) { x0 = e.touches[0].clientX; }, { passive: true });
      stage.addEventListener('touchend', function (e) {
        if (x0 == null) return;
        var dx = e.changedTouches[0].clientX - x0;
        x0 = null;
        if (Math.abs(dx) < 40) return;
        var i = slides.indexOf($('.slide.is-on', gallery));
        showSlide((i + (dx < 0 ? 1 : -1) + slides.length) % slides.length);
      });
    }
    var openZoom = function () {
      if (!dialog || !dialog.showModal) return;
      var img = active();
      var target = $('.zoom-stage img', dialog);
      if (img && target) {
        target.src = img.currentSrc || img.src;
        target.removeAttribute('srcset');
        target.alt = img.alt;
      }
      dialog.showModal();
    };
    var zoomBtn = $('[data-zoom-open]', gallery);
    if (zoomBtn) zoomBtn.addEventListener('click', function (e) { e.stopPropagation(); openZoom(); });
    if (stage) stage.addEventListener('click', function (e) { if (!e.target.closest('button')) openZoom(); });
    if (dialog) dialog.addEventListener('click', function (e) { if (e.target === dialog) dialog.close(); });

    /* Foto ampliada: pinça com dois dedos ou toque duplo (clique duplo no computador) para dar zoom; arrastar para ver detalhes. */
    var zStage = dialog && $('.zoom-stage', dialog);
    var zImg = zStage && $('img', zStage);
    if (zImg && window.PointerEvent) {
      var z = { s: 1, x: 0, y: 0 };
      var pts = {}, count = 0, g = null, lastTap = { t: 0, x: 0, y: 0 }, moved = 0;
      var applyZoom = function () {
        var r = zStage.getBoundingClientRect();
        var mx = r.width * (z.s - 1) / 2, my = r.height * (z.s - 1) / 2;
        z.x = Math.max(-mx, Math.min(mx, z.x));
        z.y = Math.max(-my, Math.min(my, z.y));
        zImg.style.transform = z.s > 1 ? 'translate(' + z.x.toFixed(1) + 'px,' + z.y.toFixed(1) + 'px) scale(' + z.s.toFixed(3) + ')' : '';
        zStage.classList.toggle('is-zoomed', z.s > 1);
      };
      /* Mantém sob o dedo o mesmo ponto da foto enquanto a escala muda. */
      var zoomAt = function (s, cx, cy) {
        var r = zStage.getBoundingClientRect();
        var px = cx - (r.left + r.width / 2), py = cy - (r.top + r.height / 2);
        s = Math.max(1, Math.min(4, s));
        var k = s / z.s;
        z.x = px - (px - z.x) * k; z.y = py - (py - z.y) * k; z.s = s;
        applyZoom();
      };
      var resetZoom = function () { z = { s: 1, x: 0, y: 0 }; applyZoom(); };
      var list = function () { return Object.keys(pts).map(function (k) { return pts[k]; }); };
      var begin = function () {
        var p = list();
        if (p.length >= 2) g = { d: Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) || 1, s: z.s };
        else if (p.length === 1) g = { x: p[0].x, y: p[0].y, tx: z.x, ty: z.y };
        else g = null;
      };
      zStage.addEventListener('pointerdown', function (e) {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        try { zStage.setPointerCapture(e.pointerId); } catch (err) { /* sem captura */ }
        pts[e.pointerId] = { x: e.clientX, y: e.clientY }; count++;
        if (count === 1) moved = 0;
        zStage.classList.add('is-gesture');
        begin();
      });
      zStage.addEventListener('pointermove', function (e) {
        if (!pts[e.pointerId] || !g) return;
        pts[e.pointerId] = { x: e.clientX, y: e.clientY };
        var p = list();
        if (p.length >= 2) {
          moved = 99;
          zoomAt(g.s * Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) / g.d, (p[0].x + p[1].x) / 2, (p[0].y + p[1].y) / 2);
        } else {
          moved = Math.max(moved, Math.abs(e.clientX - g.x) + Math.abs(e.clientY - g.y));
          if (z.s > 1) { z.x = g.tx + e.clientX - g.x; z.y = g.ty + e.clientY - g.y; applyZoom(); }
        }
      });
      var end = function (e) {
        if (!pts[e.pointerId]) return;
        delete pts[e.pointerId]; count--;
        if (count > 0) { begin(); return; }
        zStage.classList.remove('is-gesture');
        g = null;
        if (moved > 10) return;
        var now = Date.now();
        if (now - lastTap.t < 320 && Math.abs(e.clientX - lastTap.x) < 30 && Math.abs(e.clientY - lastTap.y) < 30) {
          lastTap.t = 0;
          if (z.s > 1) resetZoom(); else zoomAt(2.5, e.clientX, e.clientY);
        } else lastTap = { t: now, x: e.clientX, y: e.clientY };
      };
      zStage.addEventListener('pointerup', end);
      zStage.addEventListener('pointercancel', end);
      dialog.addEventListener('close', function () { pts = {}; count = 0; g = null; zStage.classList.remove('is-gesture'); resetZoom(); });
      var hint = document.createElement('p');
      hint.className = 'zoom-hint';
      hint.textContent = finePointerZoom() ? 'Clique duas vezes para ampliar e arraste para ver os detalhes' : 'Use dois dedos ou toque duas vezes para ampliar';
      dialog.appendChild(hint);
    }
  }
  function finePointerZoom() { return window.matchMedia('(hover: hover) and (pointer: fine)').matches; }

  /* Produto: série/tamanho, quantidade e validação antes de enviar. */
  var buy = $('form.buy-box');
  if (buy) {
    var sizePrice = $('[data-size-price]', buy);
    /* "Série" nos kits, "Tamanho" nos complementos: o rótulo vem do servidor (data-kind/data-word). */
    var picker0 = $('.size-picker', buy);
    var kind = (picker0 && picker0.getAttribute('data-kind')) || 'Opção';
    var word = (picker0 && picker0.getAttribute('data-word')) || 'opção';
    var fem = kind !== 'Tamanho';
    buy.addEventListener('change', function (event) {
      var input = event.target;
      if (!input || input.name !== 'variante' || !input.checked) return;
      buy.classList.remove('needs-size');
      if (sizePrice) sizePrice.textContent = kind + ' ' + input.value.split('|')[0] + (fem ? ' selecionada · ' : ' selecionado · ') + brl(Number(input.getAttribute('data-cents')) || 0);
      var go = $('[data-buybar-go]');
      if (go) {
        go.textContent = 'Comprar · ' + input.value.split('|')[0];
        go.classList.remove('button--primary');
        go.classList.add('button--buy');
      }
      /* "Últimas unidades": texto montado no servidor com o saldo real desta numeração. */
      var low = $('[data-low-stock]', buy);
      if (low) { var t = input.getAttribute('data-low'); low.hidden = !t; $('span', low).textContent = t || ''; }
    });
    $$('[data-step]', buy).forEach(function (b) {
      b.addEventListener('click', function () {
        var field = $('input[name="quantidade"]', buy);
        var n = (Number(field.value) || 1) + Number(b.getAttribute('data-step'));
        field.value = String(Math.max(Number(field.min) || 1, Math.min(Number(field.max) || 10, n)));
      });
    });
    buy.addEventListener('invalid', function (e) {
      if (e.target && e.target.name === 'variante') {
        e.preventDefault();
        buy.classList.remove('needs-size');
        void buy.offsetWidth;
        buy.classList.add('needs-size');
        if (sizePrice) sizePrice.textContent = 'Escolha ' + (fem ? 'a ' : 'o ') + word + ' para continuar.';
        var picker = $('.size-picker', buy);
        if (picker) picker.scrollIntoView({ behavior: calm.matches ? 'auto' : 'smooth', block: 'center' });
        toast('Escolha ' + (fem ? 'a ' : 'o ') + word + ' antes de continuar.');
      }
    }, true);
    buy.addEventListener('submit', function (e) {
      var btn = e.submitter;
      if (btn) { btn.setAttribute('aria-busy', 'true'); setTimeout(function () { btn.disabled = true; }, 0); }
    });

    /* Barra de compra fixa no celular: visível sempre que a numeração e os botões de compra
       estão fora da tela (antes de chegar a eles ou depois de passar), para o próximo passo
       ficar sempre ao alcance do polegar. */
    var bar = $('[data-buybar]');
    var actions = $('.buy-actions', buy);
    var picker = $('.size-picker', buy);
    if (bar && actions && 'IntersectionObserver' in window) {
      bar.hidden = false;
      var seen = new Map();
      var watch = [actions].concat(picker ? [picker] : []);
      var sync = function () {
        var anyVisible = watch.some(function (el) { return seen.get(el); });
        bar.classList.toggle('is-on', mobile.matches && !anyVisible);
      };
      var io = new IntersectionObserver(function (entries) {
        entries.forEach(function (e) { seen.set(e.target, e.isIntersecting); });
        sync();
      });
      watch.forEach(function (el) { io.observe(el); });
      if (mobile.addEventListener) mobile.addEventListener('change', sync);
      var goBtn = $('[data-buybar-go]', bar);
      if (goBtn) goBtn.addEventListener('click', function (e) {
        if (buy.querySelector('input[name="variante"]:checked')) { e.preventDefault(); buy.requestSubmit ? buy.requestSubmit($('button[value="finalizar"]', buy)) : buy.submit(); }
      });
    }
  }

  /* Carrinho no celular: "Finalizar compra" fixo no rodapé enquanto o botão do resumo está fora da tela. */
  var cartbar = $('[data-cartbar]');
  var cartGo = $('.checkout-summary .checkout-actions');
  if (cartbar && cartGo && 'IntersectionObserver' in window) {
    var total = $('.checkout-summary .total dd');
    var label = $('.checkout-summary .total dt');
    if (total) $('[data-cartbar-total]', cartbar).textContent = total.textContent;
    if (label) $('[data-cartbar-label]', cartbar).textContent = label.textContent;
    cartbar.hidden = false;
    new IntersectionObserver(function (entries) {
      cartbar.classList.toggle('is-on', mobile.matches && !entries[0].isIntersecting);
    }).observe(cartGo);
  }

  /* Contagem regressiva somente quando a campanha tem data real de término. */
  $$('[data-ends]').forEach(function (el) {
    var end = Date.parse(el.getAttribute('data-ends'));
    var out = $('[data-countdown]', el);
    if (!end || !out) return;
    var tick = function () {
      var s = Math.floor((end - Date.now()) / 1000);
      if (s <= 0) { el.hidden = true; return false; }
      var d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60), sec = s % 60;
      var pad = function (n) { return n < 10 ? '0' + n : String(n); };
      out.textContent = (d ? d + 'd ' : '') + pad(h) + 'h ' + pad(m) + 'min ' + pad(sec) + 's';
      return true;
    };
    if (tick()) var iv = setInterval(function () { if (!tick()) clearInterval(iv); }, 1000);
  });

  /* Finalização: total e frete acompanham a opção escolhida. */
  var form = $('form.checkout-form[data-subtotal]');
  if (form) {
    var subtotal = Number(form.getAttribute('data-subtotal')) || 0;
    var discount = Number(form.getAttribute('data-discount')) || 0;
    var update = function () {
      var chosen = form.querySelector('input[name="frete"]:checked');
      if (!chosen) return;
      var cents = Number(chosen.getAttribute('data-cents')) || 0;
      /* Etiquetas (order bump): o valor entra no total exibido; o servidor recalcula tudo no pedido. */
      var bump = form.querySelector('input[data-bump]');
      var extra = bump && bump.checked ? Number(bump.getAttribute('data-cents')) || 0 : 0;
      $$('[data-checkout-total]').forEach(function (el) { el.textContent = brl(Math.max(0, subtotal - discount) + extra + cents); });
      $$('[data-shipping-name]').forEach(function (el) { el.textContent = chosen.getAttribute('data-name'); });
      $$('[data-shipping-price]').forEach(function (el) { el.textContent = cents ? brl(cents) : 'Grátis'; });
    };
    form.addEventListener('change', function (event) {
      if (!event.target) return;
      if (event.target.name === 'frete' || event.target.name === 'etiquetas') update();
      /* Com as etiquetas marcadas, o nome da criança passa a ser obrigatório. */
      if (event.target.name === 'etiquetas' && form.elements.crianca) form.elements.crianca.required = event.target.checked;
    });
    update();

    /* CEP: preenche rua, bairro, cidade e estado (consulta feita pelo servidor da loja). */
    var cep = form.querySelector('input[name="cep"]');
    var last = '';
    var fill = function (name, value) {
      var field = form.querySelector('[name="' + name + '"]');
      if (field && value && !field.value) field.value = value;
    };
    var lookup = function () {
      var digits = cep.value.replace(/\D/g, '');
      if (digits.length !== 8 || digits === last) return;
      last = digits;
      cep.setAttribute('aria-busy', 'true');
      fetch('/cep/' + digits, { headers: { Accept: 'application/json' } })
        .then(function (res) { return res.ok ? res.json() : null; })
        .then(function (data) {
          if (!data) return;
          fill('rua', data.rua); fill('bairro', data.bairro); fill('cidade', data.cidade); fill('uf', data.uf);
          var next = form.querySelector('[name="numero"]');
          if (next && !next.value && data.rua) next.focus();
        })
        .catch(function () { /* sem CEP automático: o cliente digita */ })
        .then(function () { cep.removeAttribute('aria-busy'); });
    };
    if (cep) {
      cep.addEventListener('input', lookup); cep.addEventListener('change', lookup);
      // CEP calculado na página do produto ou no carrinho: já vem preenchido (o frete é recalculado com o carrinho real).
      var savedCep = '';
      try { savedCep = sessionStorage.getItem('sc_cep') || ''; } catch (e) { savedCep = ''; }
      if (!cep.value && /^\d{8}$/.test(savedCep)) { cep.value = savedCep.slice(0, 5) + '-' + savedCep.slice(5); lookup(); }
      cep.addEventListener('change', function () {
        var d = cep.value.replace(/\D/g, '');
        if (d.length === 8) { try { sessionStorage.setItem('sc_cep', d); } catch (e) { /* navegação privada */ } }
      });
    }

    /* "Pode me lembrar deste carrinho": só com a opção marcada; desmarcar apaga o contato guardado. */
    var lembrete = form.querySelector('[data-lembrete]');
    if (lembrete && window.fetch) {
      var enviado = '', espera = 0;
      var valor = function (n) { var el = form.querySelector('[name="' + n + '"]'); return el ? el.value : ''; };
      var enviar = function () {
        var tel = valor('telefone').replace(/\D/g, '').replace(/^55(?=\d{10,11}$)/, '');
        var dados = lembrete.checked ? { lembrete: true, nome: valor('nome'), email: valor('email'), telefone: tel } : { lembrete: false };
        if (lembrete.checked && tel.length !== 10 && tel.length !== 11) return;
        var chave = JSON.stringify(dados);
        if (chave === enviado) return;
        enviado = chave;
        fetch('/finalizar/lembrete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: chave, credentials: 'same-origin', keepalive: true })
          .catch(function () { enviado = ''; });
      };
      var depois = function () { clearTimeout(espera); espera = setTimeout(enviar, 800); };
      lembrete.addEventListener('change', enviar);
      ['nome', 'email', 'telefone'].forEach(function (n) {
        var el = form.querySelector('[name="' + n + '"]');
        if (el) { el.addEventListener('change', depois); el.addEventListener('blur', depois); }
      });
      if (lembrete.checked) enviar();
    }

    /* Cupom: Enter no campo do cupom aplica o cupom (em vez de enviar o pedido). */
    var cupom = form.querySelector('input[name="cupom"]:not([type="hidden"])');
    var aplicar = form.querySelector('button[name="acao"][value="cupom"]');
    if (cupom && aplicar) {
      cupom.addEventListener('keydown', function (event) {
        if (event.key === 'Enter') { event.preventDefault(); aplicar.click(); }
      });
    }
    /* Evita pedido duplicado por clique duplo. */
    form.addEventListener('submit', function (e) {
      var btn = e.submitter;
      if (btn && btn.value !== 'cupom') setTimeout(function () { btn.disabled = true; btn.setAttribute('aria-busy', 'true'); }, 0);
    });
  }

  /* Carrinho: botões − / + enviam a nova quantidade. */
  $$('form.qty-form').forEach(function (f) {
    $$('[data-step]', f).forEach(function (b) {
      b.addEventListener('click', function () {
        var field = $('input[name="quantidade"]', f);
        var n = (Number(field.value) || 1) + Number(b.getAttribute('data-step'));
        field.value = String(Math.max(0, Math.min(Number(field.max) || 10, n)));
        f.requestSubmit ? f.requestSubmit() : f.submit();
      });
    });
  });

  /* Retorno do carrinho (?adicionado=1) vira aviso. */
  var params = new URLSearchParams(window.location.search);
  if (params.get('adicionado') === '1') toast('Chuteira adicionada ao carrinho.');

  /* ---------- Funil próprio e anônimo: sem cookie e sem dados pessoais (server/funil.mjs) ----------
     Também deixa os eventos no window.dataLayer, no formato do GA4, para um gerenciador de tags futuro. */
  var beacon = function (data) {
    if (/^\/previa-home\//.test(location.pathname)) return;
    try {
      var body = JSON.stringify(data);
      if (navigator.sendBeacon) navigator.sendBeacon('/e', new Blob([body], { type: 'text/plain' }));
      else fetch('/e', { method: 'POST', body: body, keepalive: true, credentials: 'omit' });
    } catch (err) { /* medição nunca atrapalha a compra */ }
  };
  var cents = function (v) { return typeof v === 'number' && isFinite(v) ? Math.round(v * 100) : undefined; };
  var firstId = function (p) { return p && p.content_ids && p.content_ids[0]; };
  window.dataLayer = window.dataLayer || [];
  // Chegada por link de anúncio: a visita leva a campanha (Painel → Campanhas UTM).
  var landing = { e: 'page_view' };
  if (params.get('utm_source') && params.get('utm_campaign')) { landing.us = params.get('utm_source').slice(0, 100); landing.uc = params.get('utm_campaign').slice(0, 100); }
  beacon(landing);
  var pageEvent = document.body.getAttribute('data-analytics-event');
  if (pageEvent) {
    var pp = {};
    try { pp = JSON.parse(document.body.getAttribute('data-analytics-payload') || '{}'); } catch (err) { pp = {}; }
    window.dataLayer.push({ event: pageEvent, ecommerce: pp });
    if (pageEvent === 'view_item') beacon({ e: 'view_item', slug: firstId(pp), v: cents(pp.value) });
    if (pageEvent === 'search') beacon({ e: 'search', q: pp.search_term, n: pp.results });
    if (pageEvent === 'begin_checkout') beacon({ e: 'begin_checkout', v: cents(pp.value) });
  }
  $$('[data-track-add-to-cart]').forEach(function (form) {
    form.addEventListener('submit', function () {
      if (!form.checkValidity()) return;
      var pa = {};
      try { pa = JSON.parse(form.getAttribute('data-track-payload') || '{}'); } catch (err) { pa = {}; }
      window.dataLayer.push({ event: 'add_to_cart', ecommerce: pa });
      beacon({ e: 'add_to_cart', slug: firstId(pa), v: cents(pa.value) });
    });
  });

  /* ---------- Comparar até 3 modelos (lista guardada só neste navegador) ---------- */
  var CMP = 'sc_compare_v1';
  var readCmp = function () {
    try {
      var v = JSON.parse(localStorage.getItem(CMP) || '[]');
      return Array.isArray(v) ? v.filter(function (x) { return x && /^[a-z0-9-]{1,100}$/.test(x.slug); }).slice(0, 3) : [];
    } catch (err) { return []; }
  };
  var writeCmp = function (list) { try { localStorage.setItem(CMP, JSON.stringify(list)); } catch (err) { /* navegação privada */ } };
  var cmpHref = function (list) { return '/comparar?p=' + list.map(function (x) { return encodeURIComponent(x.slug); }).join(','); };
  var cmpBar;
  var paintCmp = function () {
    var list = readCmp();
    $$('[data-compare]').forEach(function (b) {
      var on = list.some(function (x) { return x.slug === b.getAttribute('data-compare'); });
      var card = b.classList.contains('card-compare');
      b.hidden = false;
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      var label = $('span', b);
      if (label) label.textContent = on ? (card ? 'Comparando' : 'Na comparação · remover') : (card ? 'Comparar' : 'Comparar com outros modelos');
    });
    // Sem barra na comparação, no carrinho e na finalização: nada compete com o próximo passo da compra.
    if (location.pathname === '/comparar' || /^\/(carrinho|finalizar|pedido)/.test(location.pathname)) return;
    if (!cmpBar && list.length) {
      cmpBar = document.createElement('div');
      cmpBar.className = 'compare-bar';
      cmpBar.setAttribute('role', 'region');
      cmpBar.setAttribute('aria-label', 'Comparação de modelos');
      cmpBar.innerHTML = '<div class="wrap"><p></p><span><button type="button" class="link-button" data-cmp-clear>Limpar</button><a class="button button--primary"></a></span></div>';
      document.body.appendChild(cmpBar);
      $('[data-cmp-clear]', cmpBar).addEventListener('click', function () { writeCmp([]); paintCmp(); });
    }
    if (!cmpBar) return;
    cmpBar.hidden = !list.length;
    $('p', cmpBar).textContent = list.length === 1 ? '1 modelo escolhido. Escolha mais um para comparar.' : list.length + ' modelos escolhidos para comparar.';
    var go = $('a', cmpBar);
    go.textContent = 'Comparar (' + list.length + ')';
    go.href = cmpHref(list);
  };
  $$('[data-compare]').forEach(function (b) {
    b.addEventListener('click', function () {
      var list = readCmp();
      var slug = b.getAttribute('data-compare');
      var i = list.findIndex(function (x) { return x.slug === slug; });
      if (i >= 0) list.splice(i, 1);
      else if (list.length >= 3) { toast('Você pode comparar até 3 modelos. Remova um para trocar.'); return; }
      else { list.push({ slug: slug, name: b.getAttribute('data-compare-name') || '' }); toast('Adicionado à comparação.'); }
      writeCmp(list);
      paintCmp();
    });
  });
  $$('[data-compare-remove]').forEach(function (a) {
    a.addEventListener('click', function () {
      writeCmp(readCmp().filter(function (x) { return x.slug !== a.getAttribute('data-compare-remove'); }));
    });
  });
  paintCmp();

  /* ---------- Sugestões enquanto digita na busca do topo ---------- */
  $$('#busca, #busca-m').forEach(function (input) {
    var form = input.form;
    if (!form || !window.fetch) return;
    var box = document.createElement('div');
    box.className = 'suggest';
    box.id = input.id + '-sugestoes';
    box.setAttribute('role', 'listbox');
    box.setAttribute('aria-label', 'Sugestões de busca');
    box.hidden = true;
    form.appendChild(box);
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-controls', box.id);
    input.setAttribute('aria-expanded', 'false');
    var timer, seq = 0, active = -1;
    var close = function () { box.hidden = true; active = -1; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); };
    var options = function () { return $$('[role="option"]', box); };
    var mark = function (i) {
      var opts = options();
      opts.forEach(function (o, k) { o.classList.toggle('is-active', k === i); o.setAttribute('aria-selected', k === i ? 'true' : 'false'); });
      active = i;
      if (opts[i]) input.setAttribute('aria-activedescendant', opts[i].id); else input.removeAttribute('aria-activedescendant');
    };
    input.addEventListener('input', function () {
      clearTimeout(timer);
      var q = input.value.trim();
      if (q.length < 2) { close(); return; }
      timer = setTimeout(function () {
        var mine = ++seq;
        fetch('/catalogo/sugestoes?q=' + encodeURIComponent(q), { credentials: 'same-origin' })
          .then(function (r) { return r.ok ? r.json() : { items: [] }; })
          .then(function (data) {
            if (mine !== seq) return;
            box.textContent = '';
            (data.items || []).forEach(function (it, k) {
              var a = document.createElement('a');
              a.href = it.href; a.id = box.id + '-' + k; a.setAttribute('role', 'option'); a.className = 'suggest-item';
              var b = document.createElement('b'); b.textContent = it.name;
              var sm = document.createElement('small'); sm.textContent = [it.meta, it.available ? it.price : 'Sem estoque'].filter(Boolean).join(' · ');
              a.appendChild(b); a.appendChild(sm); box.appendChild(a);
            });
            var all = document.createElement('a');
            all.className = 'suggest-all';
            all.href = data.total ? '/catalogo?q=' + encodeURIComponent(q) : '/catalogo';
            all.textContent = data.total ? 'Ver todos os ' + data.total + ' resultados' : 'Nenhum modelo encontrado. Ver o catálogo';
            box.appendChild(all);
            box.hidden = false; input.setAttribute('aria-expanded', 'true'); active = -1;
          }).catch(close);
      }, 180);
    });
    input.addEventListener('keydown', function (e) {
      var opts = options();
      if (box.hidden || !opts.length) return;
      if (e.key === 'ArrowDown') { e.preventDefault(); mark((active + 1) % opts.length); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); mark(active <= 0 ? opts.length - 1 : active - 1); }
      else if (e.key === 'Enter' && active >= 0) { e.preventDefault(); location.href = opts[active].href; }
      else if (e.key === 'Escape') close();
    });
    input.addEventListener('blur', function () { setTimeout(close, 180); });
  });

  /* ---------- Celular: a lupa do topo abre a busca com sugestões ali mesmo (sem JavaScript, o link leva ao catálogo) ---------- */
  var siteHead = $('[data-site-head]');
  var headSearch = $('.head-search');
  var topSearch = $('#busca');
  if (siteHead && headSearch && topSearch) {
    headSearch.setAttribute('role', 'button');
    headSearch.setAttribute('aria-controls', 'busca');
    headSearch.setAttribute('aria-expanded', 'false');
    var setSearch = function (open) {
      siteHead.classList.toggle('is-search', open);
      headSearch.setAttribute('aria-expanded', open ? 'true' : 'false');
    };
    headSearch.addEventListener('click', function (e) {
      if (!mobile.matches) return;
      e.preventDefault();
      var open = !siteHead.classList.contains('is-search');
      setSearch(open);
      if (open) topSearch.focus(); /* no mesmo toque: o teclado do celular abre junto */
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && siteHead.classList.contains('is-search')) { setSearch(false); headSearch.focus(); }
    });
    document.addEventListener('click', function (e) {
      if (siteHead.classList.contains('is-search') && !e.target.closest('.search, .head-search')) setSearch(false);
    });
    if (mobile.addEventListener) mobile.addEventListener('change', function () { setSearch(false); });
  }
  /* ---------- Favoritos (lista guardada só neste navegador; até 24 produtos) ---------- */
  var FAV = 'sc_fav_v1';
  var readFav = function () {
    try {
      var v = JSON.parse(localStorage.getItem(FAV) || '[]');
      return Array.isArray(v) ? v.filter(function (x) { return typeof x === 'string' && /^[a-z0-9-]{1,100}$/.test(x); }).slice(0, 24) : [];
    } catch (err) { return []; }
  };
  var writeFav = function (list) { try { localStorage.setItem(FAV, JSON.stringify(list)); } catch (err) { /* navegação privada */ } };
  var favHref = function (list) { return list.length ? '/favoritos?p=' + list.map(encodeURIComponent).join(',') : '/favoritos'; };
  var paintFav = function () {
    var list = readFav();
    $$('[data-fav]').forEach(function (b) {
      var on = list.indexOf(b.getAttribute('data-fav')) >= 0;
      b.hidden = false;
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      var name = b.getAttribute('data-fav-name') || 'produto';
      b.setAttribute('aria-label', (on ? 'Remover ' : 'Salvar ') + name + (on ? ' dos favoritos' : ' nos favoritos'));
      var label = $('span', b);
      if (label) label.textContent = on ? 'Salvo nos favoritos' : 'Salvar nos favoritos';
    });
    $$('[data-fav-count]').forEach(function (c) { c.textContent = list.length ? String(list.length) : ''; });
    $$('[data-fav-link]').forEach(function (a) { a.href = favHref(list); });
  };
  $$('[data-fav]').forEach(function (b) {
    b.addEventListener('click', function (e) {
      e.preventDefault();
      var list = readFav();
      var slug = b.getAttribute('data-fav');
      var i = list.indexOf(slug);
      if (i >= 0) { list.splice(i, 1); toast('Removido dos favoritos.'); }
      else if (list.length >= 24) { toast('Você já tem 24 favoritos. Remova um para salvar outro.'); return; }
      else { list.unshift(slug); toast('Salvo nos favoritos.'); b.classList.remove('is-pop'); void b.offsetWidth; b.classList.add('is-pop'); }
      writeFav(list);
      paintFav();
    });
  });
  /* Página /favoritos sem lista no endereço: carrega a lista guardada neste navegador. */
  if (location.pathname === '/favoritos' && !params.get('p') && readFav().length) location.replace(favHref(readFav()));
  $$('[data-fav-remove]').forEach(function (a) {
    a.addEventListener('click', function () { writeFav(readFav().filter(function (x) { return x !== a.getAttribute('data-fav-remove'); })); });
  });
  paintFav();

  /* ---------- Cards: até 5 fotos. Desktop: trocadas conforme a posição do mouse.
     Celular: deslizar o dedo na foto troca a foto (só na grade; nos carrosséis o deslize continua rolando a fileira). ---------- */
  var finePointer = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  $$('[data-card-media]').forEach(function (media) {
    var alts = $$('.card-alt', media);
    if (!alts.length) return;
    var dots = $$('.card-dots i', media);
    var total = alts.length + 1;
    var shown = 0;
    var show = function (i) {
      if (i === shown) return;
      shown = i;
      alts.forEach(function (img, k) { img.classList.toggle('is-on', k === i - 1); });
      media.classList.toggle('is-alt', i > 0);
      dots.forEach(function (d, k) { d.classList.toggle('is-on', k === i); });
    };
    if (finePointer) {
      media.addEventListener('pointermove', function (e) {
        var r = media.getBoundingClientRect();
        show(Math.min(alts.length, Math.max(0, Math.floor((e.clientX - r.left) / r.width * total))));
      });
      media.addEventListener('pointerleave', function () { show(0); });
      return;
    }
    if (media.closest('.products--rail')) return;
    media.classList.add('is-swipe');
    var x0 = null, y0 = 0, swiped = false;
    media.addEventListener('touchstart', function (e) {
      if (e.touches.length !== 1) { x0 = null; return; }
      x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; swiped = false;
    }, { passive: true });
    media.addEventListener('touchend', function (e) {
      if (x0 == null) return;
      var dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0;
      x0 = null;
      if (Math.abs(dx) < 30 || Math.abs(dx) < Math.abs(dy) * 1.2) return;
      swiped = true;
      show((shown + (dx < 0 ? 1 : -1) + total) % total);
    }, { passive: true });
    /* Um deslize não abre o produto; um toque simples continua abrindo. */
    media.addEventListener('click', function (e) { if (swiped) { e.preventDefault(); e.stopPropagation(); swiped = false; } }, true);
  });

  /* ---------- Mega menu: Esc fecha (o painel abre por hover/foco, sem JavaScript) ---------- */
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    var open = document.activeElement && document.activeElement.closest && document.activeElement.closest('[data-nav-group]');
    if (open) { var top = $('.nav-top', open); if (top) { top.focus(); open.classList.add('is-closed'); } }
  });
  $$('[data-nav-group]').forEach(function (g) {
    g.addEventListener('pointerleave', function () { g.classList.remove('is-closed'); });
    g.addEventListener('focusout', function (e) { if (!g.contains(e.relatedTarget)) g.classList.remove('is-closed'); });
  });

  /* ---------- Calcular entrega pelo CEP (produto e carrinho): cotação do servidor, a mesma da finalização ---------- */
  var CEP_KEY = 'sc_cep';
  var cepStore = {
    get: function () { try { return sessionStorage.getItem(CEP_KEY) || ''; } catch (e) { return ''; } },
    set: function (d) { try { sessionStorage.setItem(CEP_KEY, d); } catch (e) { /* navegação privada */ } }
  };
  var maskCep = function (value) {
    var d = String(value || '').replace(/\D/g, '').slice(0, 8);
    return d.length > 5 ? d.slice(0, 5) + '-' + d.slice(5) : d;
  };
  $$('[data-ship-calc]').forEach(function (box) {
    var f = $('form', box);
    var out = $('[data-ship-out]', box);
    var input = f && $('input[name="cep"]', f);
    if (!f || !out || !input) return;
    var cart = box.getAttribute('data-origem') === 'carrinho';
    var buy = cart ? null : $('#comprar');
    box.hidden = false;
    var shown = '';   // parâmetros da cotação exibida (CEP + item + numeração + quantidade)
    var seq = 0;
    var timer;
    var params = function (digits) {
      var q = new URLSearchParams({ cep: digits });
      if (cart) { q.set('origem', 'carrinho'); return q; }
      var slug = buy && $('input[name="slug"]', buy);
      var size = buy && $('input[name="variante"]:checked', buy);
      var qty = buy && $('input[name="quantidade"]', buy);
      q.set('slug', slug ? slug.value : '');
      if (size) q.set('variante', size.value);
      q.set('quantidade', String(Math.max(1, Math.min(10, Number(qty && qty.value) || 1))));
      return q;
    };
    var message = function (text, error) {
      out.textContent = '';
      var p = document.createElement('p');
      p.className = error ? 'ship-error' : 'ship-place';
      p.textContent = text;
      out.appendChild(p);
    };
    var render = function (data) {
      out.textContent = '';
      var head = document.createElement('p');
      head.className = 'ship-place';
      var item = data.itens && data.itens[0];
      var what = cart ? 'os itens do carrinho' : (item && item.numeracao && item.numeracao !== 'Único' ? item.numeracao + ' · ' : '') + item.quantidade + (item.quantidade === 1 ? ' unidade' : ' unidades');
      head.textContent = 'Entrega para ' + (data.local ? data.local.cidade + (data.local.uf ? '/' + data.local.uf : '') + ' · ' : '') + 'CEP ' + data.cep + ' (' + what + '):';
      out.appendChild(head);
      var ul = document.createElement('ul');
      data.opcoes.forEach(function (o) {
        var li = document.createElement('li');
        var name = document.createElement('b'); name.textContent = o.nome;
        var price = document.createElement('strong'); price.textContent = o.preco;
        var days = document.createElement('span'); days.textContent = o.prazo;
        li.appendChild(name); li.appendChild(document.createTextNode(' · '));
        li.appendChild(price); li.appendChild(document.createTextNode(' · '));
        li.appendChild(days);
        if (o.previsao && o.previsao.texto) {
          var eta = document.createElement('small'); eta.className = 'ship-eta'; eta.textContent = o.previsao.texto;
          li.appendChild(eta);
        }
        if (o.gratis) li.className = 'is-free';
        ul.appendChild(li);
      });
      out.appendChild(ul);
      var note = document.createElement('small');
      note.className = 'ship-help';
      note.textContent = 'Datas para pagamento confirmado hoje. A transportadora entrega também aos sábados e domingos; só feriados nacionais não contam. Você escolhe a entrega na finalização.';
      out.appendChild(note);
    };
    var quote = function (focusOnError) {
      var digits = input.value.replace(/\D/g, '');
      if (digits.length !== 8) {
        input.setAttribute('aria-invalid', 'true');
        message('Digite um CEP com 8 números.', true);
        if (focusOnError) input.focus();
        return;
      }
      input.removeAttribute('aria-invalid');
      input.value = maskCep(digits);
      var q = params(digits);
      var key = q.toString();
      var mine = ++seq;
      box.setAttribute('aria-busy', 'true');
      message('Calculando a entrega…');
      fetch('/frete/cotacao?' + key, { headers: { Accept: 'application/json' }, credentials: 'same-origin' })
        .then(function (r) {
          return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, status: r.status, data: d }; });
        })
        .then(function (res) {
          if (mine !== seq) return;
          if (!res.ok || !res.data.opcoes) {
            shown = '';
            if (res.data.erro === 'cep') input.setAttribute('aria-invalid', 'true');
            message(res.status === 429 ? 'Muitas consultas seguidas. Aguarde um minuto e tente de novo.' : (res.data.mensagem || 'Não foi possível calcular agora. Tente de novo.'), true);
            return;
          }
          cepStore.set(digits);
          shown = key;
          render(res.data);
        })
        .catch(function () { if (mine === seq) { shown = ''; message('Sem conexão para calcular agora. Tente de novo.', true); } })
        .then(function () { if (mine === seq) box.removeAttribute('aria-busy'); });
    };
    input.addEventListener('input', function () {
      var masked = maskCep(input.value);
      if (masked !== input.value) input.value = masked;
      input.removeAttribute('aria-invalid');
      // CEP diferente do cotado: a cotação antiga deixa de valer.
      if (shown && shown.indexOf('cep=' + masked.replace(/\D/g, '') + '&') !== 0) { shown = ''; seq++; out.textContent = ''; }
    });
    f.addEventListener('submit', function (e) { e.preventDefault(); quote(true); });
    // Numeração ou quantidade mudou: invalida a cotação exibida e recalcula para a nova escolha.
    var changed = function () {
      if (!shown && !out.textContent) return;
      var digits = input.value.replace(/\D/g, '');
      if (digits.length !== 8 || params(digits).toString() === shown) return;
      shown = ''; seq++;
      message('A escolha mudou. Atualizando a entrega…');
      clearTimeout(timer);
      timer = setTimeout(function () { quote(false); }, 350);
    };
    if (buy) {
      buy.addEventListener('change', changed);
      buy.addEventListener('input', changed);
      buy.addEventListener('click', function (e) { if (e.target.closest && e.target.closest('[data-step]')) setTimeout(changed, 0); });
    }
    // CEP já informado nesta sessão (produto, carrinho ou finalização): calcula de novo com a escolha atual.
    var saved = cepStore.get();
    if (/^\d{8}$/.test(saved) && !input.value) { input.value = maskCep(saved); quote(false); }
  });

  // Pix copia e cola: copia o código com um toque (sem JavaScript o campo continua selecionável).
  $$('[data-copy-pix]').forEach(function (btn) {
    var field = document.getElementById(btn.getAttribute('aria-controls'));
    if (!field) return;
    var label = btn.querySelector('[data-copy-label]') || btn;
    var original = label.textContent;
    btn.hidden = false;
    btn.addEventListener('click', function () {
      var done = function (ok) {
        label.textContent = ok ? 'Código copiado!' : 'Selecione e copie o código';
        btn.classList.toggle('is-copied', ok);
        setTimeout(function () { label.textContent = original; btn.classList.remove('is-copied'); }, 2500);
      };
      var fallback = function () {
        field.focus(); field.select(); field.setSelectionRange(0, field.value.length);
        var ok = false;
        try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
        done(ok);
      };
      if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(field.value).then(function () { done(true); }, fallback);
      else fallback();
    });
  });
  /* Cadastro de leads (rodapé): envia sem recarregar; sem JavaScript, o formulário faz POST normal. */
  $$('[data-lead-form]').forEach(function (form) {
    var msg = $('[data-lead-msg]', form);
    var pagina = $('[data-lead-pagina]', form);
    if (pagina) pagina.value = location.pathname;
    var show = function (text, ok) { if (!msg) return; msg.textContent = text; msg.className = 'lead-msg ' + (ok ? 'is-ok' : 'is-erro'); };
    var params = new URLSearchParams(location.search);
    if (params.get('lead') === 'ok') { show('Pronto! Você vai receber lançamentos e ofertas em primeira mão.', true); form.classList.add('is-done'); }
    else if (params.get('lead') === 'erro') show('Não foi possível cadastrar. Confira os dados e tente de novo.', false);
    form.addEventListener('submit', function (event) {
      if (!window.fetch || !window.FormData) return;
      event.preventDefault();
      var email = form.elements.email, whats = form.elements.whatsapp, aceite = form.elements.consentimento;
      var invalid = function (field, text) { if (field !== aceite) field.setAttribute('aria-invalid', 'true'); field.focus(); show(text, false); };
      email.removeAttribute('aria-invalid'); whats.removeAttribute('aria-invalid');
      var e = email.value.trim(), w = whats.value.replace(/\D/g, '');
      if (!e && !w) return invalid(email, 'Informe seu e-mail ou WhatsApp.');
      if (e && !/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(e)) return invalid(email, 'Confira o e-mail informado.');
      if (w && !/^(55)?[1-9][0-9]9?[0-9]{8}$/.test(w)) return invalid(whats, 'Confira o WhatsApp: DDD + número.');
      if (!aceite.checked) return invalid(aceite, 'Marque a autorização de contato para receber as ofertas.');
      var button = $('button[type=submit]', form);
      button.disabled = true;
      fetch(form.action, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams(new FormData(form)).toString() })
        .then(function (res) { return res.json().catch(function () { return {}; }).then(function (data) { return { ok: res.ok && data.ok, data: data }; }); })
        .then(function (r) {
          button.disabled = false;
          if (r.ok) {
            show(r.data.mensagem || 'Cadastro feito!', true);
            form.classList.add('is-done');
            if (window.sportsTrack) window.sportsTrack('generate_lead', { currency: 'BRL', value: 0 });
          } else show(r.data.mensagem || 'Não foi possível cadastrar agora. Tente de novo.', false);
        })
        .catch(function () { button.disabled = false; show('Sem conexão. Tente de novo.', false); });
    });
  });

  /* Primeira visita: guarda UTM e ttclid do primeiro acesso (vão junto com o WhatsApp do pop-up). */
  var FIRST = 'sc_first';
  var store = { get: function (k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } },
    set: function (k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* modo privado */ } } };
  (function () {
    var q = new URLSearchParams(location.search);
    var first = store.get(FIRST);
    var utm = {}; var has = false;
    ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'ttclid'].forEach(function (k) { var v = q.get(k); if (v) { utm[k] = v.slice(0, 200); has = true; } });
    // Primeiro acesso, ou primeiro acesso com campanha depois de visitas sem campanha.
    if (!first || (has && !first.has)) store.set(FIRST, { has: has, utm: utm, pagina: location.pathname, em: Date.now() });
  })();

  /* Brinde ganho no carrinho: confetes uma vez por brinde (some sozinho; sem animação para quem prefere menos movimento). */
  (function () {
    var box = $('[data-gift-won]');
    if (!box) return;
    var key = 'sc_brinde_festa', sku = box.getAttribute('data-gift-won');
    try { if (sessionStorage.getItem(key) === sku) return; sessionStorage.setItem(key, sku); } catch (e) { /* sem storage: festeja mesmo assim */ }
    if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    var layer = document.createElement('div');
    layer.className = 'confetti';
    layer.setAttribute('aria-hidden', 'true');
    var colors = ['#FFD84D', '#16A34A', '#2563EB', '#EF4444', '#F97316', '#FFFFFF'];
    for (var i = 0; i < 90; i++) {
      var p = document.createElement('i');
      p.style.setProperty('--x', (Math.random() * 100).toFixed(1) + 'vw');
      p.style.setProperty('--dx', ((Math.random() - 0.5) * 30).toFixed(1) + 'vw');
      p.style.setProperty('--r', Math.round(Math.random() * 720 - 360) + 'deg');
      p.style.setProperty('--d', (1.6 + Math.random() * 1.4).toFixed(2) + 's');
      p.style.setProperty('--w', (Math.random() * 0.35).toFixed(2) + 's');
      p.style.setProperty('--c', colors[i % colors.length]);
      layer.appendChild(p);
    }
    document.body.appendChild(layer);
    box.classList.add('is-celebrating');
    setTimeout(function () { layer.remove(); box.classList.remove('is-celebrating'); }, 3600);
  })();

  /* Tabela de medidas: abre a janela (sem JavaScript o link leva ao guia) e destaca a numeração escolhida. */
  (function () {
    var dialog = $('[data-size-chart]');
    if (!dialog || typeof dialog.showModal !== 'function') return;
    var mark = function () {
      var sel = document.querySelector('.size-option input:checked');
      var size = sel ? sel.value.split('|')[0] : '';
      dialog.querySelectorAll('[data-chart-size]').forEach(function (tr) { tr.classList.toggle('is-on', tr.getAttribute('data-chart-size') === size); });
    };
    document.addEventListener('click', function (e) {
      var link = e.target.closest && e.target.closest('[data-size-chart-open]');
      if (!link) return;
      e.preventDefault(); mark(); dialog.showModal();
    });
    dialog.addEventListener('click', function (e) { if (e.target === dialog) dialog.close(); });
  })();

  /* Pop-up "Ganhe 15% OFF" (WhatsApp). */
  (function () {
    var dialog = $('[data-wpop]');
    if (!dialog || typeof dialog.showModal !== 'function') return;
    var KEY = 'sc_wpop';
    var WEEK = 7 * 24 * 60 * 60 * 1000;
    var state = store.get(KEY) || {};
    var hasCoupon = /(?:^|;\s*)sc_cupom=[A-Z0-9]{3,}/.test(document.cookie);
    var blocked = /^\/(carrinho|finalizar|pedido|checkout|admin|rastreio)(\/|$)/.test(location.pathname);
    if (state.enviado || hasCoupon || blocked || (state.fechado && Date.now() - state.fechado < WEEK)) return;
    var opened = false;
    var open = function () {
      if (opened) return;
      // Não interrompe quem está com outro diálogo aberto (fotos, consentimento, menu); tenta de novo em seguida.
      if (document.querySelector('dialog[open]') || document.querySelector('.consent:not([hidden])')) { setTimeout(open, 4000); return; }
      opened = true;
      window.removeEventListener('scroll', onScroll);
      dialog.showModal();
    };
    var onScroll = function () {
      var max = document.documentElement.scrollHeight - innerHeight;
      if (max > 0 && scrollY / max >= 0.6) open();
    };
    setTimeout(open, 8000);
    window.addEventListener('scroll', onScroll, { passive: true });

    var done = false;
    var close = function () { if (dialog.open) dialog.close(); };
    dialog.addEventListener('close', function () { if (!done) store.set(KEY, { fechado: Date.now() }); });
    // Toque fora do cartão fecha.
    dialog.addEventListener('click', function (e) { if (e.target === dialog) close(); });
    $$('[data-wpop-close]', dialog).forEach(function (b) { b.addEventListener('click', close); });

    var form = $('[data-wpop-form]', dialog);
    var input = form.elements.whatsapp;
    var msg = $('[data-wpop-msg]', dialog);
    // Máscara (11) 91234-5678 / (11) 3456-7890.
    input.addEventListener('input', function () {
      var d = input.value.replace(/\D/g, '');
      if (d.length > 11 && d.indexOf('55') === 0) d = d.slice(2);
      d = d.slice(0, 11);
      var out = d;
      if (d.length > 2) out = '(' + d.slice(0, 2) + ') ' + d.slice(2);
      if (d.length > 6) out = '(' + d.slice(0, 2) + ') ' + (d.length === 11 ? d.slice(2, 7) + '-' + d.slice(7) : d.slice(2, 6) + '-' + d.slice(6));
      input.value = out;
      input.removeAttribute('aria-invalid'); msg.textContent = '';
    });
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var d = input.value.replace(/\D/g, '');
      if (!/^[1-9][0-9]9?[0-9]{8}$/.test(d)) {
        input.setAttribute('aria-invalid', 'true'); input.focus();
        msg.textContent = 'Digite o WhatsApp com DDD (10 ou 11 números).';
        return;
      }
      var first = store.get(FIRST) || {};
      var body = new URLSearchParams({ whatsapp: d, pagina: location.pathname, site: form.elements.site.value });
      Object.keys(first.utm || {}).forEach(function (k) { body.set(k, first.utm[k]); });
      var button = $('button[type=submit]', form);
      button.disabled = true;
      fetch(form.action, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: body.toString() })
        .then(function (res) { return res.json().catch(function () { return {}; }).then(function (data) { return { ok: res.ok && data.ok, data: data }; }); })
        .then(function (r) {
          button.disabled = false;
          if (!r.ok) { msg.textContent = r.data.mensagem || 'Não foi possível enviar agora. Tente de novo.'; return; }
          done = true;
          store.set(KEY, { enviado: Date.now() });
          var c = r.data;
          $('[data-wpop-form-step]', dialog).hidden = true;
          $('[data-wpop-ok-step]', dialog).hidden = false;
          var title = $('[data-wpop-ok-title]', dialog), text = $('[data-wpop-ok-text]', dialog);
          if (c.cupom) {
            title.textContent = 'Cupom ' + c.cupom + ' aplicado ✅';
            text.textContent = 'O desconto' + (c.percentual ? ' de ' + c.percentual + '%' : '') + ' entra sozinho no carrinho' +
              (c.minimo_centavos ? ' em compras acima de ' + (c.minimo_centavos / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 0 }) : '') + '.';
          } else {
            title.textContent = 'Cadastro feito ✅';
            text.textContent = 'Em breve você recebe nossas ofertas no WhatsApp.';
          }
          title.focus();
          if (window.sportsTrack) window.sportsTrack('generate_lead', { currency: 'BRL', value: 0, content_name: 'popup_whatsapp' });
        })
        .catch(function () { button.disabled = false; msg.textContent = 'Sem conexão. Tente de novo.'; });
    });
  })();

  /* Galeria "Quem comprou, recebeu": vídeos sem som tocam só enquanto aparecem; lightbox com arrastar. */
  (function () {
    var autos = $$('video[data-cv-auto]');
    var still = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (autos.length && 'IntersectionObserver' in window && !still) {
      var io = new IntersectionObserver(function (entries) {
        entries.forEach(function (e) {
          var v = e.target;
          if (e.isIntersecting && e.intersectionRatio >= 0.6) { var p = v.play(); if (p && p.catch) p.catch(function () {}); }
          else if (!v.paused) v.pause();
        });
      }, { threshold: [0, 0.6] });
      autos.forEach(function (v) { io.observe(v); });
    }
    $$('[data-cv-gallery]').forEach(function (root) {
      var box = $('[data-cv-lightbox]', root);
      if (!box || typeof box.showModal !== 'function') return;
      var track = $('[data-cv-track]', box);
      var slides = $$('[data-cv-slide]', box);
      var current = function () { return Math.round(track.scrollLeft / Math.max(1, track.clientWidth)); };
      var pauseAll = function () { $$('video', box).forEach(function (v) { if (!v.paused) v.pause(); }); };
      var go = function (i, smooth) {
        i = Math.max(0, Math.min(slides.length - 1, i));
        track.scrollTo({ left: i * track.clientWidth, behavior: smooth ? 'smooth' : 'auto' });
      };
      $$('[data-cv-open]', root).forEach(function (b) {
        b.addEventListener('click', function () {
          var i = Number(b.getAttribute('data-cv-open')) || 0;
          box.showModal();
          go(i, false);
        });
      });
      var t = null;
      track.addEventListener('scroll', function () { clearTimeout(t); t = setTimeout(pauseAll, 120); }, { passive: true });
      $$('[data-cv-step]', box).forEach(function (b) { b.addEventListener('click', function () { go(current() + Number(b.getAttribute('data-cv-step')), true); }); });
      box.addEventListener('keydown', function (e) {
        if (e.key === 'ArrowRight') { e.preventDefault(); go(current() + 1, true); }
        if (e.key === 'ArrowLeft') { e.preventDefault(); go(current() - 1, true); }
      });
      $('[data-cv-close]', box).addEventListener('click', function () { box.close(); });
      // Toque no fundo (fora da foto/legenda) fecha.
      box.addEventListener('click', function (e) { if (e.target === box || e.target.classList.contains('cv-slide-media') || e.target.classList.contains('cv-slide')) box.close(); });
      box.addEventListener('close', pauseAll);
    });
  })();

  /* Faixas com setas (categorias em bolinhas): setas só quando há mais itens do que cabem. */
  $$('[data-rail]').forEach(function (rail) {
    var track = $('[data-rail-track]', rail);
    var prev = $('[data-rail-step="-1"]', rail), next = $('[data-rail-step="1"]', rail);
    if (!track || !prev || !next) return;
    var update = function () {
      var max = track.scrollWidth - track.clientWidth;
      var show = max > 4;
      prev.hidden = next.hidden = !show;
      prev.disabled = track.scrollLeft <= 4;
      next.disabled = track.scrollLeft >= max - 4;
    };
    [prev, next].forEach(function (b) {
      b.addEventListener('click', function () { track.scrollBy({ left: Number(b.getAttribute('data-rail-step')) * Math.max(160, track.clientWidth * 0.8), behavior: 'smooth' }); });
    });
    track.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    update();
  });

  /* "Leve mais, pague menos": tocar numa opção define a quantidade; o preço acompanha a numeração escolhida.
     Mesmas regras do carrinho (a maior campanha de desconto atingida; nunca soma). O servidor recalcula tudo. */
  $$('[data-volume]').forEach(function (box) {
    var rules = [];
    try { rules = JSON.parse(box.getAttribute('data-volume')) || []; } catch (e) { return; }
    var form = document.getElementById('comprar');
    var qty = form && form.elements.quantidade;
    var opts = $$('[data-vol-qty]', box);
    var money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
    var totalFor = function (n, unit) {
      var total = n * unit, d = 0;
      rules.forEach(function (r) {
        if (n < r.q || total < r.s) return;
        var x = r.b === 'percent' ? Math.floor(total * r.v / 100) : Math.min(r.v, total);
        if (x > d) d = x;
      });
      return total - Math.min(d, Math.max(total - 1, 0));
    };
    var paint = function (unit) {
      opts.forEach(function (o) {
        var n = Number(o.getAttribute('data-vol-qty')), t = totalFor(n, unit);
        o.querySelector('[data-vol-total]').textContent = money.format(t / 100);
        o.querySelector('[data-vol-each]').textContent = n > 1 && t < n * unit ? money.format(Math.floor(t / n) / 100) + ' cada' : '';
      });
    };
    var mark = function () {
      var n = qty ? Number(qty.value) || 1 : 1;
      opts.forEach(function (o) { o.setAttribute('aria-pressed', String(Number(o.getAttribute('data-vol-qty')) === n)); });
    };
    opts.forEach(function (o) {
      o.addEventListener('click', function () {
        if (!qty) return;
        qty.value = o.getAttribute('data-vol-qty');
        qty.dispatchEvent(new Event('input', { bubbles: true }));
        qty.dispatchEvent(new Event('change', { bubbles: true }));
        mark();
      });
    });
    if (form) {
      form.addEventListener('change', function (e) {
        if (e.target.name === 'variante') { var c = Number(e.target.getAttribute('data-cents')); if (c) paint(c); }
        mark();
      });
      form.addEventListener('input', mark);
      form.addEventListener('click', function (e) { if (e.target.closest('[data-step]')) setTimeout(mark, 0); });
    }
    mark();
  });

  /* Comprar pelo WhatsApp: a mensagem leva o produto, a numeração escolhida, a quantidade e o link. */
  $$('[data-whats-buy]').forEach(function (link) {
    var form = link.closest('form');
    if (!form) return;
    var update = function () {
      var picked = $('input[name="variante"]:checked', form);
      var qty = form.elements.quantidade ? Number(form.elements.quantidade.value) || 1 : 1;
      var size = picked ? picked.value.split('|') : null;
      var text = 'Olá! Quero comprar o produto ' + link.getAttribute('data-whats-product') +
        (size && size[0] !== 'Único' ? ', ' + size[0] + (size[1] && size[1] !== 'Única' ? ' (' + size[1] + ')' : '') : '') + (qty > 1 ? ', ' + qty + ' unidades' : '') + '. ' + location.origin + link.getAttribute('data-whats-link');
      try { var url = new URL(link.href); url.searchParams.set('text', text); link.href = url.toString(); } catch (e) { /* link inválido: mantém */ }
    };
    form.addEventListener('change', update);
    form.addEventListener('input', update);
    form.addEventListener('click', function (e) { if (e.target.closest('[data-step]')) setTimeout(update, 0); });
    link.addEventListener('click', function () { update(); if (window.sportsTrack) window.sportsTrack('contact', { content_name: 'comprar_whatsapp' }); });
    update();
  });
})();
