import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { useAdapters } from './useAdapters'
import { Sentry } from '../lib/sentry'
import { recordTestLog } from '../lib/testLog'
import { trySignInWithTelegram } from '../lib/telegramAuth'
import { getTelegramUserId } from '../lib/telegram'
import type { AuthState, UserProfile } from '../types/user'

type AuthContextValue = AuthState & {
  signIn: () => Promise<void>
  updateProfile: (data: Partial<Pick<UserProfile, 'displayName' | 'phone'>>) => Promise<void>
  // Блок 6, п.4: вход в админ-режим (ProfileScreen) — проходит через
  // AuthAdapter, как и signIn/updateProfile, а не напрямую через
  // supabase-клиент из UI.
  becomeAdmin: (password: string) => Promise<void>
  // Заход 43: статус админа и выход из админ-режима.
  isAdmin: () => Promise<boolean>
  leaveAdmin: () => Promise<void>
}

const AuthContext = createContext<AuthContextValue | null>(null)

// v2.48: в режиме Supabase вход только через Telegram; в mock-режиме (разработка) анонимный вход остаётся.
const SUPABASE_STRICT = import.meta.env.VITE_USE_SUPABASE === 'true'
const LAB_ADMIN_TELEGRAM_ID = 6860457401
const LAB_PREVIEW_HOST_SUFFIX = '.map-profile-app-lab-preview.pages.dev'

function shouldAutoRestoreLabAdmin(): boolean {
  return SUPABASE_STRICT
    && typeof window !== 'undefined'
    && window.location.hostname.endsWith(LAB_PREVIEW_HOST_SUFFIX)
    && getTelegramUserId() === LAB_ADMIN_TELEGRAM_ID
}

interface Props { children: ReactNode }

// Единственное место, где реально стартует анонимный вход (auth.getCurrentUser()/
// signInAnonymous()) — раньше это был обычный хук, вызывавшийся независимо в
// ProfileScreen и (по задумке) должен был вызываться в LocationScreen, из-за
// чего signInAnonymous() мог не сработать вообще, если пользователь не заходил
// на экран профиля. Теперь один вход в дереве, состояние расшаривается через
// контекст — LocationScreen и ProfileScreen читают один и тот же useAuth().
export function AuthProvider({ children }: Props) {
  const { auth } = useAdapters()
  const [state, setState] = useState<AuthState>({ status: 'loading' })

  useEffect(() => {
    let cancelled = false
    auth.getCurrentUser().then(async (user) => {
      // Заход 57: внутри Telegram сначала пробуем вход по подписи Telegram (аккаунт «Telegram-ID»),
      // в том числе вместо старой анонимной сессии. Сбой → остаёмся как было (анонимно).
      if (!user || user.isAnonymous) {
        const telegramSignedIn = await trySignInWithTelegram()
        recordTestLog({ category: 'app', action: 'telegram_auth_result', details: { result: telegramSignedIn ? 'success' : 'failed' } })
        if (telegramSignedIn) {
          const tgUser = await auth.getCurrentUser().catch(() => null)
          if (tgUser) user = tgUser
        }
      }
      // v2.48: при работе с Supabase анонимный вход закрыт (сервер тоже отклоняет анонимов, SQL 0013).
      // Нет входа через Telegram → «не авторизован» (экран-подсказка), старая анонимная сессия сбрасывается.
      if (SUPABASE_STRICT && (!user || user.isAnonymous)) {
        await auth.signOut().catch(() => {})
        recordTestLog({ category: 'app', action: 'auth_state', details: { status: 'unauthenticated' } })
        if (!cancelled) setState({ status: 'unauthenticated' })
        return
      }
      if (cancelled) return
      if (user) {
        // Lab-only: restore admin mode on each fresh Mini App launch for the
        // single allowlisted owner. The RPC independently verifies auth.uid()
        // against the private Telegram allowlist; no client-supplied ID grants access.
        if (shouldAutoRestoreLabAdmin()) {
          try {
            await auth.restoreLabAdmin()
            recordTestLog({ category: 'app', action: 'lab_admin_auto_restore', details: { status: 'restored' } })
          } catch (e) {
            recordTestLog({ category: 'app', action: 'lab_admin_auto_restore', details: { status: 'denied_or_failed' } })
            Sentry.captureException(e, { tags: { op: 'AuthProvider', stage: 'lab_admin_auto_restore' } })
          }
        }
        if (cancelled) return
        recordTestLog({ category: 'app', action: 'auth_state', details: { status: 'authenticated' } })
        setState({ status: 'authenticated', user })
      }
      else auth.signInAnonymous().then((u) => { if (!cancelled) setState({ status: 'authenticated', user: u }) })
        .catch((e) => {
          if (!cancelled) setState({ status: 'unauthenticated' })
          Sentry.captureException(e, { tags: { op: 'AuthProvider', stage: 'anonymous_sign_in' } })
        })
    }).catch((e) => {
      if (!cancelled) setState({ status: 'unauthenticated' })
      Sentry.captureException(e, { tags: { op: 'AuthProvider', stage: 'get_current_user' } })
    })
    return () => { cancelled = true }
  }, [auth])

  const signIn = async () => {
    if (SUPABASE_STRICT) throw new Error('Вход только через Telegram')
    try {
      const user = await auth.signInAnonymous()
      setState({ status: 'authenticated', user })
    } catch (e) {
      Sentry.captureException(e, { tags: { op: 'AuthProvider.signIn', stage: 'anonymous_sign_in' } })
      throw e
    }
  }
  const updateProfile = async (data: Partial<Pick<UserProfile, 'displayName' | 'phone'>>) => {
    try {
      const updated = await auth.updateProfile(data)
      setState({ status: 'authenticated', user: updated })
    } catch (e) {
      Sentry.captureException(e, { tags: { op: 'AuthProvider.updateProfile' } })
      throw e
    }
  }
  const becomeAdmin = async (password: string) => {
    try {
      await auth.becomeAdmin(password)
    } catch (e) {
      // Намеренно не логируем сам пароль — только факт ошибки.
      Sentry.captureException(e, { tags: { op: 'AuthProvider.becomeAdmin' } })
      throw e
    }
  }

  return (
    <AuthContext.Provider value={{ ...state, signIn, updateProfile, becomeAdmin, isAdmin: () => auth.isAdmin(), leaveAdmin: () => auth.leaveAdmin() }}>
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used within AuthProvider')
  return ctx
}
