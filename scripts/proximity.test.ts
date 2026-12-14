import assert from 'node:assert/strict'
import { DEFAULT_CFG, findNearbyEvents, GridIndex, ProximityEngine } from '../src/engines/proximity/index.ts'

const event = { id: 'event-1', lat: 0, lng: 0 }
const nearFix = { lat: 0, lng: 0.0005, heading: null, speed: 0, accuracy: 5, ts: 1_000 }

const normalIndex = new GridIndex<typeof event>()
normalIndex.upsert(event)
const normalEngine = new ProximityEngine(normalIndex, { ...DEFAULT_CFG, radiusM: 100, hysteresisM: 20 })
assert.equal(
  normalEngine.update(nearFix, { triggerOnFirstFix: true }).length,
  1,
  'real GPS startup inside radius triggers an alert',
)

const simulatorIndex = new GridIndex<typeof event>()
simulatorIndex.upsert(event)
const simulatorEngine = new ProximityEngine(simulatorIndex, { ...DEFAULT_CFG, radiusM: 100, hysteresisM: 20 })
assert.equal(
  simulatorEngine.update(nearFix, { triggerOnFirstFix: true }).length,
  1,
  'GPS Simulator alerts when its initial test position is already near an event',
)
assert.equal(
  simulatorEngine.update({ ...nearFix, ts: 2_000 }, { triggerOnFirstFix: true }).length,
  0,
  'the same nearby event does not alert repeatedly without leaving the hysteresis zone',
)

const crossingIndex = new GridIndex<typeof event>()
crossingIndex.upsert(event)
const crossingEngine = new ProximityEngine(crossingIndex, { ...DEFAULT_CFG, radiusM: 100, hysteresisM: 20 })
assert.equal(crossingEngine.update({ ...nearFix, lng: 0.0015 }).length, 0)
assert.equal(
  crossingEngine.update({ ...nearFix, lng: 0.0005, ts: 4_000 }).length,
  1,
  'approaching from outside the radius triggers an alert',
)


// A road event may be created after the GPS engine has already processed its first fix.
const lateIndex = new GridIndex<typeof event>()
const lateEngine = new ProximityEngine(lateIndex, { ...DEFAULT_CFG, radiusM: 100, hysteresisM: 20 })
assert.equal(lateEngine.update(nearFix, { triggerOnFirstFix: true }).length, 0)
lateIndex.upsert({ ...event, id: 'event-created-nearby' })
assert.equal(
  lateEngine.update({ ...nearFix, ts: 2_000 }).length,
  1,
  'a newly created event already within the configured proximity radius triggers immediately',
)

// After a successful vote dismisses an alert, leaving the 35m rearm zone and
// approaching the same still-active event again must trigger a new alert.
const rearmIndex = new GridIndex<typeof event>()
rearmIndex.upsert(event)
const rearmEngine = new ProximityEngine(rearmIndex, { ...DEFAULT_CFG, radiusM: 100, hysteresisM: 20 })
assert.equal(rearmEngine.update(nearFix, { triggerOnFirstFix: true }).length, 1)
assert.equal(rearmEngine.update({ ...nearFix, lng: 0.0015, ts: 5_000 }).length, 0)
assert.equal(
  rearmEngine.update({ ...nearFix, ts: 8_000 }).length,
  1,
  'the same active event alerts again after leaving and re-entering the radius',
)

// Production close-range policy: alert within 20m, rearm after leaving 35m.
const closeIndex = new GridIndex<typeof event>()
closeIndex.upsert(event)
const closeEngine = new ProximityEngine(closeIndex, { ...DEFAULT_CFG, radiusM: 20, hysteresisM: 15 })
const closeFix = { ...nearFix, lng: 0.00015 }
assert.equal(closeEngine.update(closeFix, { triggerOnFirstFix: true }).length, 1)
assert.equal(closeEngine.update({ ...closeFix, ts: 2_000 }).length, 0)
assert.equal(closeEngine.update({ ...closeFix, lng: 0.0004, ts: 3_000 }).length, 0)
assert.equal(
  closeEngine.update({ ...closeFix, ts: 4_000 }).length,
  1,
  '20m alert rearms after the user leaves the 35m hysteresis boundary',
)

const oppositeHeadingIndex = new GridIndex<typeof event & { heading: number }>()
oppositeHeadingIndex.upsert({ ...event, heading: 180 })
const oppositeHeadingEngine = new ProximityEngine(oppositeHeadingIndex, { ...DEFAULT_CFG, radiusM: 100, hysteresisM: 20 })
assert.equal(
  oppositeHeadingEngine.update({ ...nearFix, heading: 0, speed: 5 }, { triggerOnFirstFix: true }).length,
  1,
  'event heading mismatch must not suppress a proximity alert',
)

// Direct 20m check is independent of heading and previous approach history.
const directEvents = [
  { id: 'closest', lat: 0, lng: 0 },
  { id: 'second', lat: 0, lng: 0.0001 },
  { id: 'outside', lat: 0, lng: 0.0003 },
]
const directFix = { lat: 0, lng: 0.00003, accuracy: 5 }
const directHits = findNearbyEvents(directEvents, directFix, 20)
assert.deepEqual(
  directHits.map((hit) => hit.event.id),
  ['closest', 'second'],
  'every active event within 20m is returned, nearest first, without requiring a previous approach fix',
)
assert.equal(
  findNearbyEvents(directEvents, { ...directFix, accuracy: 80 }, 20).length,
  0,
  'poor GPS accuracy must not create false close-range alerts',
)

// Exact 20m circle is direction-independent: north, east, south and west
// all trigger equally, while points just outside the radius do not.
const metresToLat = (m: number) => m / 110_574
const metresToLng = (m: number) => m / 111_320
const cardinalEvents = [
  { id: 'north', lat: metresToLat(19), lng: 0 },
  { id: 'east', lat: 0, lng: metresToLng(19) },
  { id: 'south', lat: -metresToLat(19), lng: 0 },
  { id: 'west', lat: 0, lng: -metresToLng(19) },
  { id: 'outside', lat: metresToLat(21), lng: 0 },
]
const cardinalHits = findNearbyEvents(cardinalEvents, { lat: 0, lng: 0, accuracy: 3 }, 20)
assert.deepEqual(
  cardinalHits.map((hit) => hit.event.id).sort(),
  ['east', 'north', 'south', 'west'],
  'the 20m alert radius is circular and independent of movement direction',
)

console.log('proximity: 9 scenarios passed')
