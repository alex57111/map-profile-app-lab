// Запуск: node --experimental-strip-types scripts/haversine.test.ts
// Геометрия оповещений: расстояние, азимут, «событие впереди» (eventsAhead).
import assert from 'node:assert/strict'
import { haversineMetres, bearingDeg, eventsAhead } from '../src/engines/haversine.ts'

const tests: Array<[string, () => void]> = []
const t = (n: string, f: () => void) => tests.push([n, f])

const LAT = 54
const LNG = 36
const M_PER_DEG = 111_194.93 // 6371000 * pi / 180
// Точка на расстоянии d метров от (LAT, LNG) по азимуту theta (плоское приближение, на сотнях метров точно).
const at = (d: number, theta: number) => ({
  lat: LAT + (d * Math.cos((theta * Math.PI) / 180)) / M_PER_DEG,
  lng: LNG + (d * Math.sin((theta * Math.PI) / 180)) / (M_PER_DEG * Math.cos((LAT * Math.PI) / 180)),
})
const near = (a: number, b: number, tol: number) => assert.ok(Math.abs(a - b) <= tol, `${a} vs ${b} (±${tol})`)

t('haversine: 1° широты ≈ 111.19 км', () => near(haversineMetres(0, 0, 1, 0), M_PER_DEG, 1))
t('haversine: нулевое расстояние и симметрия', () => {
  assert.equal(haversineMetres(LAT, LNG, LAT, LNG), 0)
  near(haversineMetres(54, 36, 55, 37), haversineMetres(55, 37, 54, 36), 1e-6)
})
t('haversine: 1° долготы сжимается с широтой (cos)', () => {
  near(haversineMetres(60, 0, 60, 1), M_PER_DEG * Math.cos((60 * Math.PI) / 180), 5)
})

t('bearing: стороны света от экватора', () => {
  near(bearingDeg(0, 0, 1, 0), 0, 1e-6)
  near(bearingDeg(0, 0, 0, 1), 90, 1e-6)
  near(bearingDeg(0, 0, -1, 0), 180, 1e-6)
  near(bearingDeg(0, 0, 0, -1), 270, 1e-6)
})
t('bearing: всегда в диапазоне [0, 360)', () => {
  for (const [a, b] of [[54, 36, 53.9, 35.9], [54, 36, 54.1, 35.9], [0, 0, 0, -0.001]]) {
    const v = bearingDeg(a, b, a + 0.01, b - 0.02)
    assert.ok(v >= 0 && v < 360, String(v))
  }
})

t('ahead: событие прямо по курсу в пределах дальности — есть', () => {
  const r = eventsAhead(LAT, LNG, 0, [at(300, 0)], 500, 30)
  assert.equal(r.length, 1)
  near(r[0].distanceM, 300, 2)
  near(r[0].angleDiff, 0, 0.5)
})
t('ahead: событие позади — нет', () => {
  assert.equal(eventsAhead(LAT, LNG, 0, [at(300, 180)], 500, 30).length, 0)
})
t('ahead: событие сбоку (90°) — нет', () => {
  assert.equal(eventsAhead(LAT, LNG, 0, [at(300, 90)], 500, 30).length, 0)
})
t('ahead: дальше lookAhead — нет, при увеличении дальности — есть', () => {
  assert.equal(eventsAhead(LAT, LNG, 0, [at(600, 0)], 500, 30).length, 0)
  assert.equal(eventsAhead(LAT, LNG, 0, [at(600, 0)], 700, 30).length, 1)
})
t('ahead: событие в той же точке (<1 м) игнорируется', () => {
  assert.equal(eventsAhead(LAT, LNG, 0, [{ lat: LAT, lng: LNG }], 500, 30).length, 0)
})
t('ahead: граница угла обзора — 20° внутри, 40° снаружи (fov 30)', () => {
  assert.equal(eventsAhead(LAT, LNG, 0, [at(300, 20)], 500, 30).length, 1)
  assert.equal(eventsAhead(LAT, LNG, 0, [at(300, 40)], 500, 30).length, 0)
})
t('ahead: сортировка по расстоянию, ближнее первым', () => {
  const far = at(400, 0)
  const close = at(100, 0)
  const r = eventsAhead(LAT, LNG, 0, [far, close], 500, 30)
  assert.equal(r.length, 2)
  assert.ok(r[0].distanceM < r[1].distanceM)
})
t('ahead: сохраняет поля исходного события', () => {
  const ev = { ...at(200, 0), id: 'x1', type: 'dps' }
  assert.equal(eventsAhead(LAT, LNG, 0, [ev], 500, 30)[0].event.id, 'x1')
})
t('ahead: курс на запад, событие на западе — есть (угол 270)', () => {
  assert.equal(eventsAhead(LAT, LNG, 270, [at(300, 270)], 500, 30).length, 1)
})
t('ahead: переход через север — курс 5°, событие на 355° (разница 10°) — есть', () => {
  assert.equal(eventsAhead(LAT, LNG, 5, [at(300, 355)], 500, 30).length, 1)
})

t('ahead: курс 355°, событие на 5° (разница 10°) — есть', () => {
  assert.equal(eventsAhead(LAT, LNG, 355, [at(300, 5)], 500, 30).length, 1)
})
t('ahead: курс 350°, событие на 15° (разница 25°) — есть', () => {
  assert.equal(eventsAhead(LAT, LNG, 350, [at(300, 15)], 500, 30).length, 1)
})
t('ahead: курс 5°, событие на 355° (разница 10°) — есть', () => {
  assert.equal(eventsAhead(LAT, LNG, 5, [at(300, 355)], 500, 30).length, 1)
})

let fail = 0
for (const [n, f] of tests) {
  try { f(); console.log('ok  ', n) } catch (e) { fail++; console.log('FAIL', n, (e as Error).message) }
}
console.log(`${tests.length - fail}/${tests.length}`)
process.exit(fail ? 1 : 0)
