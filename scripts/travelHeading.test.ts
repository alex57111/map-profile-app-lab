import assert from 'node:assert/strict'
import { TravelHeadingTracker } from '../src/engines/travelHeading.ts'

const tests: Array<[string, () => void]> = []
const t = (name: string, fn: () => void) => tests.push([name, fn])
const makeFix = (overrides: Partial<Parameters<TravelHeadingTracker['update']>[0]> = {}) => ({
  lat: 52,
  lng: 5,
  accuracy: 5,
  timestamp: 1_000,
  heading: null,
  speed: null,
  ...overrides,
})
const north = (metres: number) => metres / 111_320
const east = (metres: number) => metres / (111_320 * Math.cos(52 * Math.PI / 180))

t('uses device course when movement and accuracy are reliable', () => {
  const tracker = new TravelHeadingTracker()
  assert.equal(tracker.update(makeFix({ heading: 123, speed: 8 })), 123)
})

t('accepts north as zero degrees', () => {
  const tracker = new TravelHeadingTracker()
  assert.equal(tracker.update(makeFix({ heading: 0, speed: 2 })), 0)
})

t('does not accept 360 degrees as a device course', () => {
  const tracker = new TravelHeadingTracker()
  assert.equal(tracker.update(makeFix({ heading: 360, speed: 5 })), null)
})

t('does not trust device course without a measured speed', () => {
  const tracker = new TravelHeadingTracker()
  assert.equal(tracker.update(makeFix({ heading: 90, speed: null })), null)
})

t('clears direction when speed indicates a stop', () => {
  const tracker = new TravelHeadingTracker()
  assert.equal(tracker.update(makeFix({ heading: 90, speed: 5 })), 90)
  assert.equal(tracker.update(makeFix({ timestamp: 2_000, heading: 90, speed: 0 })), null)
})

t('derives northbound course from sufficiently separated accurate fixes', () => {
  const tracker = new TravelHeadingTracker()
  assert.equal(tracker.update(makeFix()), null)
  const result = tracker.update(makeFix({ lat: 52 + north(25), timestamp: 6_000, accuracy: 5 }))
  assert.ok(result !== null && Math.abs(result) < 0.1)
})

t('derives eastbound course from sufficiently separated accurate fixes', () => {
  const tracker = new TravelHeadingTracker()
  tracker.update(makeFix())
  const result = tracker.update(makeFix({ lng: 5 + east(25), timestamp: 6_000, accuracy: 5 }))
  assert.ok(result !== null && Math.abs(result - 90) < 0.1)
})

t('does not derive direction from displacement inside GPS noise', () => {
  const tracker = new TravelHeadingTracker()
  tracker.update(makeFix())
  assert.equal(tracker.update(makeFix({ lat: 52 + north(10), timestamp: 6_000 })), null)
})

t('accumulates small consecutive fixes until slow movement is measurable', () => {
  const tracker = new TravelHeadingTracker()
  tracker.update(makeFix())
  assert.equal(tracker.update(makeFix({ lat: 52 + north(5), timestamp: 2_000 })), null)
  assert.equal(tracker.update(makeFix({ lat: 52 + north(10), timestamp: 3_000 })), null)
  const result = tracker.update(makeFix({ lat: 52 + north(16), timestamp: 4_000 }))
  assert.ok(result !== null && Math.abs(result) < 0.1)
})

t('does not slide the anchor forward on frequent sub-second fixes', () => {
  const tracker = new TravelHeadingTracker()
  tracker.update(makeFix())
  assert.equal(tracker.update(makeFix({ lat: 52 + north(6), timestamp: 1_500 })), null)
  const result = tracker.update(makeFix({ lat: 52 + north(16), timestamp: 2_500 }))
  assert.ok(result !== null && Math.abs(result) < 0.1)
})

t('resets the anchor after a derived movement interval expires', () => {
  const tracker = new TravelHeadingTracker()
  tracker.update(makeFix())
  assert.equal(tracker.update(makeFix({ lat: 52 + north(5), timestamp: 17_000 })), null)
  assert.equal(tracker.update(makeFix({ lat: 52 + north(6), timestamp: 21_000 })), null)
})

t('does not derive direction from fixes with weak accuracy', () => {
  const tracker = new TravelHeadingTracker()
  tracker.update(makeFix({ accuracy: 30 }))
  assert.equal(tracker.update(makeFix({ lat: 52 + north(100), accuracy: 30, timestamp: 6_000 })), null)
})

t('poor accuracy clears the previous reliable fix', () => {
  const tracker = new TravelHeadingTracker()
  tracker.update(makeFix())
  assert.equal(tracker.update(makeFix({ accuracy: 51, timestamp: 2_000 })), null)
  assert.equal(tracker.update(makeFix({ lat: 52 + north(25), timestamp: 7_000 })), null)
})

t('does not connect fixes across a long gap', () => {
  const tracker = new TravelHeadingTracker()
  tracker.update(makeFix())
  assert.equal(tracker.update(makeFix({ lat: 52 + north(25), timestamp: 20_000 })), null)
})

t('does not accept impossible measured speeds', () => {
  const tracker = new TravelHeadingTracker()
  assert.equal(tracker.update(makeFix({ heading: 45, speed: 71 })), null)
})

t('an implausible speed cannot seed a later derived course', () => {
  const tracker = new TravelHeadingTracker()
  assert.equal(tracker.update(makeFix({ speed: 71 })), null)
  assert.equal(tracker.update(makeFix({ lat: 52 + north(25), timestamp: 6_000 })), null)
})

t('reset clears the previous fix', () => {
  const tracker = new TravelHeadingTracker()
  tracker.update(makeFix())
  tracker.reset()
  assert.equal(tracker.update(makeFix({ lat: 52 + north(25), timestamp: 6_000 })), null)
})

let failed = 0
for (const [name, fn] of tests) {
  try {
    fn()
    console.log('ok  ', name)
  } catch (error) {
    failed++
    console.error('FAIL', name, (error as Error).message)
  }
}
console.log(String(tests.length - failed) + '/' + String(tests.length))
process.exit(failed ? 1 : 0)
