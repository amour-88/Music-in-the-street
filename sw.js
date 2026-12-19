// Service worker: guarda la app para que funcione sin conexión.
// Al cambiar cualquier archivo de la app, sube VERSION para que el móvil se actualice.
const VERSION = 'calle-v39';
const ASSETS = [
  './', 'index.html', 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png',
  'css/base.css', 'css/tuner.css', 'css/play.css', 'css/caja.css', 'css/datos.css',
  'js/boot.js', 'js/icons.js', 'js/app.js', 'js/bus.js', 'js/db.js', 'js/model.js', 'js/ui.js', 'js/settings.js',
  'js/tuner.js', 'js/pitch.js', 'js/tuning.js',
  'js/play.js', 'js/session.js', 'js/places.js', 'js/notes.js', 'js/editors.js', 'js/passes.js', 'js/repertoire.js',
  'js/caja.js', 'js/calendar.js', 'js/weather.js',
  'js/stats.js', 'js/auto.js', 'js/export.js', 'js/xlsx.js', 'js/datos.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(ASSETS.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// cache: 'reload' arriba: baja los archivos nuevos de verdad, no copias viejas de la caché del navegador.

// Primero la caché (rápido y sin conexión); por detrás se actualiza desde la red.
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith(
    caches.open(VERSION).then(async (cache) => {
      const cached = await cache.match(req, { ignoreSearch: true });
      // no-cache: pregunta siempre al servidor; si no, la caché del navegador (10 min en GitHub)
      // podría colar un archivo viejo junto a otros nuevos y la app no arrancaría.
      // (Una petición de navegación no admite opciones: se pide por su dirección.)
      // Pedida por su dirección, una redirección (p. ej. la carpeta sin "/" del final) llega ya seguida:
      // esa respuesta no vale para una navegación ni se guarda; se manda al navegador a la dirección buena.
      const net = fetch(req.mode === 'navigate' ? req.url : req, { cache: 'no-cache' }).then((res) => {
        if (res && res.redirected && req.mode === 'navigate') return Response.redirect(res.url, 302);
        if (res && res.ok && !res.redirected) cache.put(req, res.clone());
        return res;
      }).catch(() => null);
      if (cached) { e.waitUntil(net); return cached; }
      const res = await net;
      if (res) return res;
      if (req.mode === 'navigate') return cache.match('index.html');
      return new Response('', { status: 504 });
    }),
  );
});
