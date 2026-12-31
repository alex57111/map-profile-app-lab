import assert from 'node:assert/strict'
import { createGpsSourceFixDiagnostic } from '../src/engines/gpsDiagnostics.ts'

const now = 1_000_000
const good = createGpsSourceFixDiagnostic({
  source: 'browser-high', accuracy: 42, timestamp: now, timestampOrigin: 'provider',
}, now)
assert.equal(good.gpsQuality, 'good')
assert.equal(good.accuracyM, 42)
assert.equal(good.fixAgeMs, 0)
assert.equal(good.timestampOrigin, 'provider')

const poor = createGpsSourceFixDiagnostic({
  source: 'browser-coarse', accuracy: 120, timestamp: now - 2_000, timestampOrigin: 'provider',
}, now)
assert.equal(poor.gpsQuality, 'poor')
assert.equal(poor.fixAgeMs, 2_000)

const weak = createGpsSourceFixDiagnostic({
  source: 'browser-high', accuracy: 230, timestamp: now, timestampOrigin: 'provider',
}, now)
assert.equal(weak.gpsQuality, 'none', 'weak but valid fixes remain observable')
assert.equal(weak.reason, undefined)

const coarse = createGpsSourceFixDiagnostic({
  source: 'browser-coarse', accuracy: 7_000, timestamp: now, timestampOrigin: 'received',
}, now)
assert.equal(coarse.reason, 'accuracy_over_5km')

const stale = createGpsSourceFixDiagnostic({
  source: 'browser-high', accuracy: 20, timestamp: now - 30_001, timestampOrigin: 'provider',
}, now)
assert.equal(stale.reason, 'stale_timestamp')

const future = createGpsSourceFixDiagnostic({
  source: 'browser-high', accuracy: 20, timestamp: now + 5_001, timestampOrigin: 'provider',
}, now)
assert.equal(future.reason, 'future_timestamp')
assert.equal('latitude' in good, false, 'diagnostics do not contain coordinates')
assert.equal('longitude' in good, false, 'diagnostics do not contain coordinates')

console.log('gpsEngineDiagnostics: 11 checks passed')
