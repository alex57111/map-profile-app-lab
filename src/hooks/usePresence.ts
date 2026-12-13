import { useEffect, useRef, useState } from 'react'
import type { OnlineUser } from '../types/user'
import type { GPSPosition } from '../types/geo'
import type { GpsQuality } from '../engines/gpsQuality'
import { useAuth } from './useAuth'
import { Sentry } from '../lib/sentry'
import { PRESENCE_ENABLED, reportPresence, removePresenceRemote, fetchOnlineUsers, reportTestPresence, removeTestPresenceRemote, fetchTestOnlineUsers } from '../lib/presenceApi'

// Presence is visible to authenticated app users.
// - A device reports only while the map is open, visible and GPS quality is good.
// - Real and simulated coordinates use separate tables; stale sessions expire.
// - onlineUsers excludes this session; onlineCount includes all active sessions.
const REPORT_MS = 5_000
const POLL_MS = 5_000
const MAX_FIX_AGE_MS = 20_000 // позицию старше — не отправляем

const NO_USERS: OnlineUser[] = []

export function usePresence(position: GPSPosition | null, suspended = false, quality: GpsQuality = 'good') {
  const auth = useAuth()
  const authenticated = auth.status === 'authenticated'
  const [onlineUsers, setOnlineUsers] = useState<OnlineUser[]>(NO_USERS)
  const [onlineCount, setOnlineCount] = useState<number | null>(null)

  const posRef = useRef<GPSPosition | null>(position)
  const qualityRef = useRef<GpsQuality>(quality)
  posRef.current = position
  qualityRef.current = quality
  const errorReported = useRef(false)
  const reportError = (e: unknown, op: string) => {
    if (errorReported.current) return // не засоряем Sentry повторами
    errorReported.current = true
    Sentry.captureException(e, { tags: { op } })
  }

  // Отправка своей позиции.
  useEffect(() => {
    if (!PRESENCE_ENABLED || !authenticated) return
    // Real GPS writes only to user_presence. Simulator writes only to the
    // isolated test_user_presence table; switching modes clears the previous one.
    let stopped = false
    let hasReported = false
    let reporting = false
    const report = suspended ? reportTestPresence : reportPresence
    const removeRemote = suspended ? removeTestPresenceRemote : removePresenceRemote
    const remove = () => {
      if (!hasReported) return
      hasReported = false
      removeRemote().catch(() => { /* server TTL remains a safety net */ })
    }
    const tick = () => {
      const p = posRef.current
      if (stopped || document.visibilityState !== 'visible') return
      if (!p || qualityRef.current !== 'good' || Date.now() - p.timestamp > MAX_FIX_AGE_MS) { remove(); return }
      if (reporting) return
      reporting = true
      report(p.lat, p.lng, p.heading, p.speed)
        .then(() => {
          const latestPosition = posRef.current
          const stillEligible = qualityRef.current === 'good'
            && latestPosition !== null
            && Date.now() - latestPosition.timestamp <= MAX_FIX_AGE_MS
          if (stopped || document.visibilityState !== 'visible' || !stillEligible) {
            removeRemote().catch(() => { /* TTL remains the fallback */ })
          } else {
            hasReported = true
          }
        })
        .catch((e) => reportError(e, suspended ? 'usePresence.reportTest' : 'usePresence.report'))
        .finally(() => { reporting = false })
    }
    const onVisibility = () => { if (document.visibilityState === 'hidden') remove(); else tick() }
    tick()
    const id = setInterval(tick, REPORT_MS)
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', remove)
    return () => {
      stopped = true
      clearInterval(id)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', remove)
      remove()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authenticated, suspended])

  // Poll the opt-in online list for every authenticated app user.
  useEffect(() => {
    if (!PRESENCE_ENABLED || !authenticated) { setOnlineUsers(NO_USERS); setOnlineCount(null); return }
    let stopped = false
    const poll = () => {
      if (stopped || document.visibilityState !== 'visible') return
      const fetchUsers = suspended ? fetchTestOnlineUsers : fetchOnlineUsers
      fetchUsers().then((rows) => {
        if (stopped) return
        setOnlineUsers(rows.filter((r) => !r.isSelf).map((r) => r.user))
        setOnlineCount(rows.length)
      }).catch((e) => reportError(e, 'usePresence.poll'))
    }
    poll()
    const id = setInterval(poll, POLL_MS)
    return () => { stopped = true; clearInterval(id); setOnlineUsers(NO_USERS); setOnlineCount(null) }
  }, [authenticated, suspended])

  const removePresence = async () => { try { await removePresenceRemote() } catch { /* ignore */ } }
  return { onlineUsers, onlineCount, removePresence }
}
