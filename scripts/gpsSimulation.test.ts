import assert from 'node:assert/strict'
import { advanceSimulatedPosition } from '../src/engines/gpsSimulation.ts'
import type { GPSPosition } from '../src/types/geo.ts'

const start: GPSPosition = {
  lat: 0, lng: 0, heading: 0, speed: 0, accuracy: 8, timestamp: 1_000,
}

const north = advanceSimulatedPosition(start, 36, 0, 1_000, 2_000)
assert.ok(north.lat > start.lat, 'northbound movement increases latitude')
assert.ok(Math.abs(north.lng) < 1e-8, 'northbound movement keeps longitude')
assert.equal(north.speed, 10, 'km/h is converted to meters/second')
assert.equal(north.timestamp, 2_000)

const east = advanceSimulatedPosition(start, 36, 90, 1_000, 3_000)
assert.ok(east.lng > start.lng, 'eastbound movement increases longitude')
assert.ok(Math.abs(east.lat) < 1e-8, 'eastbound movement keeps latitude')

const stopped = advanceSimulatedPosition(start, 0, 180, 1_000, 4_000)
assert.equal(stopped.lat, start.lat)
assert.equal(stopped.lng, start.lng)
assert.equal(stopped.speed, 0)

const wrapped = advanceSimulatedPosition(
  { ...start, lng: 179.9999 },
  160, 90, 10_000, 5_000,
)
assert.ok(wrapped.lng >= -180 && wrapped.lng <= 180, 'longitude remains normalized')
assert.equal(advanceSimulatedPosition(start, 10, 450, 1_000).heading, 90)

console.log('gpsSimulation: 5 checks passed')
