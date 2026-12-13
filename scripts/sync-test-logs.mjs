// Fetches the latest bounded staging test log report from the Cloudflare Worker.
import { mkdirSync, writeFileSync } from 'node:fs'

const { TEST_LOGS_API_URL, TEST_LOGS_API_TOKEN } = process.env
const outputPath = new URL('../test-logs/latest.json', import.meta.url)

if (!TEST_LOGS_API_URL || !TEST_LOGS_API_TOKEN) {
  throw new Error('Missing TEST_LOGS_API_URL or TEST_LOGS_API_TOKEN GitHub Actions secret.')
}

async function main() {
  const endpoint = new URL('/report', TEST_LOGS_API_URL)
  const response = await fetch(endpoint, {
    headers: { Authorization: `Bearer ${TEST_LOGS_API_TOKEN}`, Accept: 'application/json' },
  })
  if (!response.ok) {
    const body = await response.text()
    throw new Error(`Cloudflare Worker API ${response.status}: ${body.slice(0, 300)}`)
  }

  const report = await response.json()
  if (report?.schemaVersion !== 1 || report?.source !== 'cloudflare-workers-kv' || !Array.isArray(report.entries)) {
    throw new Error('Unexpected Cloudflare Worker report schema')
  }

  const entries = report.entries.slice(-100)
  const payload = {
    schemaVersion: 1,
    source: 'cloudflare-workers-kv',
    environment: 'staging',
    maxEntries: 100,
    entryCount: entries.length,
    entries,
  }
  const serialized = JSON.stringify(payload, null, 2) + '\n'
  mkdirSync(new URL('../test-logs/', import.meta.url), { recursive: true })
  writeFileSync(outputPath, serialized, 'utf8')

  console.log('[sync-test-logs] REPORT_JSON_BEGIN')
  console.log(serialized)
  console.log('[sync-test-logs] REPORT_JSON_END')
  console.log(`[sync-test-logs] ${entries.length} latest entries retrieved.`)
}

main().catch((error) => {
  console.error('[sync-test-logs] Failed:', error.message)
  process.exit(1)
})
