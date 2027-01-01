const baseUrl = process.env.TEST_LOG_PREVIEW_URL?.replace(/\/$/, '')
if (!baseUrl) throw new Error('TEST_LOG_PREVIEW_URL is required')

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
let health
let lastHealthError = 'not_checked'

// Cloudflare Pages deploy and GitHub Actions start independently. Wait for the
// branch Preview to become ready, then exercise the exact same-origin route.
for (let attempt = 1; attempt <= 30; attempt += 1) {
  try {
    const response = await fetch(`${baseUrl}/api/test-logs/health`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(8_000),
    })
    const body = await response.json().catch(() => null)
    if (response.ok && body?.ok === true && body?.storage === 'analytics_engine') {
      health = body
      break
    }
    lastHealthError = `HTTP ${response.status}: ${JSON.stringify(body)}`
  } catch (error) {
    lastHealthError = error instanceof Error ? error.message : 'network_error'
  }
  await pause(2_000)
}

if (!health) {
  console.error('[pages-test-logs-probe] Preview health check failed:', lastHealthError)
  process.exit(1)
}

const timestamp = new Date().toISOString()
const response = await fetch(`${baseUrl}/api/test-logs/ingest`, {
  method: 'POST',
  headers: {
    Origin: baseUrl,
    'content-type': 'text/plain;charset=UTF-8',
  },
  body: JSON.stringify({
    schemaVersion: 1,
    entries: [{
      id: Date.now(),
      timestamp,
      category: 'app',
      action: 'github_actions_pages_ingest_probe',
      details: { source: 'github_actions' },
    }],
  }),
  signal: AbortSignal.timeout(10_000),
})

const body = await response.json().catch(() => null)
if (response.status !== 202 || body?.accepted !== 1 || body?.storage !== 'analytics_engine') {
  console.error('[pages-test-logs-probe] Ingest failed:', response.status, body)
  process.exit(1)
}

console.log(JSON.stringify({
  health: { ok: health.ok, storage: health.storage },
  status: response.status,
  accepted: body.accepted,
  storage: body.storage,
  timestamp,
  receivedAt: body.receivedAt,
}))
