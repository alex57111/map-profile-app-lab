import assert from 'node:assert/strict'
import { recordTestLog } from '../src/lib/testLog.ts'

const values = new Map<string, string>()
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  },
})
Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: { dispatchEvent: () => true },
})
Object.defineProperty(globalThis, 'CustomEvent', {
  configurable: true,
  value: class CustomEvent { constructor(type: string) { this.type = type } },
})
// Prevent the asynchronous transport timer; this test targets synchronous sanitization only.
;(globalThis as any).setTimeout = () => 1
;(globalThis as any).clearTimeout = () => undefined

recordTestLog({
  category: 'gps',
  action: 'gps_diagnostics_test',
  details: {
    accuracyM: 12,
    fixAgeMs: 250,
    eventCount: 3,
    candidateCount: 4,
    queueCount: 2,
    alertRadiusM: 800,
    nearest1DistanceM: 120,
    nearest2DistanceM: 240,
    nearest3DistanceM: 360,
    nearest1Id: 'event-1',
    nearest1Type: 'camera',
    nearest1NorthM: 10,
    nearest1EastM: 20,
    nearest2Id: 'event-2',
    nearest2Type: 'accident',
    nearest2NorthM: 30,
    nearest2EastM: 40,
    nearest3Id: 'event-3',
    nearest3Type: 'repair',
    nearest3NorthM: 50,
    nearest3EastM: 60,
    decision: 'accepted',
    reason: 'fresh_fix',
    simulated: false,
    displayedEventId: 'event-1',
    telegramId: 'must-not-be-recorded',
  },
})

const stored = JSON.parse(values.get('map-profile-test-log-v1') ?? '[]')
assert.equal(stored.length, 1)
const details = stored[0].details
for (const key of [
  'accuracyM', 'fixAgeMs', 'eventCount', 'candidateCount', 'queueCount', 'alertRadiusM',
  'nearest1DistanceM', 'nearest2DistanceM', 'nearest3DistanceM', 'nearest1Id', 'nearest1Type',
  'nearest1NorthM', 'nearest1EastM', 'nearest2Id', 'nearest2Type', 'nearest2NorthM',
  'nearest2EastM', 'nearest3Id', 'nearest3Type', 'nearest3NorthM', 'nearest3EastM',
  'decision', 'reason', 'simulated', 'displayedEventId',
]) assert.ok(Object.hasOwn(details, key), `expected safe GPS detail ${key}`)
assert.equal(Object.hasOwn(details, 'telegramId'), false)
console.log('testLog safe GPS details: passed')
