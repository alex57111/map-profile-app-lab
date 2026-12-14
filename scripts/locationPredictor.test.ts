import assert from 'node:assert/strict'
import { predictPosition } from '../src/engines/locationPredictor.ts'
import type { GPSPosition } from '../src/types/geo.ts'

const base: GPSPosition = {
  lat: 52.52, lng: 13.405, heading: 90, speed: 10,
  accuracy: 5, timestamp: 10_000,
}

const moved = predictPosition(base, 11_000)
assert.ok(moved)
assert.ok(moved.lng > base.lng, 'eastbound movement advances longitude')
assert.ok(Math.abs(moved.lat - base.lat) < 1e-8, 'eastbound movement keeps latitude effectively unchanged')
assert.ok(moved.accuracy > base.accuracy, 'uncertainty grows with prediction age')
assert.equal(predictPosition(base, 20_001), null, 'prediction stops after max age')
assert.equal(predictPosition(base, 9_999), null, 'future fix is rejected')
assert.ok(Math.abs((predictPosition({ ...base, speed: 0 }, 11_000)?.lng ?? 0) - base.lng) < 1e-8, 'stationary fix does not drift')

const previousMovingFix: GPSPosition = { ...base, lng: base.lng - 0.00014, speed: 0, timestamp: 9_000 }
const currentMovingFix: GPSPosition = { ...base, speed: 0, timestamp: 10_000 }
const derivedMotion = predictPosition(currentMovingFix, 11_000, previousMovingFix)
assert.ok(derivedMotion && derivedMotion.lng > currentMovingFix.lng, 'movement is derived from consecutive fixes when device speed is unavailable')
assert.ok((derivedMotion?.speed ?? 0) > 1, 'derived speed is exposed in metres per second')

console.log('locationPredictor: 5 checks passed')
