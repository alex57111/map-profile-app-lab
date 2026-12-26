// Telegram Mini App initData verification: HMAC primary, official Ed25519 fallback.
/** Extracts the Telegram ID from initData without validating its signature (Lab-only compatibility). */
export function telegramUserIdFromInitData(initData: string): number | null {
  if (typeof initData !== 'string' || !initData || initData.length > 8_192) return null
  try {
    const raw = new URLSearchParams(initData).get('user')
    if (!raw) return null
    const user: unknown = JSON.parse(raw)
    if (!user || typeof user !== 'object') return null
    const id = (user as Record<string, unknown>).id
    return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? id : null
  } catch {
    return null
  }
}

export interface TgUser {
  id: number
  first_name?: string
  last_name?: string
  username?: string
  language_code?: string
}
const enc = new TextEncoder()
const TELEGRAM_PRODUCTION_PUBLIC_KEY = 'e7bf03a2fa4602af4580703d88dda5bb59f32ed8b02a56c187fe7d34caed242d'

async function hmac(key: string | Uint8Array, data: string): Promise<Uint8Array> {
  const raw = (typeof key === 'string' ? enc.encode(key) : key) as BufferSource
  const k = await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(data)))
}
const toHex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}
function fromHex(value: string): Uint8Array<ArrayBuffer> {
  if (!/^(?:[0-9a-f]{2})+$/i.test(value)) throw new Error('invalid_hex')
  const pairs = value.match(/.{2}/g)!
  const out = new Uint8Array(new ArrayBuffer(pairs.length))
  pairs.forEach((pair, i) => { out[i] = Number.parseInt(pair, 16) })
  return out
}
function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/')
  const padded = base64 + '='.repeat((4 - base64.length % 4) % 4)
  const decoded = atob(padded)
  const out = new Uint8Array(new ArrayBuffer(decoded.length))
  for (let i = 0; i < decoded.length; i++) out[i] = decoded.charCodeAt(i)
  return out
}
export type InitDataFailureReason =
  | 'empty' | 'too_long' | 'missing_hash' | 'malformed_hash' | 'signature_mismatch'
  | 'missing_signature' | 'invalid_signature' | 'invalid_bot_id'
  | 'invalid_auth_date' | 'expired' | 'future_auth_date' | 'invalid_user_json' | 'invalid_user_id'

function validateFreshUser(params: URLSearchParams, nowSec: number, maxAgeSec: number):
  { user: TgUser; reason: null } | { user: null; reason: InitDataFailureReason } {
  const authDate = Number(params.get('auth_date'))
  if (!Number.isFinite(authDate) || authDate <= 0) return { user: null, reason: 'invalid_auth_date' }
  if (nowSec - authDate > maxAgeSec) return { user: null, reason: 'expired' }
  if (authDate - nowSec > 300) return { user: null, reason: 'future_auth_date' }
  let user: unknown
  try { user = JSON.parse(params.get('user') ?? 'null') } catch {
    return { user: null, reason: 'invalid_user_json' }
  }
  const u = user as TgUser | null
  if (!u || typeof u.id !== 'number' || !Number.isSafeInteger(u.id) || u.id <= 0) {
    return { user: null, reason: 'invalid_user_id' }
  }
  return { user: u, reason: null }
}

export async function verifyInitDataDetailed(
  initData: string, botToken: string, nowSec: number = Math.floor(Date.now() / 1000), maxAgeSec = 86_400,
): Promise<{ user: TgUser; reason: null } | { user: null; reason: InitDataFailureReason }> {
  if (!initData || !botToken) return { user: null, reason: 'empty' }
  if (initData.length > 8_192) return { user: null, reason: 'too_long' }
  const params = new URLSearchParams(initData)
  const hash = params.get('hash')
  if (!hash) return { user: null, reason: 'missing_hash' }
  if (!/^[0-9a-f]{64}$/.test(hash)) return { user: null, reason: 'malformed_hash' }
  params.delete('hash')
  const dataCheckString = [...params.entries()].map(([k, v]) => k + '=' + v).sort().join('\n')
  const secretKey = await hmac('WebAppData', botToken)
  const calc = toHex(await hmac(secretKey, dataCheckString))
  if (!timingSafeEqual(calc, hash)) return { user: null, reason: 'signature_mismatch' }
  return validateFreshUser(params, nowSec, maxAgeSec)
}

/** Telegram official third-party validation. Requires bot ID and initData signature field. */
export async function verifyInitDataEd25519(
  initData: string, botId: string, nowSec: number = Math.floor(Date.now() / 1000), maxAgeSec = 86_400,
): Promise<{ user: TgUser; reason: null } | { user: null; reason: InitDataFailureReason }> {
  if (!initData) return { user: null, reason: 'empty' }
  if (initData.length > 8_192) return { user: null, reason: 'too_long' }
  if (!/^\d+$/.test(botId)) return { user: null, reason: 'invalid_bot_id' }
  const params = new URLSearchParams(initData)
  const signature = params.get('signature')
  if (!signature) return { user: null, reason: 'missing_signature' }
  params.delete('hash')
  params.delete('signature')
  const pairs = [...params.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => k + '=' + v)
  const dataCheckString = botId + ':WebAppData\n' + pairs.join('\n')
  try {
    const publicKey = await crypto.subtle.importKey('raw', fromHex(TELEGRAM_PRODUCTION_PUBLIC_KEY), { name: 'Ed25519' }, false, ['verify'])
    const valid = await crypto.subtle.verify('Ed25519', publicKey, fromBase64Url(signature), enc.encode(dataCheckString))
    if (!valid) return { user: null, reason: 'invalid_signature' }
  } catch {
    return { user: null, reason: 'invalid_signature' }
  }
  return validateFreshUser(params, nowSec, maxAgeSec)
}
export async function verifyInitData(
  initData: string, botToken: string, nowSec: number = Math.floor(Date.now() / 1000), maxAgeSec = 86_400,
): Promise<TgUser | null> {
  return (await verifyInitDataDetailed(initData, botToken, nowSec, maxAgeSec)).user
}
export function tgEmail(tgId: number): string { return 'tg' + tgId + '@telegram-miniapp.local' }
export async function derivePassword(secret: string, tgId: number): Promise<string> {
  return toHex(await hmac(secret, 'tg-pw:' + tgId))
}
export function displayNameOf(u: TgUser): string {
  const full = [u.first_name, u.last_name].filter(Boolean).join(' ').trim()
  return (full || (u.username ? '@' + u.username : '') || 'Водитель').slice(0, 64)
}
