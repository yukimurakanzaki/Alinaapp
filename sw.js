/* sw.js - the whole app, kept on the iPad.
 *
 * Everything is precached on install and served cache-first afterwards, so
 * once she has opened it a single time there is nothing left to download and
 * no reason to be on a network again. Recordings and progress live in
 * IndexedDB, which this never touches.
 */
var VERSION = 'alina-v1';

var SHELL = [
  './',
  'index.html',
  'manifest.webmanifest',
  'css/app.css',
  'js/words.js',
  'js/store.js',
  'js/audio.js',
  'js/mic.js',
  'js/scoring.js',
  'js/scheduler.js',
  'js/parent.js',
  'js/app.js',
  'icons/icon-180.png',
  'icons/icon-512.png'
];

self.addEventListener('install', function (e) {
  e.waitUntil(
    caches.open(VERSION).then(function (cache) {
      return cache.addAll(SHELL);
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) {
        return k === VERSION ? null : caches['delete'](k);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (e) {
  if (e.request.method !== 'GET') return;
  e.respondWith(
    caches.match(e.request).then(function (hit) {
      if (hit) return hit;
      return fetch(e.request).then(function (res) {
        /* keep anything else we happen to need, but never fail on it */
        if (res && res.status === 200 && res.type === 'basic') {
          var copy = res.clone();
          caches.open(VERSION).then(function (c) { c.put(e.request, copy); });
        }
        return res;
      })['catch'](function () {
        return caches.match('index.html');
      });
    })
  );
});
