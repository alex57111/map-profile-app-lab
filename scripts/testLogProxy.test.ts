import assert from 'node:assert/strict'
import { onRequest } from '../functions/api/test-logs/[[path]].ts'

const originalLog = console.log
const captured: unknown[][] = []
console.log = (...args: unknown[]) => { captured.push(args) }

try {
  const origin = 'https://1234abcd.map-profile-app-lab-preview.pages.dev'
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
          details: { source: 'browser-high', accuracyM: 42, timestampOrigin: 'provider', privateValue: 'must-not-log' },
        }],
      }),
    }),
    params: { path: 'ingest' },
  })

  assert.equal(response.status, 202)
  const acknowledgement = await response.json() as { accepted: number }
  assert.equal(acknowledgement.accepted, 1)
  assert.equal(captured.length, 1, 'one Observability record is emitted per batch')
  assert.equal(captured[0][0], 'test_log_batch')
  const logged = captured[0][1] as { entries: Array<{ screen?: string; details?: Record<string, unknown> }> }
  assert.equal(logged.entries[0].screen, '/map')
  assert.equal(logged.entries[0].details?.source, 'browser-high')
  assert.equal(logged.entries[0].details?.accuracyM, 42)
  assert.equal(logged.entries[0].details?.timestampOrigin, 'provider')
  assert.equal(logged.entries[0].details?.privateValue, undefined)
  
  const rejected = await onRequest({
    request: new Request('https://preview.example/api/test-logs/ingest', {
      method: 'POST',
      headers: { Origin: 'https://untrusted.example', 'Content-Type': 'application/json' },
      body: JSON.stringify({ schemaVersion: 1, entries: [{ id: 2, timestamp: new Date().toISOString(), category: 'gps', action: 'gps_fix' }] }),
    }),
    params: { path: 'ingest' },
  })
  assert.equal(rejected.status, 403)
  assert.equal(captured.length, 1, 'rejected origins are never logged')
} finally {
  console.log = originalLog
}

console.log('testLogProxy: 11 assertions passed')
