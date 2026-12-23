'use strict';

const CACHE_VERSION = 'v1';
const SHELL_CACHE = `france-vpn-shell-${CACHE_VERSION}`;
const CDN_CACHE = `france-vpn-cdn-${CACHE_VERSION}`;

const SHELL_ASSETS = ['./', './index.html'];
const QR_CDN_URL = 'https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js';

// Установка Service Worker и первичное кэширование
self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const shellCache = await caches.open(SHELL_CACHE);
      await Promise.allSettled(
        SHELL_ASSETS.map((asset) =>
          shellCache.add(new Request(asset, { cache: 'reload' }))
        )
      );

      // Кэшируем QRCode.js отдельно, чтобы недоступность CDN не сорвала установку SW
      try {
        const cdnCache = await caches.open(CDN_CACHE);
        const qrRes = await fetch(QR_CDN_URL, { mode: 'cors' });
        if (qrRes.ok) {
          await cdnCache.put(QR_CDN_URL, qrRes.clone());
        }
      } catch (_) {
        // Игнорируем ошибку — подтянется при следующем запросе онлайн
      }

      await self.skipWaiting();
    })()
  );
});

// Активация и удаление старых версий кэша
self.addEventListener('activate', (event) => {
  const validCaches = new Set([SHELL_CACHE, CDN_CACHE]);
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith('france-vpn-') && !validCaches.has(key))
          .map((key) => caches.delete(key))
      );
      await self.clients.claim();
    })()
  );
});

// Перехват запросов
self.addEventListener('fetch', (event) => {
  const req = event.request;

  // Работаем только с GET-запросами
  if (req.method !== 'GET') return;

  // Никогда не кэшируем запросы с авторизацией
  if (req.headers.has('Authorization')) return;

  let url;
  try {
    url = new URL(req.url);
  } catch (_) {
    return;
  }

  // Пропускаем нестандартные схемы (chrome-extension://, data:, blob: и т.д.)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

  // Кэш-фёрст только для библиотеки QRCode.js с CDN
  if (url.href === QR_CDN_URL) {
    event.respondWith(cacheFirst(req, CDN_CACHE));
    return;
  }

  // Все остальные внешние запросы (например, API на VPS / Cloudflare Tunnel) — напрямую в сеть
  if (url.origin !== self.location.origin) return;

  // Никогда не кэшируем same-origin API эндпоинты
  if (url.pathname.startsWith('/api/') || url.pathname.includes('/api/')) return;

  // Для HTML / навигации — Network-First (свежий интерфейс + работа в офлайне)
  if (req.mode === 'navigate' || url.pathname.endsWith('.html') || url.pathname.endsWith('/')) {
    event.respondWith(networkFirst(req, SHELL_CACHE));
    return;
  }

  // Прочая статика того же домена — Stale-While-Revalidate
  event.respondWith(staleWhileRevalidate(req, SHELL_CACHE));
});

// Сообщение для принудительного обновления SW из интерфейса (при необходимости)
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

async function networkFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  try {
    const response = await fetch(request);
    if (response && response.ok && response.type === 'basic') {
      await cache.put(request, response.clone());
    }
    return response;
  } catch (_) {
    const cached =
      (await cache.match(request)) ||
      (await cache.match('./index.html')) ||
      (await cache.match('./'));
    if (cached) return cached;

    return new Response(
      '<!DOCTYPE html><html lang="ru"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Офлайн</title></head><body style="background:#0B0D12;color:#F8FAFC;font-family:-apple-system,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:20px;text-align:center"><div><h2>Нет подключения</h2><p style="opacity:.65">Не удалось загрузить панель. Проверьте интернет и повторите попытку.</p></div></body></html>',
      {
        status: 503,
        headers: { 'Content-Type': 'text/html; charset=utf-8' }
      }
    );
  }
}

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached) return cached;

  const response = await fetch(request);
  if (response && response.ok) {
    await cache.put(request, response.clone());
  }
  return response;
}

async function staleWhileRevalidate(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);

  const networkPromise = fetch(request)
    .then((response) => {
      if (response && response.ok && response.type === 'basic') {
        cache.put(request, response.clone());
      }
      return response;
    })
    .catch(() => cached);

  return cached || networkPromise;
}