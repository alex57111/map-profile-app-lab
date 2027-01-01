import assert from 'node:assert/strict'
import { getMapDisplayPosition } from '../src/engines/gpsDisplayPosition.ts'
import type { GPSPosition } from '../src/types/geo.ts'

const raw: GPSPosition = {
  lat: 52.5, lng: 13.4, heading: 90, speed: 4, accuracy: 18,
  timestamp: 1_000, source: 'browser-high', timestampOrigin: 'provider',
}
// The display/recenter target can differ from raw GNSS by the accepted road snap distance.
const snapped: GPSPosition = { ...raw, lat: 52.5003, lng: 13.4003 }

assert.equal(getMapDisplayPosition(raw, null, 'checking', false), raw,
  'the raw live fix is displayed while road matching is pending')
assert.equal(getMapDisplayPosition(raw, null, 'unavailable', false), raw,
  'a failed road lookup must not hide a valid GPS fix')
assert.equal(getMapDisplayPosition(raw, null, 'off-road', false), raw,
  'off-road status must not hide the live position')
assert.equal(getMapDisplayPosition(raw, snapped, 'on-road', false), snapped,
  'a confirmed road match refines the displayed marker and is the recenter target')
assert.equal(getMapDisplayPosition(raw, snapped, 'on-road', true), raw,
  'simulation keeps its exact simulated coordinate')
assert.equal(getMapDisplayPosition(null, null, 'unavailable', false), null,
  'no live fix does not fabricate a position')

console.log('6/6 GPS display-position regression checks passed')
