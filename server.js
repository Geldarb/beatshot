'use strict';
// Beatshot static server. Network-free for now; co-op can be added later as a relay alongside this.
const path = require('path'), fs = require('fs'), express = require('express');
const app = express(), ROOT = path.join(__dirname, 'public');
const ASSETS = ['/', '/index.html', '/style.css', '/js/main.js', '/js/settings.js', '/js/audio.js', '/js/input.js', '/js/render.js', '/js/game.js', '/js/content.js', '/js/meta.js', '/vendor/three.module.js', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png'];
const PUBLIC = new Set(ASSETS);
const BUILD = (process.env.RENDER_GIT_COMMIT || '').slice(0, 12) || 'dev';
const SW = `// Beatshot service worker (build ${BUILD}). Network-first, cached copy as offline fallback.
const CACHE = 'beatshot-${BUILD}';
const ASSETS = ${JSON.stringify(ASSETS)};
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).catch(() => {}).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('beatshot-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || ['/sw.js', '/healthz', '/version'].includes(u.pathname)) return;
  e.respondWith(fetch(e.request).then(res => { if (res.ok) { const cp = res.clone(); caches.open(CACHE).then(c => c.put(e.request, cp)); } return res; })
    .catch(() => caches.match(e.request, { ignoreSearch: true }).then(m => m || (e.request.mode === 'navigate' ? caches.match('/index.html') : Response.error()))));
});
`;
app.get('/healthz', (q, r) => r.send('ok'));
app.get('/version', (q, r) => r.set('Cache-Control', 'no-store').json({ version: 'v0.1.0', build: BUILD }));
app.get('/sw.js', (q, r) => r.set({ 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' }).send(SW));
app.use((q, r, next) => (PUBLIC.has(q.path) ? next() : r.status(404).send('Not found')));
app.use(express.static(ROOT, { index: 'index.html', setHeaders: (r, f) => { r.setHeader('Cache-Control', 'no-cache'); if (f.endsWith('.webmanifest')) r.setHeader('Content-Type', 'application/manifest+json'); } }));
app.listen(process.env.PORT || 3000, () => console.log('Beatshot on :' + (process.env.PORT || 3000)));
