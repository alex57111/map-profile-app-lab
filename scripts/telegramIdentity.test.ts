import test from 'node:test'
import assert from 'node:assert/strict'
import { getTelegramUserId } from '../src/lib/telegram.ts'

test('returns the numeric Telegram ID from initDataUnsafe', () => {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { Telegram: { WebApp: { initData: 'present', initDataUnsafe: { user: { id: 6860457401 } } } } },
  })
  assert.equal(getTelegramUserId(), 6860457401)
})

test('rejects missing, string, zero, negative and unsafe Telegram IDs', () => {
  const cases = [undefined, null, {}, { id: '6860457401' }, { id: 0 }, { id: -1 }, { id: Number.MAX_SAFE_INTEGER + 1 }]
  for (const user of cases) {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { Telegram: { WebApp: { initData: 'present', initDataUnsafe: { user } } } },
    })
    assert.equal(getTelegramUserId(), null)
  }
})
