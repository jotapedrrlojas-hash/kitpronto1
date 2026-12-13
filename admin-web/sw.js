// Service worker do painel: recebe as notificações push (vendas, pagamentos, leads, resumos) e abre a tela certa ao tocar.
// Não guarda páginas nem dados em cache: o painel continua sempre buscando tudo ao vivo.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch { d = { corpo: event.data ? event.data.text() : '' }; }
  const url = typeof d.url === 'string' && d.url.startsWith('#/') ? d.url : '#/';
  event.waitUntil(self.registration.showNotification(String(d.titulo || 'SportsChuteiras'), {
    body: String(d.corpo || ''),
    icon: '/admin/icone-192.png',
    badge: '/admin/icone-badge-96.png',
    tag: typeof d.tag === 'string' ? d.tag : undefined,
    renotify: Boolean(d.tag),
    timestamp: Number(d.em) || Date.now(),
    data: { url },
  }));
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
