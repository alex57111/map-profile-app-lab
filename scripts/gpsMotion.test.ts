import assert from 'node:assert/strict'
import { deriveGpsMotion } from '../src/engines/gpsMotion.ts'
import type { GPSPosition } from '../src/types/geo.ts'

const previous: GPSPosition = {
  lat: 52.52, lng: 13.405, heading: 90, speed: 0,
  accuracy: 5, timestamp: 10_000,
}
const eastbound: GPSPosition = {
  ...previous, lng: 13.40514, timestamp: 12_000,
}

const derived = deriveGpsMotion(previous, eastbound, null, null)
assert.ok(derived.speed > 5 && derived.speed < 10, 'derive speed from consecutive fixes')
assert.ok(Math.abs(derived.heading - 90) < 1, 'derive course from movement')

const sensorSpeed = deriveGpsMotion(previous, eastbound, 12, 180)
assert.equal(sensorSpeed.speed, 12, 'prefer a valid sensor speed')
assert.equal(sensorSpeed.heading, 180, 'prefer sensor course while moving')

const stationary = deriveGpsMotion(previous, { ...previous, lng: 13.405001, timestamp: 12_000 }, 0, null)
assert.equal(stationary.speed, 0, 'ignore small stationary GPS jitter')
assert.equal(stationary.heading, previous.heading, 'retain last course while stationary')

const impossible = deriveGpsMotion(previous, { ...previous, lng: 13.41, timestamp: 10_500 }, null, null)
assert.equal(impossible.speed, 0, 'reject impossible derived speed')
assert.equal(impossible.heading, previous.heading, 'do not derive course from an impossible jump')

const stale = deriveGpsMotion(previous, { ...eastbound, timestamp: 50_000 }, null, null)
assert.equal(stale.speed, 0, 'do not derive motion across a long GPS gap')

console.log('gpsMotion: 5 checks passed')
