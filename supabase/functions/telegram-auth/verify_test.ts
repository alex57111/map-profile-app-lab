// Run: deno test --allow-none supabase/functions/telegram-auth/verify_test.ts
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { derivePassword, displayNameOf, tgEmail, telegramUserIdFromInitData, verifyInitData, verifyInitDataEd25519 } from './verify.ts'
const TOKEN = '123456:TEST-token_not_real'
const NOW = 1_800_000_000
function sign(fields: Record<string, string>, token = TOKEN): string {
  const dcs = Object.entries(fields).map(([k, v]) => k + '=' + v).sort().join('\n')
  const secret = createHmac('sha256', 'WebAppData').update(token).digest()
  const hash = createHmac('sha256', secret).update(dcs).digest('hex')
  return new URLSearchParams({ ...fields, hash }).toString()
}
const user = JSON.stringify({ id: 4242, first_name: 'Алексей', last_name: 'К', username: 'alex' })
const base = { auth_date: String(NOW - 60), query_id: 'AAH', user }
const ED25519_FIXTURE = 'user=%7B%22id%22%3A279058397%2C%22first_name%22%3A%22Vladislav%20%2B%20-%20%3F%20%5C%2F%22%2C%22last_name%22%3A%22Kibenko%22%2C%22username%22%3A%22vdkfrost%22%2C%22language_code%22%3A%22ru%22%2C%22is_premium%22%3Atrue%2C%22allows_write_to_pm%22%3Atrue%2C%22photo_url%22%3A%22https%3A%5C%2F%5C%2Ft.me%5C%2Fi%5C%2Fuserpic%5C%2F320%5C%2F4FPEE4tmP3ATHa57u6MqTDih13LTOiMoKoLDRG4PnSA.svg%22%7D&chat_instance=8134722200314281151&chat_type=private&auth_date=1733584787&hash=2174df5b000556d044f3f020384e879c8efcab55ddea2ced4eb752e93e7080d6&signature=zL-ucjNyREiHDE8aihFwpfR9aggP2xiAo3NSpfe-p7IbCisNlDKlo7Kb6G4D0Ao2mBrSgEk4maLSdv6MLIlADQ'
Deno.test('HMAC valid signature returns user', async () => {
  const u = await verifyInitData(sign(base), TOKEN, NOW)
  assert.equal(u?.id, 4242); assert.equal(displayNameOf(u!), 'Алексей К')
})
Deno.test('HMAC rejects another bot token', async () => assert.equal(await verifyInitData(sign(base, '999:OTHER'), TOKEN, NOW), null))
Deno.test('HMAC rejects tampered field', async () => assert.equal(await verifyInitData(sign(base).replace('4242', '1'), TOKEN, NOW), null))
Deno.test('HMAC rejects expired and future data', async () => {
  assert.equal(await verifyInitData(sign({ ...base, auth_date: String(NOW - 90_000) }), TOKEN, NOW), null)
  assert.equal(await verifyInitData(sign({ ...base, auth_date: String(NOW + 4_000) }), TOKEN, NOW), null)
})
Deno.test('HMAC rejects malformed data and user IDs', async () => {
  assert.equal(await verifyInitData('auth_date=1&user=%7B%7D', TOKEN, NOW), null)
  assert.equal(await verifyInitData('', TOKEN, NOW), null)
  assert.equal(await verifyInitData(sign({ ...base, user: JSON.stringify({ id: '4242' }) }), TOKEN, NOW), null)
})
Deno.test('Ed25519 verifies Telegram official production example', async () => {
  const result = await verifyInitDataEd25519(ED25519_FIXTURE, '7342037359', 1733584790)
  assert.equal(result.user?.id, 279058397)
})
Deno.test('Ed25519 rejects tampered data and missing signature', async () => {
  const tampered = ED25519_FIXTURE.replace('chat_type=private', 'chat_type=group')
  const badSignature = await verifyInitDataEd25519(tampered, '7342037359', 1733584790)
  assert.equal(badSignature.user, null)
  assert.equal(badSignature.reason, 'invalid_signature')
  const missingSignature = await verifyInitDataEd25519('auth_date=1733584787&hash=00', '7342037359', 1733584790)
  assert.equal(missingSignature.user, null)
  assert.equal(missingSignature.reason, 'missing_signature')
})
Deno.test('Ed25519 rejects invalid bot ID', async () => {
  const result = await verifyInitDataEd25519('auth_date=1&hash=00', '0', NOW)
  assert.equal(result.user, null)
})
Deno.test('password is deterministic; profile helpers stay stable', async () => {
  const a = await derivePassword('secret', 1), b = await derivePassword('secret', 1), c = await derivePassword('secret', 2)
  assert.equal(a, b); assert.notEqual(a, c); assert.equal(a.length, 64); assert.equal(tgEmail(1), 'tg1@telegram-miniapp.local')
})
Deno.test('display name fallback', () => {
  assert.equal(displayNameOf({ id: 1, username: 'bob' }), '@bob')
  assert.equal(displayNameOf({ id: 1 }), 'Водитель')
})

Deno.test('Lab ID-only compatibility extracts ID from legacy initData without checking signature', () => {
  const legacy = new URLSearchParams({ user: JSON.stringify({ id: 6860457401 }), hash: 'not-validated' }).toString()
  assert.equal(telegramUserIdFromInitData(legacy), 6860457401)
})
Deno.test('Lab ID-only compatibility rejects malformed or unsafe legacy IDs', () => {
  assert.equal(telegramUserIdFromInitData('user=%7B'), null)
  assert.equal(telegramUserIdFromInitData('auth_date=1'), null)
  assert.equal(telegramUserIdFromInitData(new URLSearchParams({ user: JSON.stringify({ id: '6860457401' }) }).toString()), null)
  assert.equal(telegramUserIdFromInitData(new URLSearchParams({ user: JSON.stringify({ id: 0 }) }).toString()), null)
})
