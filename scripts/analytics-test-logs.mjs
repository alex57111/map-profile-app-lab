export const ANALYTICS_DATASET = "map_profile_lab_logs"
export const REPORT_WINDOW_MINUTES = 5
export const MAX_REPORT_ENTRIES = 1000

const ALLOWED_CATEGORIES = new Set(["ui", "map", "gps", "app", "business", "error"])

export function buildAnalyticsQuery() {
  return `SELECT timestamp, blob1, blob2, blob3, blob4, blob5, double1
FROM ${ANALYTICS_DATASET}
WHERE timestamp >= NOW() - INTERVAL '${REPORT_WINDOW_MINUTES}' MINUTE
ORDER BY timestamp DESC
LIMIT ${MAX_REPORT_ENTRIES}
FORMAT JSON`
}

function parseDetails(value, rowIndex) {
  if (value === null || value === undefined || value === "") return {}
  let details
  try {
    details = typeof value === "string" ? JSON.parse(value) : value
  } catch {
    throw new Error(`Analytics Engine row ${rowIndex} has invalid details JSON`)
  }
  if (!details || typeof details !== "object" || Array.isArray(details)) {
    throw new Error(`Analytics Engine row ${rowIndex} details must be an object`)
  }
  return details
}

export function normalizeAnalyticsResponse(payload) {
  if (!payload || !Array.isArray(payload.data)) {
    throw new Error("Unexpected Cloudflare Analytics Engine response: data[] is missing")
  }

  return payload.data.map((row, index) => {
    const id = Number(row.double1)
    const timestamp = row.blob1
    const category = row.blob2
    const action = row.blob3
    const receivedAt = row.timestamp

    if (!Number.isSafeInteger(id) || id < 0) {
      throw new Error(`Analytics Engine row ${index} has an invalid event id`)
    }
    if (typeof timestamp !== "string" || !Number.isFinite(Date.parse(timestamp))) {
      throw new Error(`Analytics Engine row ${index} has an invalid event timestamp`)
    }
    if (!ALLOWED_CATEGORIES.has(category)) {
      throw new Error(`Analytics Engine row ${index} has an invalid category`)
    }
    if (typeof action !== "string" || !action.trim()) {
      throw new Error(`Analytics Engine row ${index} has an invalid action`)
    }

    const entry = {
      id,
      timestamp: new Date(timestamp).toISOString(),
      category,
      action,
      details: parseDetails(row.blob5, index),
    }
    if (typeof row.blob4 === "string" && row.blob4) entry.screen = row.blob4
    if (typeof receivedAt === "string" && Number.isFinite(Date.parse(receivedAt))) {
      entry.receivedAt = new Date(receivedAt).toISOString()
    }
    return entry
  }).sort((a, b) => a.timestamp.localeCompare(b.timestamp)).slice(-MAX_REPORT_ENTRIES)
}

export async function fetchAnalyticsEntries({ accountId, token, fetchImpl = fetch }) {
  if (!/^[a-f0-9]{32}$/i.test(accountId || "")) {
    throw new Error("CLOUDFLARE_ACCOUNT_ID must be a 32-character account id")
  }
  if (!token) throw new Error("Missing CLOUDFLARE_ANALYTICS_READ_TOKEN GitHub Actions secret")

  const response = await fetchImpl(
    `https://api.cloudflare.com/client/v4/accounts/${accountId}/analytics_engine/sql`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "text/plain; charset=utf-8",
        Accept: "application/json",
      },
      body: buildAnalyticsQuery(),
    },
  )

  if (!response.ok) {
    const body = (await response.text()).slice(0, 300)
    throw new Error(`Cloudflare Analytics Engine API ${response.status}: ${body}`)
  }

  return normalizeAnalyticsResponse(await response.json())
}
