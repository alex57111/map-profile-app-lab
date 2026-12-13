import assert from 'node:assert/strict'
import { hasFreshGpsFix, selectGpsSource, type GpsSourceCandidate } from '../src/engines/gpsSourceArbitration.ts'

const candidate = (source: string, accuracy: number, receivedAt: number): GpsSourceCandidate<string> => ({
  source, accuracy, receivedAt, fix: source,
})

const now = 10_000
assert.equal(
  selectGpsSource([candidate('telegram', 8, now), candidate('browser-high', 35, now)], null, now)?.source,
  'telegram',
  'more accurate Telegram fix wins',
)
assert.equal(
  selectGpsSource([candidate('telegram', 35, now), candidate('browser-high', 8, now)], null, now)?.source,
  'browser-high',
  'more accurate browser fix can replace a coarse Telegram fix',
)
assert.equal(
  selectGpsSource([candidate('current', 10, now), candidate('new', 9, now)], 'current', now)?.source,
  'current',
  'small accuracy changes do not cause source oscillation',
)
assert.equal(
  selectGpsSource([candidate('current', 30, now), candidate('new', 8, now)], 'current', now)?.source,
  'new',
  'a substantially better source takes over',
)
assert.equal(
  selectGpsSource([candidate('stale', 5, now - 8_001)], null, now),
  null,
  'stale fixes are never selected',
)
assert.equal(
  selectGpsSource([candidate('future', 5, now + 1)], null, now),
  null,
  'future timestamps are rejected',
)

assert.equal(hasFreshGpsFix(now - 1_000, now, 15_000), true, 'recent fix suppresses errors from another source')
assert.equal(hasFreshGpsFix(now - 15_001, now, 15_000), false, 'stale fix no longer suppresses source errors')
assert.equal(hasFreshGpsFix(now + 1, now, 15_000), false, 'future fix timestamp is invalid')
assert.equal(hasFreshGpsFix(0, now, 15_000), false, 'missing fix is not fresh')

console.log('gpsSourceArbitration: 10 checks passed')
