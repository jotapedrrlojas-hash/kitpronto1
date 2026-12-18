/* SportsChuteiras — consentimento de cookies e medição condicionada.
   Nenhuma ferramenta não essencial é carregada antes da escolha do visitante. */
(function () {
  'use strict';
  var KEY = 'sports_consent_v1';
  var banner = document.querySelector('[data-consent]');
  var dialog = document.querySelector('[data-consent-dialog]');

  function read() {
    try {
      var raw = localStorage.getItem(KEY);
      if (!raw) return null;
      var value = JSON.parse(raw);
      if (!value || typeof value !== 'object') return null;
      return { analytics: value.analytics === true, marketing: value.marketing === true, at: value.at || null };
    } catch (error) { return null; }
  }
  function save(prefs) {
    var value = { analytics: !!prefs.analytics, marketing: !!prefs.marketing, at: new Date().toISOString() };
    try { localStorage.setItem(KEY, JSON.stringify(value)); } catch (error) { /* navegação privada */ }
    consent = value;
    mirror(value);
    if (banner) banner.hidden = true;
    if (dialog && dialog.open) dialog.close();
    document.dispatchEvent(new CustomEvent('sports:consent', { detail: value }));
    loadAnalytics(value);
    return value;
  }

  /* Espelho da escolha num cookie próprio (sc_consent), para o servidor da loja respeitar o mesmo consentimento
     na API de Conversões da Meta. Guarda só "a1m0"/"a0m1"/…: nenhuma informação pessoal. */
  function mirror(prefs) {
    try {
      document.cookie = 'sc_consent=a' + (prefs.analytics ? 1 : 0) + 'm' + (prefs.marketing ? 1 : 0) +
        '; Path=/; Max-Age=31536000; SameSite=Lax' + (location.protocol === 'https:' ? '; Secure' : '');
    } catch (error) { /* sem cookies: o servidor não envia nada */ }
  }

  function setChecks(prefs) {
    document.querySelectorAll('[data-consent-category]').forEach(function (input) {
      input.checked = prefs ? prefs[input.getAttribute('data-consent-category')] === true : false;
    });
  }

  var consent = read();
  if (consent) mirror(consent);
  if (banner && !consent) { banner.hidden = false; setChecks({ analytics: true, marketing: true }); }
  if (banner) {
    var accept = banner.querySelector('[data-consent-accept]');
    var reject = banner.querySelector('[data-consent-reject]');
    var settings = banner.querySelector('[data-consent-settings]');
    if (accept) accept.addEventListener('click', function () { save({ analytics: true, marketing: true }); });
    if (reject) reject.addEventListener('click', function () { save({ analytics: false, marketing: false }); });
    if (settings) settings.addEventListener('click', function () {
      setChecks(consent || { analytics: false, marketing: false });
      if (dialog && dialog.showModal) dialog.showModal();
    });
  }
  if (dialog) {
    var saveButton = dialog.querySelector('[data-consent-save]');
    if (saveButton) saveButton.addEventListener('click', function () {
      var prefs = {};
      document.querySelectorAll('[data-consent-category]').forEach(function (input) {
        prefs[input.getAttribute('data-consent-category')] = input.checked;
      });
      save(prefs);
    });
  }
  document.querySelectorAll('[data-cookie-preferences]').forEach(function (trigger) {
    trigger.addEventListener('click', function (event) {
      event.preventDefault();
      setChecks(consent || { analytics: false, marketing: false });
      if (dialog && dialog.showModal) dialog.showModal();
      else if (banner) banner.hidden = false;
    });
  });

  /* ---------- Medição ---------- */
  var meta = document.querySelector('meta[name="sports-analytics"]');
  var config = {};
  if (meta) {
    meta.getAttribute('content').split('&').forEach(function (pair) {
      var index = pair.indexOf('=');
      if (index > 0) config[pair.slice(0, index)] = decodeURIComponent(pair.slice(index + 1));
    });
  }
  var loaded = {};
  function inject(src) {
    if (loaded[src]) return;
    loaded[src] = true;
    var script = document.createElement('script');
    script.src = src;
    script.async = true;
    document.head.appendChild(script);
  }
  function loadAnalytics(prefs) {
    if (!prefs) return;
    var measurementOn = prefs.analytics || prefs.marketing;
    if (measurementOn && config.ga4) {
      inject('https://www.googletagmanager.com/gtag/js?id=' + encodeURIComponent(config.ga4));
      window.dataLayer = window.dataLayer || [];
      window.gtag = function () { window.dataLayer.push(arguments); };
      window.gtag('js', new Date());
      window.gtag('config', config.ga4, { anonymize_ip: true });
    }
    if (measurementOn && config.meta) {
      window.fbq = window.fbq || function () { window.fbq.callMethod ? window.fbq.callMethod.apply(window.fbq, arguments) : window.fbq.queue.push(arguments); };
      if (!window._fbq) window._fbq = window.fbq;
      window.fbq.queue = window.fbq.queue || [];
      window.fbq.loaded = true;
      window.fbq.version = '2.0';
      inject('https://connect.facebook.net/en_US/fbevents.js');
      window.fbq('init', config.meta);
      window.fbq('track', 'PageView');
    }
    if (prefs.marketing && config.tiktok && !window.ttq) {
      // Carregador compatível com o snippet oficial do TikTok Pixel.
      window.TiktokAnalyticsObject = 'ttq';
      var ttq = window.ttq = window.ttq || [];
      var methods = ['page', 'track', 'identify', 'instances', 'debug', 'on', 'off', 'once', 'ready', 'alias', 'group', 'enableCookie', 'disableCookie'];
      ttq.methods = methods;
      ttq.setAndDefer = function (target, method) {
        target[method] = function () { target.push([method].concat(Array.prototype.slice.call(arguments, 0))); };
      };
      for (var i = 0; i < methods.length; i++) ttq.setAndDefer(ttq, methods[i]);
      ttq.instance = function (id) {
        var queue = ttq._i[id] || [];
        for (var j = 0; j < methods.length; j++) ttq.setAndDefer(queue, methods[j]);
        return queue;
      };
      ttq.load = function (id) {
        var url = 'https://analytics.tiktok.com/i18n/pixel/events.js';
        ttq._i = ttq._i || {};
        ttq._i[id] = [];
        ttq._i[id]._u = url;
        ttq._t = ttq._t || {};
        ttq._t[id] = +new Date();
        var tag = document.createElement('script');
        tag.async = true;
        tag.src = url + '?sdkid=' + encodeURIComponent(id) + '&lib=ttq';
        document.head.appendChild(tag);
      };
      ttq.load(config.tiktok);
      ttq.page();
    }
  }
  function track(name, data) {
    var current = read();
    if (!current) return;
    if ((name === 'purchase' || name === 'add_to_cart') && !(current.analytics || current.marketing)) return;
    // event_id: o mesmo enviado pelo servidor (API de Conversões), para a Meta contar o evento uma vez só.
    var payload = {}, eventId = '';
    Object.keys(data || {}).forEach(function (k) { if (k === 'event_id') eventId = data[k]; else payload[k] = data[k]; });
    if (window.gtag) window.gtag('event', name, payload);
    var fbName = name === 'view_item' ? 'ViewContent' : name === 'add_to_cart' ? 'AddToCart' : name === 'begin_checkout' ? 'InitiateCheckout' : name === 'purchase' ? 'Purchase' : name === 'search' ? 'Search' : name === 'generate_lead' ? 'Lead' : name;
    if (window.fbq) { if (eventId) window.fbq('track', fbName, payload, { eventID: eventId }); else window.fbq('track', fbName, payload); }
    var tiktokName = { view_item: 'ViewContent', add_to_cart: 'AddToCart', begin_checkout: 'InitiateCheckout', purchase: 'CompletePayment', search: 'Search', generate_lead: 'SubmitForm' }[name] || name;
    if (window.ttq && config.tiktok && window.ttq.instance) {
      // Mesmo event_id da Events API (servidor), para o TikTok contar uma vez só.
      if (eventId) window.ttq.instance(config.tiktok).track(tiktokName, payload, { event_id: eventId }); else window.ttq.instance(config.tiktok).track(tiktokName, payload);
      // Cadastro: além de SubmitForm, o evento padrão "Lead".
      if (name === 'generate_lead') window.ttq.instance(config.tiktok).track('Lead', payload);
    }
  }
  window.sportsTrack = track;

  if (consent) loadAnalytics(consent);
  document.addEventListener('sports:consent', function () { /* já tratado em save() */ });

  /* Eventos declarados pela página, sempre após consentimento. */
  var pageEvent = document.body.getAttribute('data-analytics-event');
  if (pageEvent) {
    var payload = {};
    try { payload = JSON.parse(document.body.getAttribute('data-analytics-payload') || '{}'); } catch (error) { payload = {}; }
    // Compra: conta uma vez por pedido neste navegador (a página do pedido pode ser recarregada).
    var once = pageEvent === 'purchase' && payload.transaction_id ? 'sc_compra_' + payload.transaction_id : '';
    var seen = false;
    try { seen = Boolean(once && window.localStorage.getItem(once)); } catch (error) { seen = false; }
    if (read() && !seen) {
      track(pageEvent, payload);
      try { if (once) window.localStorage.setItem(once, '1'); } catch (error) { /* sem armazenamento: segue */ }
    }
  }
  document.querySelectorAll('[data-track-add-to-cart]').forEach(function (form) {
    form.addEventListener('submit', function () {
      var data = {};
      try { data = JSON.parse(form.getAttribute('data-track-payload') || '{}'); } catch (error) { data = {}; }
      // Mesmo ID no navegador e no servidor (o servidor lê o campo evento_id ao adicionar ao carrinho).
      var id = 'cart-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
      var field = form.querySelector('input[name="evento_id"]');
      if (!field) { field = document.createElement('input'); field.type = 'hidden'; field.name = 'evento_id'; form.appendChild(field); }
      field.value = id;
      data.event_id = id;
      track('add_to_cart', data);
    });
  });
  document.querySelectorAll('[data-track-begin-checkout]').forEach(function (link) {
    link.addEventListener('click', function () { track('begin_checkout', { currency: 'BRL' }); });
  });
  /* "purchase" só deve ser disparado pela página de pedido pago, com confirmação do provedor —
     nunca pela criação do pedido. Não há checkout real ativo nesta versão. */
})();
