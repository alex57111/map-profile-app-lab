const ALLOWED_ORIGIN = 'https://alex57111.github.io'
const MAX_LOG_BYTES = 500 * 1024
const LOG_PREFIX = 'log:'
const LOG_TTL_SECONDS = 7 * 24 * 60 * 60
const MAX_BODY_BYTES = 24 * 1024
const MAX_BATCH_SIZE = 10
const MAX_REPORT_ENTRIES = 1000
// Keep each invocation comfortably below the Workers KV subrequest limit.
const MAX_EVICTIONS_PER_REQUEST = 50
const MAX_LIST_PAGES = 10
const MAX_REQUESTS_PER_HOUR = 3600
const RATE_WINDOW_MS = 60 * 60 * 1000
const rateBuckets = new Map()
const REPORT_DISPATCH_KEY = 'dispatch:report'
const REPORT_DISPATCH_COOLDOWN_SECONDS = 5

function isAllowedOrigin(origin) {
  if (origin === ALLOWED_ORIGIN) return true
  try { const url = new URL(origin); return url.protocol === 'https:' && url.hostname.endsWith('.map-profile-app-lab-preview.pages.dev') }
  catch { return false }
}
const CATEGORIES = new Set(['ui', 'map', 'gps', 'app', 'business', 'error'])
const DETAIL_KEYS = new Set([
  'accuracyM', 'fixAgeMs', 'eventCount', 'candidateCount', 'queueCount', 'alertRadiusM', 'nearest1Id', 'nearest1Type', 'nearest1DistanceM', 'nearest1NorthM', 'nearest1EastM', 'nearest2Id', 'nearest2Type', 'nearest2DistanceM', 'nearest2NorthM', 'nearest2EastM', 'nearest3Id', 'nearest3Type', 'nearest3DistanceM', 'nearest3NorthM', 'nearest3EastM', 'decision', 'reason', 'simulated', 'displayedEventId',
  'tab', 'zoom', 'gpsQuality', 'gpsStatus', 'eventType', 'result',
  'durationMs', 'distanceBand', 'target', 'count', 'status', 'source',
  'errorType',
])

function json(data, status = 200, origin = null) {
  const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
  if (isAllowedOrigin(origin)) {
    headers['access-control-allow-origin'] = origin
    headers['vary'] = 'Origin'
  }
  return new Response(JSON.stringify(data), { status, headers })
}

function cors(request) {
  const origin = request.headers.get('Origin')
  if (!isAllowedOrigin(origin)) return new Response(null, { status: 403 })
  return new Response(null, {
    status: 204,
    headers: {
      'access-control-allow-origin': origin,
      'access-control-allow-methods': 'POST, OPTIONS',
      'access-control-allow-headers': 'content-type',
      'access-control-max-age': '86400',
      'vary': 'Origin',
    },
  })
}

function sanitizeEntry(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  if (!CATEGORIES.has(value.category)) return null
  if (typeof value.action !== 'string' || !value.action.trim() || value.action.length > 100) return null
  if (typeof value.timestamp !== 'string' || !Number.isFinite(Date.parse(value.timestamp))) return null
  if (!Number.isSafeInteger(value.id) || value.id < 0) return null

  const entry = {
    id: value.id,
    timestamp: new Date(value.timestamp).toISOString(),
    category: value.category,
    action: value.action.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 100),
  }
  if (typeof value.screen === 'string') {
    const path = value.screen.split(/[?#]/, 1)[0].slice(0, 80)
    if (path.startsWith('/')) entry.screen = path
  }
  if (value.details && typeof value.details === 'object' && !Array.isArray(value.details)) {
    const details = {}
    for (const [key, detail] of Object.entries(value.details)) {
      if (!DETAIL_KEYS.has(key)) continue
      if (typeof detail === 'string') details[key] = detail.slice(0, 80)
      else if (typeof detail === 'number' && Number.isFinite(detail)) details[key] = detail
      else if (typeof detail === 'boolean' || detail === null) details[key] = detail
    }
    if (Object.keys(details).length) entry.details = details
  }
  return entry
}

async function rateLimit(request) {
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown'
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ip))
  const hash = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('').slice(0, 24)
  const now = Date.now()
  const bucket = rateBuckets.get(hash)
  if (!bucket || now - bucket.startedAt >= RATE_WINDOW_MS) {
    rateBuckets.set(hash, { startedAt: now, count: 1 })
    return true
  }
  if (bucket.count >= MAX_REQUESTS_PER_HOUR) return false
  bucket.count += 1
  if (rateBuckets.size > 5_000) {
    for (const [key, value] of rateBuckets) {
      if (now - value.startedAt >= RATE_WINDOW_MS) rateBuckets.delete(key)
    }
  }
  return true
}

async function dispatchReport(env) {
  if (!env.GITHUB_DISPATCH_TOKEN) return false
  const recent = await env.TEST_LOGS.get(REPORT_DISPATCH_KEY)
  if (recent) return false
  await env.TEST_LOGS.put(REPORT_DISPATCH_KEY, new Date().toISOString(), {
    expirationTtl: REPORT_DISPATCH_COOLDOWN_SECONDS,
  })

  try {
    const response = await fetch(
      'https://api.github.com/repos/alex57111/map-profile-app-lab/actions/workflows/sync-test-logs.yml/dispatches',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.GITHUB_DISPATCH_TOKEN}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'Content-Type': 'application/json',
          'User-Agent': 'map-profile-test-logs',
        },
        body: JSON.stringify({ ref: 'main' }),
      },
    )
    return response.status === 204
  } catch {
    return false
  }
}

async function pruneLogStorage(env) {
  const keys = []; let cursor
  for (let page = 0; page < 100; page += 1) {
    const result = await env.TEST_LOGS.list({ prefix: LOG_PREFIX, limit: 1000, ...(cursor ? { cursor } : {}) })
    keys.push(...result.keys); cursor = result.list_complete ? undefined : result.cursor
    if (!cursor) break
  }
  // Never fan out one KV.get() per legacy key. Old entries predate byteLength
  // metadata; keep them until their seven-day TTL expires and account only for
  // entries whose size is known. New writes always include byteLength metadata.
  const sized = keys.map((item) => {
    const rawByteLength = item.metadata?.byteLength
    const hasKnownSize = typeof rawByteLength === 'number' &&
      Number.isFinite(rawByteLength) && rawByteLength >= 0
    return {
      name: item.name,
      byteLength: hasKnownSize ? rawByteLength : 0,
      hasKnownSize,
    }
  })
  const knownSized = sized.filter((item) => item.hasKnownSize)
    .sort((a, b) => a.name.localeCompare(b.name))
  let total = knownSized.reduce((sum, item) => sum + item.byteLength, 0)
  const evict = []
  for (const item of knownSized) {
    if (total <= MAX_LOG_BYTES || evict.length >= MAX_EVICTIONS_PER_REQUEST) break
    total -= item.byteLength
    evict.push(item.name)
  }
  if (evict.length) await Promise.all(evict.map((key) => env.TEST_LOGS.delete(key)))
  return {
    retainedBytes: total,
    unknownLegacyEntries: sized.length - knownSized.length,
    evictedEntries: evict.length,
    pendingEvictions: total > MAX_LOG_BYTES,
  }
}

async function ingest(request, env, ctx) {
  const origin = request.headers.get('Origin')
  if (!isAllowedOrigin(origin)) return json({ error: 'origin_not_allowed' }, 403)
  const length = Number(request.headers.get('Content-Length') || 0)
  if (length > MAX_BODY_BYTES) return json({ error: 'payload_too_large' }, 413, origin)
  if (!(await rateLimit(request))) return json({ error: 'rate_limit_exceeded', retryAfterSeconds: 60 }, 429, origin)

  let payload
  try {
    const text = await request.text()
    if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES) {
      return json({ error: 'payload_too_large' }, 413, origin)
    }
    payload = JSON.parse(text)
  } catch {
    return json({ error: 'invalid_json' }, 400, origin)
  }

  if (payload?.schemaVersion !== 1 || !Array.isArray(payload.entries) ||
      payload.entries.length < 1 || payload.entries.length > MAX_BATCH_SIZE) {
    return json({ error: 'invalid_batch' }, 400, origin)
  }

  const entries = payload.entries.map(sanitizeEntry)
  if (entries.some((entry) => entry === null)) return json({ error: 'invalid_entry' }, 400, origin)

  const receivedAt = new Date().toISOString()
  await Promise.all(entries.map((entry) => {
    const sortableTime = entry.timestamp.replace(/[^0-9]/g, '').padEnd(17, '0')
    const key = `${LOG_PREFIX}${sortableTime}:${crypto.randomUUID()}`
    const value = JSON.stringify({ ...entry, receivedAt })
    return env.TEST_LOGS.put(key, value, { expirationTtl: LOG_TTL_SECONDS, metadata: { byteLength: new TextEncoder().encode(value).byteLength } })
  }))

  const retention = await pruneLogStorage(env)
  ctx.waitUntil(dispatchReport(env))
  return json({ accepted: entries.length, receivedAt, reportDispatchScheduled: true, retention: { maxBytes: MAX_LOG_BYTES, ...retention } }, 202, origin)
}

async function readReport(env) {
  const names = []
  let cursor
  for (let page = 0; page < MAX_LIST_PAGES; page += 1) {
    const result = await env.TEST_LOGS.list({ prefix: LOG_PREFIX, limit: 1000, ...(cursor ? { cursor } : {}) })
    names.push(...result.keys.map((item) => item.name))
    cursor = result.list_complete ? undefined : result.cursor
    if (!cursor) break
  }

  const latestNames = names.sort().slice(-MAX_REPORT_ENTRIES)
  const values = await Promise.all(latestNames.map((key) => env.TEST_LOGS.get(key)))
  const entries = values.filter(Boolean).map((value) => {
    try { return JSON.parse(value) } catch { return null }
  }).filter(Boolean).sort((a, b) => a.timestamp.localeCompare(b.timestamp)).slice(-MAX_REPORT_ENTRIES)

  return {
    schemaVersion: 1,
    source: 'cloudflare-workers-kv',
    environment: 'staging',
    maxEntries: MAX_REPORT_ENTRIES,
    maxBytes: MAX_LOG_BYTES,
    entryCount: entries.length,
    entries,
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    if (request.method === 'OPTIONS' && url.pathname === '/ingest') return cors(request)
    if (request.method === 'GET' && url.pathname === '/health') {
      return json({ ok: true, service: 'map-profile-test-logs', kvBound: Boolean(env.TEST_LOGS), serverTime: new Date().toISOString() })
    }
    if (request.method === 'POST' && url.pathname === '/ingest') {
      if (!env.TEST_LOGS) return json({ error: 'kv_binding_missing' }, 503, request.headers.get('Origin'))
      return ingest(request, env, ctx)
    }
    if (request.method === 'GET' && url.pathname === '/report') {
      const expected = env.REPORT_TOKEN
      const supplied = request.headers.get('Authorization') || ''
      if (!expected || supplied !== `Bearer ${expected}`) return json({ error: 'unauthorized' }, 401)
      if (!env.TEST_LOGS) return json({ error: 'kv_binding_missing' }, 503)
      return json(await readReport(env))
    }
    return json({ error: 'not_found' }, 404)
  },
}
