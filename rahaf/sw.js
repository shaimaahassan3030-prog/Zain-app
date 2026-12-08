/* Offline shell for the app. Videos live in IndexedDB, not here. */
var CACHE = 'rahaf-shell-v15';
var SHELL = [
  './', 'index.html', 'app.js', 'manifest.webmanifest',
  'icon-192.png', 'icon-512.png', 'maskable-512.png', 'apple-touch-icon.png'
];

self.addEventListener('install', function(e){
  e.waitUntil(caches.open(CACHE).then(function(c){ return c.addAll(SHELL); }).then(function(){ return self.skipWaiting(); }));
});

self.addEventListener('activate', function(e){
  e.waitUntil(
    caches.keys().then(function(keys){
      return Promise.all(keys.filter(function(k){ return k !== CACHE; }).map(function(k){ return caches.delete(k); }));
    }).then(function(){ return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function(e){
  var req = e.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);

  /* Google Fonts: keep a copy after the first online visit */
  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com'){
    e.respondWith(
      caches.open(CACHE).then(function(c){
        return c.match(req).then(function(hit){
          var net = fetch(req).then(function(res){ if (res && (res.ok || res.type === 'opaque')) c.put(req, res.clone()); return res; }).catch(function(){ return hit; });
          return hit || net;
        });
      })
    );
    return;
  }

  if (url.origin !== location.origin) return;

  /* Page and app code: try the network first so updates arrive, fall back to the saved copy */
  var isNav = req.mode === 'navigate';
  if (isNav || url.pathname.slice(-7) === '/app.js'){
    e.respondWith(
      fetch(req).then(function(res){
        var copy = res.clone();
        caches.open(CACHE).then(function(c){ c.put(isNav ? 'index.html' : req, copy); });
        return res;
      }).catch(function(){ return caches.match(isNav ? 'index.html' : req); })
    );
    return;
  }

  /* Own files: saved copy first, refresh in the background */
  e.respondWith(
    caches.match(req).then(function(hit){
      var net = fetch(req).then(function(res){
        if (res && res.ok) caches.open(CACHE).then(function(c){ c.put(req, res.clone()); });
        return res;
      }).catch(function(){ return hit; });
      return hit || net;
    })
  );
});
