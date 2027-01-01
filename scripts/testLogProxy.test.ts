import assert from 'node:assert/strict'
import { onRequest } from '../functions/api/test-logs/[[path]].ts'

const originalLog = console.log
const originalError = console.error
const captured: unknown[][] = []
const errors: unknown[][] = []
console.log = (...args: unknown[]) => { captured.push(args) }
console.error = (...args: unknown[]) => { errors.push(args) }

function createAnalytics() {
  const points: Array<{ blobs?: string[]; doubles?: number[]; indexes?: string[] }> = []
  return {
    points,
    writeDataPoint(data: { blobs?: string[]; doubles?: number[]; indexes?: string[] }) {
      points.push(data)
    },
  }
}

try {
  const origin = 'https://1234abcd.map-profile-app-lab-preview.pages.dev'
  const analytics = createAnalytics()
  const response = await onRequest({
    request: new Request('https://preview.example/api/test-logs/ingest', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'text/plain;charset=UTF-8' },
      body: JSON.stringify({
        schemaVersion: 1,
        entries: [{
          id: 1,
          timestamp: '2026-12-31T17:00:00.000Z',
          category: 'gps',
          action: 'gps_source_selected',
          screen: '/map?private=ignored',
          details: { source: 'browser-high', accuracyM: 42, timestampOrigin: 'provider', privateValue: 'must-not-store' },
        }, {
          id: 2,
          timestamp: '2026-12-31T17:00:01.000Z',
          category: 'error',
          action: 'window_error',
          details: { errorType: 'javascript' },
        }],
      }),
    }),
    params: { path: 'ingest' },
    env: { TEST_LOGS_ANALYTICS: analytics },
  })

  assert.equal(response.status, 202)
  const acknowledgement = await response.json() as { accepted: number; storage: string }
  assert.equal(acknowledgement.accepted, 2)
  assert.equal(acknowledgement.storage, 'analytics_engine')
  assert.equal(analytics.points.length, 2, 'one durable analytics datapoint is written per event')
  assert.equal(analytics.points[0].blobs?.[0], '2026-12-31T17:00:00.000Z')
  assert.equal(analytics.points[0].blobs?.[1], 'gps')
  assert.equal(analytics.points[0].blobs?.[2], 'gps_source_selected')
  assert.equal(analytics.points[0].blobs?.[3], '/map')
  assert.equal(analytics.points[0].blobs?.[4]?.includes('privateValue'), false)
  assert.equal(captured.length, 1, 'accepted batch emits one live-tail summary')
  assert.equal(captured[0][0], 'test_log_batch_accepted')

  const health = await onRequest({
    request: new Request('https://preview.example/api/test-logs/health', { headers: { Origin: origin } }),
    params: { path: 'health' },
    env: { TEST_LOGS_ANALYTICS: analytics },
  })
  assert.equal(health.status, 200)
  assert.equal((await health.json() as { storage: string }).storage, 'analytics_engine')

  const noStorage = await onRequest({
    request: new Request('https://preview.example/api/test-logs/ingest', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ schemaVersion: 1, entries: [{
        id: 3, timestamp: new Date().toISOString(), category: 'gps', action: 'gps_fix',
      }] }),
    }),
    params: { path: 'ingest' },
  })
  assert.equal(noStorage.status, 503, 'never acknowledge a batch without persistent storage')
  assert.equal((await noStorage.json() as { error: string }).error, 'storage_unavailable')

  const rejected = await onRequest({
    request: new Request('https://preview.example/api/test-logs/ingest', {
      method: 'POST',
      headers: { Origin: 'https://untrusted.example', 'Content-Type': 'application/json' },
      body: JSON.stringify({ schemaVersion: 1, entries: [{ id: 4, timestamp: new Date().toISOString(), category: 'gps', action: 'gps_fix' }] }),
    }),
    params: { path: 'ingest' },
    env: { TEST_LOGS_ANALYTICS: analytics },
  })
  assert.equal(rejected.status, 403)
  assert.equal(analytics.points.length, 2, 'rejected origins are never stored')
} finally {
  console.log = originalLog
  console.error = originalError
}

console.log('testLogProxy: 17 assertions passed')
