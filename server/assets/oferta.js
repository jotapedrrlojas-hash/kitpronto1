/* SportsChuteiras — pré-página de oferta (/oferta): quiz passo a passo.
   Melhoria progressiva: sem JavaScript, as duas perguntas aparecem juntas e o botão envia o formulário. */
(function () {
  'use strict';
  var form = document.querySelector('[data-quiz]');
  if (!form) return;
  var steps = form.querySelectorAll('[data-quiz-step]');
  var stepN = form.querySelector('[data-quiz-step-n]');
  var back = form.querySelector('[data-quiz-back]');
  var calm = window.matchMedia('(prefers-reduced-motion: reduce)');
  var sent = false;

  var show = function (n, focus) {
    Array.prototype.forEach.call(steps, function (s) { s.hidden = s.getAttribute('data-quiz-step') !== String(n); });
    if (stepN) stepN.textContent = String(n);
    if (back) back.hidden = n === 1;
    form.setAttribute('data-quiz-at', String(n));
    if (focus) {
      var legend = form.querySelector('[data-quiz-step="' + n + '"] legend');
      form.scrollIntoView({ behavior: calm.matches ? 'auto' : 'smooth', block: 'start' });
      if (legend) { legend.setAttribute('tabindex', '-1'); legend.focus({ preventScroll: true }); }
    }
  };
  var submit = function () {
    if (sent) return;
    sent = true;
    form.classList.add('is-sending');
    if (form.requestSubmit) form.requestSubmit(); else form.submit();
  };

  form.classList.add('quiz--js');
  show(1, false);
  form.addEventListener('change', function (e) {
    var t = e.target;
    if (!t || t.type !== 'radio') return;
    if (t.name === 'categoria') setTimeout(function () { show(2, true); }, calm.matches ? 0 : 180);
    if (t.name === 'numero') setTimeout(submit, calm.matches ? 0 : 180);
  });
  if (back) back.addEventListener('click', function () { show(1, true); });
  // Voltar do catálogo (cache de página): libera o formulário de novo.
  window.addEventListener('pageshow', function () { sent = false; form.classList.remove('is-sending'); });
})();
