// Tema do painel (claro, escuro ou automático). Script clássico carregado no <head>, antes do CSS,
// para aplicar o tema antes da primeira pintura (sem piscar). Arquivo externo por causa da CSP (script-src 'self').
(() => {
  const CHAVE = 'sc.admin.tema';
  const raiz = document.documentElement;
  const sistema = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  const ler = () => {
    try { const v = localStorage.getItem(CHAVE); return v === 'claro' || v === 'escuro' ? v : 'auto'; }
    catch { return 'auto'; }
  };
  const aplicar = (pref = ler()) => {
    const tema = pref === 'auto' ? (sistema?.matches ? 'escuro' : 'claro') : pref;
    raiz.dataset.tema = tema;
    raiz.dataset.temaPref = pref;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', tema === 'escuro' ? '#060A14' : '#05070D');
    document.dispatchEvent(new CustomEvent('sc:tema', { detail: { pref, tema } }));
  };
  aplicar();
  sistema?.addEventListener?.('change', () => { if (ler() === 'auto') aplicar(); });
  // Outra aba do painel mudou o tema.
  window.addEventListener('storage', (e) => { if (e.key === CHAVE) aplicar(); });
  window.scTema = {
    ler,
    definir(pref) {
      if (!['claro', 'escuro', 'auto'].includes(pref)) return;
      try { pref === 'auto' ? localStorage.removeItem(CHAVE) : localStorage.setItem(CHAVE, pref); } catch { /* modo privado: vale só nesta página */ }
      aplicar(pref);
    },
  };
})();
