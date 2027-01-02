import assert from "node:assert/strict"
import test from "node:test"
import {
  ANALYTICS_DATASET,
  MAX_REPORT_ENTRIES,
  REPORT_WINDOW_MINUTES,
  buildAnalyticsQuery,
  fetchAnalyticsEntries,
  normalizeAnalyticsResponse,
} from "./analytics-test-logs.mjs"

test("Analytics Engine query is restricted to the Lab dataset and recent bounded window", () => {
  const query = buildAnalyticsQuery()
  assert.match(query, new RegExp(`FROM ${ANALYTICS_DATASET}\\b`))
  assert.match(query, new RegExp(`INTERVAL '${REPORT_WINDOW_MINUTES}' MINUTE`))
  assert.match(query, new RegExp(`LIMIT ${MAX_REPORT_ENTRIES}\\b`))
  assert.match(query, /FORMAT JSON$/)
})

test("normalizes Analytics Engine blobs into the existing diagnostic entry schema", () => {
  const entries = normalizeAnalyticsResponse({
    data: [{
      timestamp: "2027-01-02T01:02:03.000Z",
      blob1: "2027-01-02T01:02:02.000Z",
      blob2: "gps",
      blob3: "gps_quality_changed",
      blob4: "/map",
      blob5: JSON.stringify({ gpsQuality: "good", accuracyM: 8 }),
      double1: 42,
    }],
  })
  assert.deepEqual(entries, [{
    id: 42,
    timestamp: "2027-01-02T01:02:02.000Z",
    category: "gps",
    action: "gps_quality_changed",
    details: { gpsQuality: "good", accuracyM: 8 },
    screen: "/map",
    receivedAt: "2027-01-02T01:02:03.000Z",
  }])
})

test("empty Analytics Engine result produces an empty report", () => {
  assert.deepEqual(normalizeAnalyticsResponse({ data: [] }), [])
})

test("rejects malformed Analytics Engine rows instead of silently publishing corrupt logs", () => {
  assert.throws(
    () => normalizeAnalyticsResponse({ data: [{ blob1: "bad", blob2: "gps", blob3: "x", double1: 1 }] }),
    /invalid event timestamp/,
  )
})

test("fetches Analytics Engine using the account-scoped SQL API and bearer token", async () => {
  let request
  const entries = await fetchAnalyticsEntries({
    accountId: "7363bf49717c7b2dece1ca910ae07271",
    token: "test-token",
    fetchImpl: async (url, options) => {
      request = { url, options }
      return { ok: true, json: async () => ({ data: [] }) }
    },
  })
  assert.deepEqual(entries, [])
  assert.equal(request.url, "https://api.cloudflare.com/client/v4/accounts/7363bf49717c7b2dece1ca910ae07271/analytics_engine/sql")
  assert.equal(request.options.method, "POST")
  assert.equal(request.options.headers.Authorization, "Bearer test-token")
  assert.match(request.options.body, /map_profile_lab_logs/)
})

test("fails closed when the Analytics Engine read token is missing", async () => {
  await assert.rejects(
    () => fetchAnalyticsEntries({ accountId: "7363bf49717c7b2dece1ca910ae07271", token: "" }),
    /CLOUDFLARE_ANALYTICS_READ_TOKEN/,
  )
})
