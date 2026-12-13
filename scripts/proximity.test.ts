import assert from 'node:assert/strict'
import { DEFAULT_CFG, GridIndex, ProximityEngine } from '../src/engines/proximity/index.ts'

const event = { id: 'event-1', lat: 0, lng: 0 }
const nearFix = { lat: 0, lng: 0.0005, heading: null, speed: 0, accuracy: 5, ts: 1_000 }

const normalIndex = new GridIndex<typeof event>()
normalIndex.upsert(event)
const normalEngine = new ProximityEngine(normalIndex, { ...DEFAULT_CFG, radiusM: 100, hysteresisM: 20 })
assert.equal(normalEngine.update(nearFix).length, 0, 'real GPS startup inside radius stays silent')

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

console.log('proximity: 3 checks passed')
