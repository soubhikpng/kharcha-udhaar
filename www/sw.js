/**
 * Kharcha & Udhaar — Offline-First App-Shell Service Worker
 * Caches ONLY essential local app-shell assets for minimal footprint.
 * Handles local notification clicks & optional Periodic Background Sync.
 */

const CACHE_VERSION = 'kharcha-udhaar-shell-v11';
const APP_SHELL = [
  './',
  './index.html',
  './styles.css',
  './manifest.json',
  './js/app.js',
  './js/db.js',
  './js/money.js',
  './js/icons.js',
  './js/export.js',
  './js/notifications.js',
  './js/theme-init.js',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './assets/coin_chime.wav',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((key) => key !== CACHE_VERSION)
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // Strictly same-origin only; never cache or intercept external URLs
  if (url.origin !== self.location.origin) return;

  // Network-first for app-shell code/styles so updates show immediately while staying 100% offline-capable
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.ok && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE_VERSION).then((cache) => cache.put(req, copy));
        }
        return res;
      })
      .catch(() =>
        caches.match(req, { ignoreSearch: true }).then((cached) => {
          if (cached) return cached;
          if (req.mode === 'navigate') {
            return caches.match('./index.html');
          }
          return new Response('Offline', { status: 503, statusText: 'Offline' });
        })
      )
  );
});

/* ---------- Local Notification Click Handling ---------- */
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || './?tab=udhaar';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) {
          client.postMessage({ type: 'NAVIGATE_TAB', tab: 'udhaar' });
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});

/* ---------- Optional Periodic Background Sync (Android Chrome) ---------- */
function readAllFromStore(db, storeName) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

function getMetaKey(db, key) {
  return new Promise((resolve) => {
    const tx = db.transaction('meta', 'readonly');
    const req = tx.objectStore('meta').get(key);
    req.onsuccess = () => resolve(req.result ? req.result.value : null);
    req.onerror = () => resolve(null);
  });
}

function setMetaKey(db, key, value) {
  return new Promise((resolve) => {
    const tx = db.transaction('meta', 'readwrite');
    tx.objectStore('meta').put({ key, value });
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

function formatINR(paise) {
  const abs = Math.abs(Math.trunc(paise));
  const r = Math.floor(abs / 100);
  const rem = abs % 100;
  const s = String(r);
  const rStr = s.length <= 3 ? s : s.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',') + ',' + s.slice(-3);
  return `₹${rStr}${rem ? '.' + String(rem).padStart(2, '0') : ''}`;
}

async function runBackgroundUdhaarCheck() {
  if (typeof indexedDB === 'undefined') return;
  const idb = await new Promise((resolve, reject) => {
    const req = indexedDB.open('kharcha_udhaar_db', 1);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

  const settings = (await getMetaKey(idb, 'udhaar_reminders_v1')) || {};
  if (!settings.enabled) return;

  const intervalMs = ([6, 24, 72, 168].includes(settings.intervalHours) ? settings.intervalHours : 24) * 3600000;
  if (Date.now() - (settings.lastSentAt || 0) < intervalMs) return;

  const [people, udhaar] = await Promise.all([
    readAllFromStore(idb, 'people'),
    readAllFromStore(idb, 'udhaar'),
  ]);

  const bal = new Map();
  for (const p of people) bal.set(p.id, { name: p.name, paise: 0 });
  for (const u of udhaar) {
    const entry = bal.get(u.personId);
    if (!entry) continue;
    entry.paise += u.direction === 'diya' ? u.amountPaise : -u.amountPaise;
  }

  const lena = [];
  const dena = [];
  for (const item of bal.values()) {
    if (item.paise > 0) lena.push(item);
    else if (item.paise < 0) dena.push({ name: item.name, paise: Math.abs(item.paise) });
  }
  if (!lena.length && !dena.length) return;

  lena.sort((a, b) => b.paise - a.paise);
  dena.sort((a, b) => b.paise - a.paise);
  const parts = [];
  if (lena.length) parts.push(`Lena hai: ${lena[0].name} se ${formatINR(lena[0].paise)}${lena.length > 1 ? ` (+${lena.length - 1})` : ''}`);
  if (dena.length) parts.push(`Dena hai: ${dena[0].name} ko ${formatINR(dena[0].paise)}${dena.length > 1 ? ` (+${dena.length - 1})` : ''}`);

  await self.registration.showNotification(`Udhaar Reminder (${lena.length + dena.length} pending)`, {
    body: parts.join(' • '),
    tag: 'kharcha-udhaar-reminder',
    renotify: true,
    icon: './icons/icon-192.png',
    badge: './icons/icon-192.png',
    data: { url: './?tab=udhaar' },
  });

  await setMetaKey(idb, 'udhaar_reminders_v1', { ...settings, lastSentAt: Date.now() });
}

self.addEventListener('periodicsync', (event) => {
  if (event.tag === 'udhaar-reminder-sync') {
    event.waitUntil(runBackgroundUdhaarCheck().catch(() => {}));
  }
});
