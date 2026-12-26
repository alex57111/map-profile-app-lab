// Запуск: node --experimental-strip-types scripts/gpsQuality.test.ts
// Качество связи GPS для плашки: good (зелёный) / poor (жёлтый) / none (красный).
import assert from 'node:assert/strict'
import { canCreateManualEvent, gpsQuality, isValidGpsAccuracy } from '../src/engines/gpsQuality.ts'
import type { GPSState } from '../src/types/geo.ts'

const tests: Array<[string, () => void]> = []
const t = (n: string, f: () => void) => tests.push([n, f])

const NOW = 1_000_000
const st = (p: Partial<GPSState>): GPSState => ({ position: null, status: 'active', error: null, ...p })

t('denied, idle, lost и error — всегда none', () => {
  for (const status of ['denied', 'idle', 'lost', 'error'] as const) {
    assert.equal(gpsQuality(st({ status, lastFixAt: NOW }), NOW), 'none', status)
  }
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
  assert.equal(gpsQuality(st({ lastFixAt: NOW - 5_000, lastAccuracy: 10 }), NOW), 'good')
  assert.equal(gpsQuality(st({ lastFixAt: NOW - 12_000, lastAccuracy: 10 }), NOW), 'good')
})
t('фикс 12–30 с — poor, старше 30 с — none', () => {
  assert.equal(gpsQuality(st({ lastFixAt: NOW - 12_001, lastAccuracy: 10 }), NOW), 'poor')
  assert.equal(gpsQuality(st({ lastFixAt: NOW - 30_000, lastAccuracy: 10 }), NOW), 'poor')
  assert.equal(gpsQuality(st({ lastFixAt: NOW - 30_001, lastAccuracy: 10 }), NOW), 'none')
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
t('точность неизвестна — не считается уверенной', () => {
  assert.equal(gpsQuality(st({ lastFixAt: NOW - 1_000 }), NOW), 'poor')
  assert.equal(gpsQuality(st({ status: 'acquiring', lastFixAt: NOW - 1_000, lastAccuracy: 222 }), NOW), 'none')
})
t('валидность точности: null/NaN/Infinity/ноль не принимаются', () => {
  assert.equal(isValidGpsAccuracy(5), true)
  assert.equal(isValidGpsAccuracy(50), true)
  assert.equal(isValidGpsAccuracy(0), false)
  assert.equal(isValidGpsAccuracy(Number.NaN), false)
  assert.equal(isValidGpsAccuracy(Number.POSITIVE_INFINITY), false)
})
t('обычный пользователь создаёт событие только при хорошем GPS; GPS TEST и админ имеют отдельные разрешения', () => {
  const position = { lat: 52, lng: 36, heading: 0, speed: 0, accuracy: 10, timestamp: NOW }
  assert.equal(canCreateManualEvent(st({ position, lastFixAt: NOW, lastAccuracy: 10 }), NOW), true)
  assert.equal(canCreateManualEvent(st({ position, lastFixAt: NOW, lastAccuracy: 100 }), NOW), false,
    'ordinary user is blocked by poor GPS')
  assert.equal(canCreateManualEvent(st({ position, lastFixAt: NOW, lastAccuracy: 100 }), NOW, true), true,
    'GPS TEST can create events at its simulated coordinates even in poor-quality mode')
  assert.equal(canCreateManualEvent(st({ position: null, status: 'lost', lastFixAt: NOW }), NOW), false,
    'ordinary user is blocked when GPS position is unavailable')
  assert.equal(canCreateManualEvent(st({ position, lastFixAt: NOW - 31_000 }), NOW), false,
    'ordinary user is blocked by stale GPS')
  assert.equal(canCreateManualEvent(st({ position: null, status: 'lost' }), NOW, false, true), true,
    'admin can select a point on the map without a GPS fix')
  assert.equal(canCreateManualEvent(st({ position, lastFixAt: NOW, lastAccuracy: 500 }), NOW, false, true), true,
    'admin can create events when GPS quality is poor')
})

let fail = 0
for (const [n, f] of tests) {
  try { f(); console.log('ok  ', n) } catch (e) { fail++; console.log('FAIL', n, (e as Error).message) }
}
console.log(`${tests.length - fail}/${tests.length}`)
process.exit(fail ? 1 : 0)
