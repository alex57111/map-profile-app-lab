// Запуск: node --experimental-strip-types scripts/gpsQuality.test.ts
// Качество связи GPS для плашки: good (зелёный) / poor (жёлтый) / none (красный).
import assert from 'node:assert/strict'
import { gpsQuality, shouldRecoverGpsStatus } from '../src/engines/gpsQuality.ts'
import type { GPSState } from '../src/types/geo.ts'

const tests: Array<[string, () => void]> = []
const t = (n: string, f: () => void) => tests.push([n, f])

const NOW = 1_000_000
const st = (p: Partial<GPSState>): GPSState => ({ position: null, status: 'active', error: null, ...p })

t('trusted heartbeat recovers lost/error/acquiring only when a position exists', () => {
  assert.equal(shouldRecoverGpsStatus('lost', true, true), true)
  assert.equal(shouldRecoverGpsStatus('error', true, true), true)
  assert.equal(shouldRecoverGpsStatus('acquiring', true, true), true)
  assert.equal(shouldRecoverGpsStatus('lost', false, true), false)
  assert.equal(shouldRecoverGpsStatus('lost', true, false), false)
  assert.equal(shouldRecoverGpsStatus('denied', true, true), false)
  assert.equal(shouldRecoverGpsStatus('idle', true, true), false)
  assert.equal(shouldRecoverGpsStatus('active', true, true), false)
})

t('denied и idle — всегда none', () => {
  assert.equal(gpsQuality(st({ status: 'denied', lastFixAt: NOW }), NOW), 'none')
  assert.equal(gpsQuality(st({ status: 'idle', lastFixAt: NOW }), NOW), 'none')
})
t('lost — немедленно none даже при свежем последнем фиксе', () => {
  assert.equal(gpsQuality(st({ status: 'lost', lastFixAt: NOW - 1_000, lastAccuracy: 5 }), NOW), 'none')
  assert.equal(gpsQuality(st({ status: 'lost', lastFixAt: NOW - 29_000, lastAccuracy: 5 }), NOW), 'none')
  assert.equal(gpsQuality(st({ status: 'lost' }), NOW), 'none')
})
t('поиск первого фикса: до 15 с — poor, дольше — none', () => {
  assert.equal(gpsQuality(st({ status: 'acquiring', startedAt: NOW - 5_000 }), NOW), 'poor')
  assert.equal(gpsQuality(st({ status: 'acquiring', startedAt: NOW - 15_000 }), NOW), 'poor')
  assert.equal(gpsQuality(st({ status: 'acquiring', startedAt: NOW - 15_001 }), NOW), 'none')
})
t('поиск без startedAt — poor (отсчёт с текущего момента)', () => {
  assert.equal(gpsQuality(st({ status: 'acquiring' }), NOW), 'poor')
})
t('свежий фикс (≤12 с) — good', () => {
  assert.equal(gpsQuality(st({ lastFixAt: NOW - 5_000 }), NOW), 'good')
  assert.equal(gpsQuality(st({ lastFixAt: NOW - 12_000 }), NOW), 'good')
})
t('фикс 12–30 с — poor, старше 30 с — none', () => {
  assert.equal(gpsQuality(st({ lastFixAt: NOW - 12_001 }), NOW), 'poor')
  assert.equal(gpsQuality(st({ lastFixAt: NOW - 30_000 }), NOW), 'poor')
  assert.equal(gpsQuality(st({ lastFixAt: NOW - 30_001 }), NOW), 'none')
})
t('точность: ≤50 м good, ≤150 м poor, хуже — none (свежий фикс)', () => {
  const f = (acc: number) => gpsQuality(st({ lastFixAt: NOW - 1_000, lastAccuracy: acc }), NOW)
  assert.equal(f(20), 'good')
  assert.equal(f(50), 'good')
  assert.equal(f(51), 'poor')
  assert.equal(f(150), 'poor')
  assert.equal(f(151), 'none')
})
t('итог — худшее из давности и точности', () => {
  assert.equal(gpsQuality(st({ lastFixAt: NOW - 20_000, lastAccuracy: 10 }), NOW), 'poor')
  assert.equal(gpsQuality(st({ lastFixAt: NOW - 1_000, lastAccuracy: 500 }), NOW), 'none')
  assert.equal(gpsQuality(st({ lastFixAt: NOW - 40_000, lastAccuracy: 10 }), NOW), 'none')
})
t('точность неизвестна — оценка только по давности', () => {
  assert.equal(gpsQuality(st({ lastFixAt: NOW - 1_000 }), NOW), 'good')
})

let fail = 0
for (const [n, f] of tests) {
  try { f(); console.log('ok  ', n) } catch (e) { fail++; console.log('FAIL', n, (e as Error).message) }
}
console.log(`${tests.length - fail}/${tests.length}`)
process.exit(fail ? 1 : 0)
