import test from 'node:test'
import assert from 'node:assert/strict'
import worker from '../cloudflare/test-logs-worker.mjs'

function createKv() {
  const values = new Map()
  const metadata = new Map()
  let getCalls = 0
  let deleteCalls = 0
  let listCalls = 0
  let lastPutOptions = null
  return {
    async get(key) { getCalls += 1; return values.get(key) ?? null },
    async put(key, value, options = {}) {
      values.set(key, value)
      lastPutOptions = options
      if (options.metadata) metadata.set(key, options.metadata)
    },
    async delete(key) { deleteCalls += 1; values.delete(key); metadata.delete(key) },
    async list({ prefix = '', limit = 1000, cursor } = {}) {
      listCalls += 1
      const keys = [...values.keys()].filter((key) => key.startsWith(prefix)).sort()
      const start = cursor ? Number(cursor) : 0
      const page = keys.slice(start, start + limit)
      const next = start + page.length
      return {
        keys: page.map((name) => ({ name, ...(metadata.has(name) ? { metadata: metadata.get(name) } : {}) })),
        list_complete: next >= keys.length,
        cursor: next >= keys.length ? undefined : String(next),
      }
    },
    seed(key, value, meta) { values.set(key, value); if (meta) metadata.set(key, meta) },
    getCalls() { return getCalls },
    deleteCalls() { return deleteCalls },
    listCalls() { return listCalls },
    lastPutOptions() { return lastPutOptions },
    size() { return values.size },
  }
}

function env() {
  return { TEST_LOGS: createKv(), REPORT_TOKEN: 'test-report-token' }
}

const origin = 'https://alex57111.github.io'
const validEntry = {
  id: 1,
  timestamp: '2026-12-13T10:00:00.000Z',
  category: 'ui',
  action: 'control_click',
  screen: '/map-profile-app-lab/',
  details: { target: 'button', privateValue: 'must-not-be-stored' },
}

test('health endpoint is available without credentials', async () => {
  const response = await worker.fetch(new Request('https://worker.test/health'), env())
  assert.equal(response.status, 200)
  assert.equal((await response.json()).ok, true)
})

test('ingest accepts a valid batch from the staging origin and filters unknown fields', async () => {
  const bindings = env()
  const backgroundTasks = []
  const executionContext = { waitUntil(promise) { backgroundTasks.push(promise) } }
  const response = await worker.fetch(new Request('https://worker.test/ingest', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ schemaVersion: 1, entries: [validEntry] }),
  }), bindings, executionContext)

  assert.equal(response.status, 202)
  assert.equal((await response.json()).accepted, 1)
  assert.equal(backgroundTasks.length, 1)
  await Promise.all(backgroundTasks)
  const reportResponse = await worker.fetch(new Request('https://worker.test/report', {
    headers: { Authorization: 'Bearer test-report-token' },
  }), bindings)
  const report = await reportResponse.json()
  assert.equal(report.entryCount, 1)
  assert.equal(report.entries[0].details.privateValue, undefined)
})

test('ingest uses per-record TTL and never lists or deletes KV keys', async () => {
  const bindings = env()
  const kv = bindings.TEST_LOGS
  for (let index = 0; index < 1200; index += 1) {
    kv.seed(`log:legacy-${String(index).padStart(5, '0')}`, JSON.stringify({ legacy: true }))
  }

  const response = await worker.fetch(new Request('https://worker.test/ingest', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ schemaVersion: 1, entries: [{ ...validEntry, id: 2 }] }),
  }), bindings, { waitUntil() {} })

  assert.equal(response.status, 202)
  const body = await response.json()
  assert.equal(body.accepted, 1)
  assert.deepEqual(body.retention, { strategy: 'kv_ttl', ttlSeconds: 7 * 24 * 60 * 60 })
  assert.equal(kv.getCalls(), 0)
  assert.equal(kv.listCalls(), 0)
  assert.equal(kv.deleteCalls(), 0)
  assert.equal(kv.lastPutOptions().expirationTtl, 7 * 24 * 60 * 60)
  assert.equal(kv.size(), 1201)
})

test('ingest rejects requests from any other origin', async () => {
  const response = await worker.fetch(new Request('https://worker.test/ingest', {
    method: 'POST',
    headers: { Origin: 'https://example.com', 'Content-Type': 'application/json' },
    body: JSON.stringify({ schemaVersion: 1, entries: [validEntry] }),
  }), env())
  assert.equal(response.status, 403)
})

test('ingest rejects malformed batches and oversized batches', async () => {
  const bindings = env()
  const malformed = await worker.fetch(new Request('https://worker.test/ingest', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ schemaVersion: 2, entries: [validEntry] }),
  }), bindings)
  assert.equal(malformed.status, 400)

  const tooMany = await worker.fetch(new Request('https://worker.test/ingest', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ schemaVersion: 1, entries: Array.from({ length: 11 }, (_, id) => ({ ...validEntry, id })) }),
  }), bindings)
  assert.equal(tooMany.status, 400)
})

test('report endpoint requires the configured bearer token', async () => {
  const response = await worker.fetch(new Request('https://worker.test/report'), env())
  assert.equal(response.status, 401)
})
