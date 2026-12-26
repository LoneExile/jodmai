// Keeps the app's own files, so that it opens with no network, and shows what the server
// pushes. No mail is kept here: the page keeps that itself.

const SHELL = 'jodmai-shell';

async function keepShell() {
  const built = await (await fetch('/precache.json', { cache: 'no-cache' })).json();
  const files = ['/', ...built];
  const cache = await caches.open(SHELL);
  await cache.addAll(files);
  // What an earlier version was made of goes.
  for (const request of await cache.keys()) {
    if (!files.includes(new URL(request.url).pathname)) await cache.delete(request);
  }
}

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(keepShell().catch(() => {}));
});

// The network first for the page, so that a new version shows at once; the kept one without it.
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;
  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        try {
          const page = await fetch(request);
          const held = await caches.match('/');
          if (page.ok && (await held?.text()) !== (await page.clone().text())) {
            event.waitUntil(keepShell().catch(() => {}));
          }
          return page;
        } catch {
          return (await caches.match('/')) ?? Response.error();
        }
      })(),
    );
  } else if (url.pathname.startsWith('/assets/')) {
    // Named by what is in them, so a kept one is never stale.
    event.respondWith(caches.match(request).then((held) => held ?? fetch(request)));
  }
});
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let told = {};
  try {
    told = event.data.json();
  } catch {
    // A push must show something, whatever it carried.
  }
  const { title = 'New mail', body, tag, url = '/' } = told;
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      tag,
      icon: '/icons/jodmai-192.png',
      data: { url },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url ?? '/', self.location.origin);
  // Only pages of this app are ever opened.
  if (url.origin !== self.location.origin) return;
  event.waitUntil(
    (async () => {
      const [open] = await self.clients.matchAll({ type: 'window' });
      if (!open) return self.clients.openWindow(url.href);
      open.postMessage({ open: url.pathname });
      return open.focus();
    })(),
  );
});
