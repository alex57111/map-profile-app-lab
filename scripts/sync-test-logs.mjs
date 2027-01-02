// Fetches the latest bounded staging diagnostic events from Cloudflare Analytics Engine.
import { mkdirSync, writeFileSync } from "node:fs"
import { fetchAnalyticsEntries, MAX_REPORT_ENTRIES, REPORT_WINDOW_MINUTES, ANALYTICS_DATASET } from "./analytics-test-logs.mjs"

const { CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_ANALYTICS_READ_TOKEN } = process.env
const outputPath = new URL("../test-logs/latest.json", import.meta.url)

async function main() {
  const entries = await fetchAnalyticsEntries({
    accountId: CLOUDFLARE_ACCOUNT_ID,
    token: CLOUDFLARE_ANALYTICS_READ_TOKEN,
  })

  const payload = {
    schemaVersion: 1,
    source: "cloudflare-analytics-engine",
    dataset: ANALYTICS_DATASET,
    environment: "staging",
    windowMinutes: REPORT_WINDOW_MINUTES,
    maxEntries: MAX_REPORT_ENTRIES,
    entryCount: entries.length,
    entries,
  }
  const serialized = JSON.stringify(payload, null, 2) + "\n"
  mkdirSync(new URL("../test-logs/", import.meta.url), { recursive: true })
  writeFileSync(outputPath, serialized, "utf8")

  console.log("[sync-test-logs] REPORT_JSON_BEGIN")
  console.log(serialized)
  console.log("[sync-test-logs] REPORT_JSON_END")
  console.log(`[sync-test-logs] ${entries.length} latest Analytics Engine entries retrieved.`)
}

main().catch((error) => {
  console.error("[sync-test-logs] Failed:", error.message)
  process.exit(1)
})
