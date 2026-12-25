const endpoint = 'https://map-profile-test-logs.avan77333.workers.dev'
const origin = 'https://smoke.map-profile-app-lab-preview.pages.dev'
const timestamp = new Date().toISOString()
const id = Date.now()

const response = await fetch(`${endpoint}/ingest`, {
  method: 'POST',
  headers: {
    Origin: origin,
    'content-type': 'application/json',
  },
  body: JSON.stringify({
    schemaVersion: 1,
    entries: [{
      id,
      timestamp,
      category: 'app',
      action: 'github_actions_ingest_probe',
      details: { source: 'github_actions' },
    }],
  }),
})

const body = await response.json().catch(() => null)
if (response.status !== 202 || body?.accepted !== 1) {
  console.error('[test-logs-probe] Ingest failed:', response.status, body)
  process.exit(1)
}

console.log(JSON.stringify({
  status: response.status,
  accepted: body.accepted,
  timestamp,
  originAccepted: origin,
  workerReceivedAt: body.receivedAt,
}))
