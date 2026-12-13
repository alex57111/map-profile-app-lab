// Кэшируем только тайлы, которые пользователь реально запросил при просмотре карты.
// Никакой предзагрузки/офлайн-скачивания: соблюдаем Tile Usage Policy OpenStreetMap.
const CACHE = 'osm-tiles-v2'
const MAX_TILES = 3000
const FALLBACK_MAX_AGE_MS = 7 * 24 * 3600 * 1000
const TILE_HOST = /^[abc]?\.?tile\.openstreetmap\.org$/
const STORED_AT_HEADER = 'x-map-profile-cached-at'

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const keys = await caches.keys()
    await Promise.all(keys.filter((k) => k.startsWith('osm-tiles-') && k !== CACHE).map((k) => caches.delete(k)))
    await self.clients.claim()
  })())
})

async function trim(cache) {
  const keys = await cache.keys()
  const extra = keys.length - MAX_TILES
  for (let i = 0; i < extra; i++) await cache.delete(keys[i])
}

function cacheLifetime(response) {
  const control = response.headers.get('cache-control') || ''
  if (/no-store|no-cache/i.test(control)) return 0
  const maxAge = control.match(/(?:^|,)\s*max-age=(\d+)/i)
  if (maxAge) return Number(maxAge[1]) * 1000
  const expires = Date.parse(response.headers.get('expires') || '')
  if (Number.isFinite(expires)) {
    const date = Date.parse(response.headers.get('date') || '') || Date.now()
    return Math.max(0, expires - date)
  }
  // Если сервер не передал понятные cache headers, применяем минимум 7 дней,
  // как допускает политика OSM для клиентов, не умеющих читать срок хранения.
  return FALLBACK_MAX_AGE_MS
}

function isFresh(response) {
  const storedAt = Number(response.headers.get(STORED_AT_HEADER)) ||
    Date.parse(response.headers.get('date') || '') || 0
  return storedAt > 0 && Date.now() - storedAt < cacheLifetime(response)
}

async function handleTile(request, event) {
  const cache = await caches.open(CACHE)
  const cached = await cache.match(request.url)
  if (cached && isFresh(cached)) return cached

  try {
    // Обычный fetch сохраняет штатную HTTP cache/validator семантику браузера.
    const networkRequest = new Request(request, { mode: 'cors', credentials: 'omit' })
    const response = await fetch(networkRequest)
    if (response.ok && cacheLifetime(response) > 0) {
      const headers = new Headers(response.headers)
      headers.set(STORED_AT_HEADER, String(Date.now()))
      const stored = new Response(response.clone().body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      })
      event.waitUntil(cache.put(request.url, stored).then(() => trim(cache)).catch(() => {}))
    }
    return response
  } catch (error) {
    if (cached) return cached // при потере сети лучше ранее просмотренный тайл
    throw error
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET') return
  let url
  try { url = new URL(request.url) } catch { return }
  if (!TILE_HOST.test(url.hostname) || !url.pathname.endsWith('.png')) return
  event.respondWith(handleTile(request, event).catch(() => fetch(request)))
})
