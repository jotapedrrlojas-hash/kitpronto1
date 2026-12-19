// Service worker do painel: recebe as notificações push (vendas, pagamentos, leads, resumos) e abre a tela certa ao tocar.
// Não guarda páginas nem dados em cache: o painel continua sempre buscando tudo ao vivo.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
// Sem internet: em vez da tela de erro do navegador, um aviso simples. Nada é guardado em cache; com conexão, tudo segue ao vivo.
const OFFLINE = '<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
  '<title>Sem conexão | Painel</title><body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#05070D;color:#E6EAF2;font:16px system-ui,sans-serif;text-align:center;padding:24px">' +
  '<div><h1 style="font-size:20px">Sem conexão com a internet</h1><p style="color:#9AA6BD">O painel mostra só dados ao vivo. Confira a conexão e toque para tentar de novo.</p>' +
  '<p><a href="/admin" style="display:inline-block;padding:10px 18px;border-radius:10px;background:#086BFF;color:#fff;text-decoration:none;font-weight:600">Tentar de novo</a></p></div></body></html>';
self.addEventListener('fetch', (event) => {
  if (event.request.mode !== 'navigate') return;
  event.respondWith(fetch(event.request).catch(() => new Response(OFFLINE, { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } })));
});

// Vibração por tipo no Android (o iPhone ignora). Os mesmos padrões de admin-web/som.js (VIBRACAO).
const VIBRACAO = { venda: [200, 100, 200, 100, 400], lead: [150, 80, 150], revisao: [400, 150, 400] };

self.addEventListener('push', (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch { d = { corpo: event.data ? event.data.text() : '' }; }
  const url = typeof d.url === 'string' && d.url.startsWith('#/') ? d.url : '#/';
  const tipo = typeof d.tipo === 'string' ? d.tipo : 'teste';
  event.waitUntil((async () => {
    // Painel aberto: ele toca o som do tipo (som.js). Se estiver em primeiro plano, a notificação do sistema sai
    // sem som para não tocar dois ao mesmo tempo; com o painel fechado ou em segundo plano, toca o som do celular.
    const abertas = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const painel = abertas.filter((c) => new URL(c.url).pathname.replace(/\/$/, '') === '/admin');
    for (const c of painel) c.postMessage({ som: tipo });
    const emFoco = painel.some((c) => c.focused && c.visibilityState === 'visible');
    await self.registration.showNotification(String(d.titulo || 'Painel'), {
      body: String(d.corpo || ''),
      icon: '/admin/icone-192.png',
      badge: '/admin/icone-badge-96.png',
      tag: typeof d.tag === 'string' ? d.tag : undefined,
      renotify: Boolean(d.tag),
      silent: emFoco,
      ...(emFoco ? {} : { vibrate: VIBRACAO[tipo] ?? [200] }),
      timestamp: Number(d.em) || Date.now(),
      data: { url },
    });
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const destino = new URL('/admin' + (event.notification.data?.url || '#/'), self.location.origin).href;
  event.waitUntil((async () => {
    const abertas = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const painel = abertas.find((c) => new URL(c.url).pathname.replace(/\/$/, '') === '/admin');
    if (painel) {
      await painel.focus();
      return painel.navigate ? painel.navigate(destino).catch(() => painel.postMessage({ abrir: event.notification.data?.url })) : undefined;
    }
    return self.clients.openWindow(destino);
  })());
});
