// Downloads staging test-log batches from Sentry into a bounded GitHub Actions artifact.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'

const { SENTRY_API_TOKEN, SENTRY_ORG, SENTRY_PROJECT } = process.env
const outputPath = new URL('../test-logs/latest.json', import.meta.url)

if (!SENTRY_API_TOKEN || !SENTRY_ORG || !SENTRY_PROJECT) {
  throw new Error('Missing SENTRY_API_TOKEN, SENTRY_ORG or SENTRY_PROJECT GitHub Actions secret.')
}

const endpoint = new URL(`https://sentry.io/api/0/projects/${encodeURIComponent(SENTRY_ORG)}/${encodeURIComponent(SENTRY_PROJECT)}/events/`)
endpoint.searchParams.set('statsPeriod', '30d')
endpoint.searchParams.set('query', 'message:MAP_PROFILE_TEST_LOG_BATCH environment:staging')
endpoint.searchParams.set('full', 'true')
endpoint.searchParams.set('per_page', '100')

async function main() {
  const response = await fetch(endpoint, {
    headers: { Authorization: `Bearer ${SENTRY_API_TOKEN}`, Accept: 'application/json' },
  })
  if (!response.ok) {
    const body = await response.text()
    throw new Error(`Sentry API ${response.status}: ${body.slice(0, 400)}`)
  }

  const events = await response.json()
  if (!Array.isArray(events)) throw new Error('Unexpected Sentry events response')

  const entries = []
  const sourceEvents = []
  for (const event of events) {
    const context = event.contexts?.test_log_batch ?? event.context?.test_log_batch
    if (!Array.isArray(context?.entries)) continue
    sourceEvents.push({
      eventId: event.eventID ?? event.id,
      timestamp: event.dateCreated ?? event.dateReceived ?? null,
    })
    for (const entry of context.entries) {
      if (!entry || typeof entry !== 'object' || typeof entry.timestamp !== 'string') continue
      entries.push(entry)
    }
  }

  const unique = new Map()
  for (const entry of entries) unique.set(`${entry.timestamp}:${entry.id}`, entry)
  const boundedEntries = [...unique.values()]
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp))
    .slice(-100)

  const payload = {
    schemaVersion: 1,
    source: 'sentry',
    environment: 'staging',
    maxEntries: 100,
    sourceEventCount: sourceEvents.length,
    latestSourceEvent: sourceEvents.sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp))).at(-1) ?? null,
    entries: boundedEntries,
  }
  const serialized = JSON.stringify(payload, null, 2) + '\\n'

  let previous = ''
  if (existsSync(outputPath)) previous = readFileSync(outputPath, 'utf8')
  if (previous !== serialized) {
    mkdirSync(new URL('../test-logs/', import.meta.url), { recursive: true })
    writeFileSync(outputPath, serialized, 'utf8')
  }

  console.log('[sync-test-logs] REPORT_JSON_BEGIN')
  console.log(serialized)
  console.log('[sync-test-logs] REPORT_JSON_END')
  console.log(`[sync-test-logs] ${boundedEntries.length} entries from ${sourceEvents.length} Sentry batches.`)
}

main().catch((error) => {
  console.error('[sync-test-logs] Failed:', error.message)
  process.exit(1)
})
