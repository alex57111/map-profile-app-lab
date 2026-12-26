import { supabase } from './supabase'
import { getInitData, getTelegramWebApp, isInsideTelegram } from './telegram'
import { Sentry } from './sentry'
import { recordTestLog } from './testLog'

const USE_SUPABASE = import.meta.env.VITE_USE_SUPABASE === 'true'
let reported = false

function logTelegramAuth(action: string, details: Record<string, string | number | boolean | null>): void {
  recordTestLog({ category: 'app', action, details })
}

function safeServerErrorCode(value: unknown): string | undefined {
  const allowed = new Set([
    'not_configured', 'bad_request', 'invalid_init_data', 'create_failed',
    'update_failed', 'sign_in_failed', 'internal', 'method_not_allowed',
  ])
  return typeof value === 'string' && allowed.has(value) ? value : undefined
}

export async function trySignInWithTelegram(): Promise<boolean> {
  const webApp = getTelegramWebApp()
  const initData = getInitData()
  if (!USE_SUPABASE) {
    logTelegramAuth('telegram_auth_skipped', { reason: 'supabase_disabled' })
    return false
  }
  if (!webApp) {
    logTelegramAuth('telegram_auth_skipped', { reason: 'telegram_sdk_unavailable' })
    return false
  }
  if (!isInsideTelegram() || !initData) {
    logTelegramAuth('telegram_auth_skipped', {
      reason: 'init_data_empty',
      telegramPresent: true,
      initDataLength: initData.length,
    })
    return false
  }

  // Record only the presence of Telegram's optional Ed25519 field and parameter count.
  // Never log initData values, hashes, signatures, Telegram IDs, or tokens.
  const initParams = new URLSearchParams(initData)
  logTelegramAuth('telegram_init_data_shape', {
    signaturePresent: initParams.has('signature'),
    hashPresent: initParams.has('hash'),
    fieldCount: [...initParams.keys()].length,
    initDataLength: initData.length,
  })

  try {
    const { data, error } = await supabase.functions.invoke('telegram-auth', {
      body: { initData },
    })
    const s = data as { access_token?: string; refresh_token?: string } | null
    if (error || !s?.access_token || !s?.refresh_token) {
      let status: number | undefined
      let serverError: string | undefined
      if (error) {
        const candidate = error as typeof error & { status?: number; context?: Response }
        status = candidate.status ?? candidate.context?.status
        if (candidate.context) {
          try {
            const body = await candidate.context.clone().json() as { error?: unknown }
            serverError = safeServerErrorCode(body?.error)
          } catch { /* response body is not JSON */ }
        }
      }
      logTelegramAuth('telegram_auth_failed', {
        reason: error ? 'function_invoke_failed' : 'session_missing',
        ...(typeof status === 'number' ? { status } : {}),
        ...(serverError ? { errorCode: serverError } : {}),
      })
      throw new Error('telegram-auth request failed')
    }

    const { error: setErr } = await supabase.auth.setSession({
      access_token: s.access_token,
      refresh_token: s.refresh_token,
    })
    if (setErr) {
      logTelegramAuth('telegram_auth_failed', {
        reason: 'set_session_failed',
        ...(setErr.code ? { errorCode: setErr.code } : {}),
      })
      throw new Error('telegram-auth session could not be stored')
    }
    logTelegramAuth('telegram_auth_succeeded', { result: 'success' })
    return true
  } catch (e) {
    if (!reported) {
      reported = true
      Sentry.captureException(e, { tags: { op: 'trySignInWithTelegram' } })
    }
    return false
  }
}
