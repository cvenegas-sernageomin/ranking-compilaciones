// Service worker: app y datos en caché (offline). En github.io el origen es compartido con otras
// PWAs: solo se borran las cachés con el prefijo propio.
const VER = 'rankcomp-v15';
const PREFIJO = 'rankcomp-';
const ARCHIVOS = ['./', 'index.html', 'app.js', 'idc.js', 'almacen.js', 'kmz.js', 'shp.js', 'calc.js', 'metodologia.html',
  'calc.js?v=v15', 'manifest.webmanifest', 'icono.svg', 'icono-192.png', 'icono-512.png', 'datos/inventario.json', 'datos/proyectos.geojson', 'datos/depositos.json', 'datos/chile_norte.geojson',
  'vendor/leaflet.js', 'vendor/leaflet.css', 'vendor/turf.min.js', 'vendor/jszip.min.js'];

self.addEventListener('install', (e) => {
  // cache:'reload' = ir a la red: si no, addAll toma la copia de la caché HTTP (10 min en Pages) y la versión nueva queda con archivos viejos
  e.waitUntil(caches.open(VER).then(c => c.addAll(ARCHIVOS.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith(PREFIJO) && k !== VER).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;   // API y teselas: red
  // datos: red primero (para ver el inventario nuevo), caché si no hay conexión; el resto: caché primero
  if (url.pathname.includes('/datos/')) {
    e.respondWith(fetch(e.request).then(r => { const c = r.clone(); caches.open(VER).then(k => k.put(e.request, c)); return r; })
      .catch(() => caches.match(e.request)));
  } else {
    e.respondWith(caches.match(e.request).then(r => r || fetch(e.request)));
  }
});
