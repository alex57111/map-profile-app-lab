import assert from 'node:assert/strict'
import { DEFAULT_CFG, GridIndex, ProximityEngine } from '../src/engines/proximity/index.ts'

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

console.log('proximity: 6 scenarios passed')
