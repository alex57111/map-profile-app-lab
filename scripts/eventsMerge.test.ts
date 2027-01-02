// Запуск: node --experimental-strip-types scripts/eventsMerge.test.ts
import assert from 'node:assert/strict'
import { applyChange, fromBroadcastPayload, isActiveRow, purgeExpired, type EventRow } from '../src/lib/eventsMerge.ts'

const NOW = Date.parse('2026-10-15T12:00:00Z')
const future = '2026-10-15T13:00:00Z'
const past = '2026-10-15T11:00:00Z'
const tests: Array<[string, () => void]> = []
const t = (n: string, f: () => void) => tests.push([n, f])

t('isActiveRow: null и будущее — живые, прошлое и мусор — нет', () => {
  assert.equal(isActiveRow({ id: '1', expires_at: null }, NOW), true)
  assert.equal(isActiveRow({ id: '1' }, NOW), true)
  assert.equal(isActiveRow({ id: '1', expires_at: future }, NOW), true)
  assert.equal(isActiveRow({ id: '1', expires_at: past }, NOW), false)
  assert.equal(isActiveRow({ id: '1', expires_at: 'not-a-date' }, NOW), false)
})
t('Broadcast INSERT maps record to the existing change contract', () => {
  assert.deepEqual(fromBroadcastPayload({ operation: 'INSERT', record: { id: 'a' }, old_record: null }), {
    eventType: 'INSERT', new: { id: 'a' }, old: null,
  })
})
t('Broadcast UPDATE and DELETE map record/old_record correctly', () => {
  assert.deepEqual(fromBroadcastPayload({ operation: 'UPDATE', record: { id: 'a', positive_votes: 1 }, old_record: { id: 'a' } }), {
    eventType: 'UPDATE', new: { id: 'a', positive_votes: 1 }, old: { id: 'a' },
  })
  assert.deepEqual(fromBroadcastPayload({ operation: 'DELETE', record: null, old_record: { id: 'a' } }), {
    eventType: 'DELETE', new: null, old: { id: 'a' },
  })
})
t('malformed or unsupported Broadcast payloads are ignored', () => {
  assert.equal(fromBroadcastPayload(null), null)
  assert.equal(fromBroadcastPayload({ operation: 'TRUNCATE' }), null)
  assert.equal(fromBroadcastPayload({ operation: 'INSERT', record: [] }), null)
})
t('INSERT добавляет живое событие', () => {
  const m = new Map<string, EventRow>()
  assert.equal(applyChange(m, { eventType: 'INSERT', new: { id: 'a', expires_at: future } }, NOW), true)
  assert.equal(m.size, 1)
})
t('INSERT уже истёкшего не добавляет', () => {
  const m = new Map<string, EventRow>()
  assert.equal(applyChange(m, { eventType: 'INSERT', new: { id: 'a', expires_at: past } }, NOW), false)
  assert.equal(m.size, 0)
})
t('UPDATE заменяет строку (голос, продление)', () => {
  const m = new Map<string, EventRow>([['a', { id: 'a', positive_votes: 0, expires_at: future }]])
  applyChange(m, { eventType: 'UPDATE', new: { id: 'a', positive_votes: 1, expires_at: future } }, NOW)
  assert.equal(m.get('a')?.positive_votes, 1)
  assert.equal(m.size, 1)
})
t('UPDATE с expires_at в прошлом (скрыто голосом «нет») убирает событие', () => {
  const m = new Map<string, EventRow>([['a', { id: 'a', expires_at: future }]])
  assert.equal(applyChange(m, { eventType: 'UPDATE', new: { id: 'a', expires_at: past } }, NOW), true)
  assert.equal(m.size, 0)
})
t('UPDATE события, которого не было (пришло до загрузки), добавляет его', () => {
  const m = new Map<string, EventRow>()
  applyChange(m, { eventType: 'UPDATE', new: { id: 'x', expires_at: null } }, NOW)
  assert.equal(m.has('x'), true)
})
t('DELETE убирает по old.id; неизвестный id — без изменений', () => {
  const m = new Map<string, EventRow>([['a', { id: 'a' }]])
  assert.equal(applyChange(m, { eventType: 'DELETE', old: { id: 'zzz' } }, NOW), false)
  assert.equal(applyChange(m, { eventType: 'DELETE', old: { id: 'a' } }, NOW), true)
  assert.equal(m.size, 0)
})
t('мусорные payload не ломают', () => {
  const m = new Map<string, EventRow>()
  assert.equal(applyChange(m, { eventType: 'INSERT', new: null }, NOW), false)
  assert.equal(applyChange(m, { eventType: 'DELETE', old: null }, NOW), false)
  assert.equal(applyChange(m, { eventType: 'UPDATE', new: {} }, NOW), false)
})
t('purgeExpired убирает только истёкшие', () => {
  const m = new Map<string, EventRow>([
    ['a', { id: 'a', expires_at: past }], ['b', { id: 'b', expires_at: future }], ['c', { id: 'c', expires_at: null }],
  ])
  assert.equal(purgeExpired(m, NOW), true)
  assert.deepEqual([...m.keys()].sort(), ['b', 'c'])
  assert.equal(purgeExpired(m, NOW), false)
})
t('числовой id приводится к строке одинаково в INSERT и DELETE', () => {
  const m = new Map<string, EventRow>()
  applyChange(m, { eventType: 'INSERT', new: { id: 7, expires_at: null } }, NOW)
  assert.equal(applyChange(m, { eventType: 'DELETE', old: { id: 7 } }, NOW), true)
})

let fail = 0
for (const [n, f] of tests) {
  try { f(); console.log('ok  ', n) } catch (e) { fail++; console.log('FAIL', n, (e as Error).message) }
}
console.log(`${tests.length - fail}/${tests.length}`)
process.exit(fail ? 1 : 0)
