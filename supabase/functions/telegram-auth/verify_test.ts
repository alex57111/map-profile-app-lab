// Запуск: deno test --allow-none supabase/functions/telegram-auth/verify_test.ts
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { derivePassword, displayNameOf, tgEmail, verifyInitData, verifyInitDataDetailed } from './verify.ts'

const TOKEN = '123456:TEST-token_not_real'
const NOW = 1_800_000_000

// Эталонная подпись по алгоритму из документации Telegram (на node:crypto, независимо от verify.ts).
function sign(fields: Record<string, string>, token = TOKEN): string {
  const dcs = Object.entries(fields).map(([k, v]) => `${k}=${v}`).sort().join('\n')
  const secret = createHmac('sha256', 'WebAppData').update(token).digest()
  const hash = createHmac('sha256', secret).update(dcs).digest('hex')
  return new URLSearchParams({ ...fields, hash }).toString()
}
const user = JSON.stringify({ id: 4242, first_name: 'Алексей', last_name: 'К', username: 'alex' })
const base = { auth_date: String(NOW - 60), query_id: 'AAH', user }

Deno.test('диагностика initData возвращает только безопасную категорию ошибки', async () => {
  assert.equal((await verifyInitDataDetailed('', TOKEN, NOW)).reason, 'empty')
  assert.equal((await verifyInitDataDetailed('auth_date=1', TOKEN, NOW)).reason, 'missing_hash')
  assert.equal((await verifyInitDataDetailed('hash=bad', TOKEN, NOW)).reason, 'malformed_hash')
  assert.equal((await verifyInitDataDetailed(sign(base, '999:OTHER'), TOKEN, NOW)).reason, 'signature_mismatch')
  assert.equal((await verifyInitDataDetailed(sign({ ...base, auth_date: String(NOW - 90_000) }), TOKEN, NOW)).reason, 'expired')
  assert.equal((await verifyInitDataDetailed(sign({ ...base, auth_date: String(NOW + 4_000) }), TOKEN, NOW)).reason, 'future_auth_date')
})

Deno.test('валидная подпись → пользователь', async () => {
  const u = await verifyInitData(sign(base), TOKEN, NOW)
  assert.equal(u?.id, 4242)
  assert.equal(displayNameOf(u!), 'Алексей К')
})
Deno.test('чужой токен бота → null', async () => {
  assert.equal(await verifyInitData(sign(base, '999:OTHER'), TOKEN, NOW), null)
})
Deno.test('изменённое поле → null', async () => {
  const s = sign(base).replace('4242', '1')
  assert.equal(await verifyInitData(s, TOKEN, NOW), null)
})
Deno.test('просрочено (> суток) → null', async () => {
  assert.equal(await verifyInitData(sign({ ...base, auth_date: String(NOW - 90_000) }), TOKEN, NOW), null)
})
Deno.test('дата из будущего → null', async () => {
  assert.equal(await verifyInitData(sign({ ...base, auth_date: String(NOW + 4_000) }), TOKEN, NOW), null)
})
Deno.test('без hash / пустая строка / без user → null', async () => {
  assert.equal(await verifyInitData('auth_date=1&user=%7B%7D', TOKEN, NOW), null)
  assert.equal(await verifyInitData('', TOKEN, NOW), null)
  assert.equal(await verifyInitData(sign({ auth_date: String(NOW - 5) }), TOKEN, NOW), null)
})
Deno.test('user.id не число → null', async () => {
  assert.equal(await verifyInitData(sign({ ...base, user: JSON.stringify({ id: '4242' }) }), TOKEN, NOW), null)
})
Deno.test('пароль детерминирован и зависит от id', async () => {
  const a = await derivePassword('secret', 1), b = await derivePassword('secret', 1), c = await derivePassword('secret', 2)
  assert.equal(a, b); assert.notEqual(a, c); assert.equal(a.length, 64)
  assert.equal(tgEmail(1), 'tg1@telegram-miniapp.local')
})
Deno.test('имя: запасные варианты', () => {
  assert.equal(displayNameOf({ id: 1, username: 'bob' }), '@bob')
  assert.equal(displayNameOf({ id: 1 }), 'Водитель')
})
