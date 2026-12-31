const ALLOWED_ORIGIN = 'https://alex57111.github.io'
const MAX_BODY_BYTES = 24 * 1024
const MAX_BATCH_SIZE = 10

const SAFE_DETAIL_KEYS = new Set([
  'accuracyM', 'fixAgeMs', 'timestampOrigin', 'eventCount', 'candidateCount',
  'queueCount', 'alertRadiusM', 'nearest1Id', 'nearest1Type', 'nearest1DistanceM',
  'nearest1NorthM', 'nearest1EastM', 'nearest2Id', 'nearest2Type',
  'nearest2DistanceM', 'nearest2NorthM', 'nearest3Id', 'nearest3Type',
  'nearest3DistanceM', 'nearest3NorthM', 'nearest3EastM', 'decision', 'reason',
  'simulated', 'displayedEventId', 'tab', 'zoom', 'gpsQuality', 'gpsStatus',
  'eventType', 'result', 'durationMs', 'distanceBand', 'target', 'count',
  'status', 'source', 'eventId', 'vote', 'backendMode', 'errorType',
  'errorCode', 'recoverable', 'initDataLength', 'telegramPresent',
])

function isAllowedOrigin(origin: string | null): boolean {
  if (origin === ALLOWED_ORIGIN) return true
  try {
    const url = new URL(origin || '')
    return url.protocol === 'https:' && url.hostname.endsWith('.map-profile-app-lab-preview.pages.dev')
  } catch {
    return false
  }
}

function json(data: unknown, status = 200, origin: string | null = null): Response {
  const headers = new Headers({
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  if (isAllowedOrigin(origin)) {
    headers.set('access-control-allow-origin', origin!)
    headers.set('vary', 'Origin')
  }
  return new Response(JSON.stringify(data), { status, headers })
}

function sanitizeEntry(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const input = value as Record<string, unknown>
  if (!['ui', 'map', 'gps', 'app', 'business', 'error'].includes(String(input.category))) return null
  if (typeof input.action !== 'string' || !input.action.trim() || input.action.length > 100) return null
  if (typeof input.timestamp !== 'string' || !Number.isFinite(Date.parse(input.timestamp))) return null
  if (!Number.isSafeInteger(input.id) || Number(input.id) < 0) return null

  const entry: Record<string, unknown> = {
    id: input.id,
    timestamp: new Date(input.timestamp).toISOString(),
    category: input.category,
    action: input.action.replace(/[\\u0000-\\u001f\\u007f]/g, '').slice(0, 100),
  }
  if (typeof input.screen === 'string') {
    const screen = input.screen.split(/[?#]/, 1)[0].slice(0, 80)
    if (screen.startsWith('/')) entry.screen = screen
  }
  if (input.details && typeof input.details === 'object' && !Array.isArray(input.details)) {
    const details: Record<string, string | number | boolean | null> = {}
    for (const [key, detail] of Object.entries(input.details as Record<string, unknown>)) {
      if (!SAFE_DETAIL_KEYS.has(key)) continue
      if (typeof detail === 'string') details[key] = detail.slice(0, 80)
      else if (typeof detail === 'number' && Number.isFinite(detail)) details[key] = detail
      else if (typeof detail === 'boolean' || detail === null) details[key] = detail
    }
    if (Object.keys(details).length) entry.details = details
  }
  return entry
}

export async function onRequest({ request, params }: {
  request: Request
  params: { path?: string | string[] }
}): Promise<Response> {
  const segments = Array.isArray(params.path) ? params.path : params.path ? [params.path] : []
  const endpoint = segments.join('/')

  if (endpoint === 'health' && request.method === 'GET') {
    return json({
      ok: true,
      service: 'map-profile-lab-test-logs',
      transport: 'cloudflare-workers-observability',
      serverTime: new Date().toISOString(),
    })
  }

  if (request.method !== 'POST' || endpoint !== 'ingest') {
    return json({ error: 'not_found' }, 404)
  }

  const origin = request.headers.get('Origin')
  if (!isAllowedOrigin(origin)) return json({ error: 'origin_not_allowed' }, 403)

  const contentLength = Number(request.headers.get('Content-Length') || 0)
  if (contentLength > MAX_BODY_BYTES) return json({ error: 'payload_too_large' }, 413, origin)

  let payload: unknown
  try {
    const text = await request.text()
    if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES) {
      return json({ error: 'payload_too_large' }, 413, origin)
    }
    payload = JSON.parse(text)
  } catch {
    return json({ error: 'invalid_json' }, 400, origin)
  }

  const body = payload as { schemaVersion?: unknown; entries?: unknown }
  if (body?.schemaVersion !== 1 || !Array.isArray(body.entries) ||
      body.entries.length < 1 || body.entries.length > MAX_BATCH_SIZE) {
    return json({ error: 'invalid_batch' }, 400, origin)
  }

  const entries = body.entries.map(sanitizeEntry)
  if (entries.some((entry) => entry === null)) {
    return json({ error: 'invalid_entry' }, 400, origin)
  }

  const receivedAt = new Date().toISOString()
  // One structured Observability event per batch. No KV list/put/delete calls,
  // no report-dispatch cooldown key, and no dependency on KV daily write quota.
  console.log('test_log_batch', {
    schemaVersion: 1,
    receivedAt,
    entryCount: entries.length,
    entries,
  })

  return json({ accepted: entries.length, receivedAt }, 202, origin)
}
