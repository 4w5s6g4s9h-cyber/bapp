/* Service worker — network-first met cache-fallback (offline-support) */
const CACHE = 'vermogen-v46';
const ASSETS = [
  '.',
  'index.html',
  'css/style.css?v=46',
  'js/theme.js?v=46',
  'js/data.js?v=46',
  'js/ml.js?v=46',
  'js/charts.js?v=46',
  'js/portfolio-math.js?v=46',
  'js/backtest.js?v=46',
  'js/catalog.js?v=46',
  'js/dca.js?v=46',
  'js/importer.js?v=46',
  'js/alerts.js?v=46',
  'js/backup.js?v=46',
  'js/cloud-sync.js?v=46',
  'js/app.js?v=46',
  'manifest.webmanifest',
  'icon.svg',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    const previousAppCacheExists = keys.some(key => key.startsWith('vermogen-v') && key !== CACHE);
    await Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key)));
    await self.clients.claim();

    // Alleen bij een echte upgrade: bestaande tabs draaien anders door met de
    // oude JavaScript-versie. De nieuwe worker kan ook oudere tabs rechtstreeks
    // herladen; code die pas in v43 staat kan dat per definitie nog niet.
    if (!previousAppCacheExists) return;
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    await Promise.all(windows.map(client => {
      const updateUrl = new URL(client.url);
      updateUrl.searchParams.set('__app_update', CACHE);
      return client.navigate(updateUrl.href).catch(() => null);
    }));
  })());
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // CoinGecko e.d. niet cachen
  if (url.pathname.startsWith('/api/')) return; // koers-API blijft altijd netwerk-only
  // network-first: altijd vers tijdens ontwikkeling, cache als offline-vangnet
  e.respondWith(
    fetch(e.request)
      .then(async res => {
        // Cache uitsluitend succesvolle same-origin responses. Een tijdelijke
        // 404/500 mag niet als blijvende offline-versie vast komen te zitten.
        if (res.ok && res.type === 'basic') {
          const copy = res.clone();
          try { await caches.open(CACHE).then(c => c.put(e.request, copy)); } catch (error) { /* quota: netwerkresponse blijft bruikbaar */ }
        }
        return res;
      })
      .catch(async () => {
        const cached = await caches.match(e.request);
        if (cached) return cached;
        if (e.request.mode === 'navigate') return caches.match('index.html');
        return new Response('Offline en niet gecachet', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
      })
  );
});
