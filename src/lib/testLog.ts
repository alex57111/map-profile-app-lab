import * as Sentry from '@sentry/react'

export type TestLogCategory = 'ui' | 'map' | 'gps' | 'app' | 'business' | 'error'

export interface TestLogInput {
  category: TestLogCategory
  action: string
  screen?: string
  details?: Record<string, string | number | boolean | null>
}

export interface TestLogEntry extends TestLogInput {
  id: number
  timestamp: string
}

const STORAGE_KEY = 'map-profile-test-log-v1'
const PENDING_KEY = 'map-profile-test-log-pending-v1'
export const TEST_LOG_LIMIT = 100
const BATCH_SIZE = 10
const FLUSH_INTERVAL_MS = 15_000
let memoryEntries: TestLogEntry[] = []
let pendingEntries: TestLogEntry[] = []
let nextId = 1
let flushInProgress = false
let flushTimer: number | undefined

const SAFE_DETAIL_KEYS = new Set([
  'tab', 'zoom', 'gpsQuality', 'gpsStatus', 'eventType', 'result',
  'durationMs', 'distanceBand', 'target', 'count', 'status', 'source',
  'errorType',
])

function safeDetails(details?: TestLogInput['details']): TestLogInput['details'] {
  if (!details) return undefined
  const safe: NonNullable<TestLogInput['details']> = {}
  for (const [key, value] of Object.entries(details)) {
    if (!SAFE_DETAIL_KEYS.has(key)) continue
    if (typeof value === 'string') safe[key] = value.slice(0, 80)
    else if (typeof value === 'number' && Number.isFinite(value)) safe[key] = value
    else if (typeof value === 'boolean' || value === null) safe[key] = value
  }
  return Object.keys(safe).length ? safe : undefined
}

function readEntries(key: string): TestLogEntry[] {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.slice(-TEST_LOG_LIMIT) as TestLogEntry[]
  } catch {
    return []
  }
}

function persistEntries(key: string, entries: TestLogEntry[]): void {
  try { localStorage.setItem(key, JSON.stringify(entries.slice(-TEST_LOG_LIMIT))) } catch {
    // Logging must never interfere with app functionality.
  }
}

export function getTestLog(): TestLogEntry[] {
  try {
    const stored = readEntries(STORAGE_KEY)
    if (stored.length) memoryEntries = stored
  } catch { /* use in-memory entries */ }
  return [...memoryEntries]
}

export function getPendingTestLogCount(): number {
  return pendingEntries.length
}

export function isTestLogTransportConfigured(): boolean {
  return Boolean(import.meta.env.VITE_SENTRY_DSN)
}

export function recordTestLog(input: TestLogInput): void {
  if (typeof window === 'undefined') return
  const safe = safeDetails(input.details)
  const entry: TestLogEntry = {
    id: nextId++,
    timestamp: new Date().toISOString(),
    category: input.category,
    action: input.action.slice(0, 100),
    ...(input.screen ? { screen: input.screen.slice(0, 40) } : {}),
    ...(safe ? { details: safe } : {}),
  }
  memoryEntries = [...getTestLog(), entry].slice(-TEST_LOG_LIMIT)
  pendingEntries = [...pendingEntries, entry].slice(-TEST_LOG_LIMIT)
  persistEntries(STORAGE_KEY, memoryEntries)
  persistEntries(PENDING_KEY, pendingEntries)
  window.dispatchEvent(new CustomEvent('map-profile-test-log-updated'))
  if (pendingEntries.length >= BATCH_SIZE) void flushTestLog()
}

export async function flushTestLog(): Promise<void> {
  if (flushInProgress || pendingEntries.length === 0 || !isTestLogTransportConfigured()) return
  flushInProgress = true
  const batch = [...pendingEntries]
  try {
    Sentry.withScope((scope) => {
      scope.setTag('test_log_batch', 'true')
      scope.setTag('test_log_count', String(batch.length))
      scope.setContext('test_log_batch', {
        schemaVersion: 1,
        capturedAt: new Date().toISOString(),
        entries: batch,
      })
      Sentry.captureMessage('MAP_PROFILE_TEST_LOG_BATCH', 'info')
    })
    const sent = await Sentry.flush(5_000)
    if (!sent) throw new Error('Sentry transport flush timed out')
    const sentIds = new Set(batch.map((entry) => entry.id))
    pendingEntries = pendingEntries.filter((entry) => !sentIds.has(entry.id))
    persistEntries(PENDING_KEY, pendingEntries)
    window.dispatchEvent(new CustomEvent('map-profile-test-log-updated'))
  } catch {
    // Keep the queue for the next retry. A failed upload must not affect the app.
  } finally {
    flushInProgress = false
  }
}

export function clearTestLog(): void {
  memoryEntries = []
  pendingEntries = []
  try {
    localStorage.removeItem(STORAGE_KEY)
    localStorage.removeItem(PENDING_KEY)
  } catch { /* no-op */ }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('map-profile-test-log-updated'))
  }
}

export function initTestLogCapture(): () => void {
  if (typeof document === 'undefined') return () => undefined

  memoryEntries = readEntries(STORAGE_KEY)
  pendingEntries = readEntries(PENDING_KEY)
  nextId = Math.max(0, ...memoryEntries.map((entry) => entry.id || 0)) + 1

  const onClick = (event: MouseEvent) => {
    const target = event.target
    if (!(target instanceof Element)) return
    const control = target.closest('button, a, [role="button"], input[type="button"], input[type="submit"], input[type="checkbox"], input[type="radio"], select')
    if (!control || control.closest('[data-test-log-ignore]')) return

    // Не записываем текст кнопок и содержимое полей: там могут быть личные данные.
    const action = control.getAttribute('data-log-action')
    recordTestLog({
      category: 'ui',
      action: 'control_click',
      screen: location.pathname,
      details: { target: action || control.tagName.toLowerCase() },
    })
  }

  let pointerStart: { x: number; y: number; at: number } | null = null
  const onPointerDown = (event: PointerEvent) => {
    const target = event.target
    if (!(target instanceof Element) || !target.closest('.leaflet-container')) return
    pointerStart = { x: event.clientX, y: event.clientY, at: Date.now() }
  }
  const onPointerUp = (event: PointerEvent) => {
    if (!pointerStart) return
    const distance = Math.hypot(event.clientX - pointerStart.x, event.clientY - pointerStart.y)
    const durationMs = Date.now() - pointerStart.at
    if (distance > 8) {
      recordTestLog({
        category: 'map',
        action: 'map_pointer_gesture',
        screen: location.pathname,
        details: {
          distanceBand: distance < 40 ? 'small' : distance < 160 ? 'medium' : 'large',
          durationMs: Math.min(durationMs, 120_000),
        },
      })
    }
    pointerStart = null
  }

  const onWindowError = () => {
    recordTestLog({ category: 'error', action: 'window_error', screen: location.pathname, details: { errorType: 'javascript' } })
  }
  const onUnhandledRejection = () => {
    recordTestLog({ category: 'error', action: 'unhandled_rejection', screen: location.pathname, details: { errorType: 'promise' } })
  }
  const onPageHide = () => { void flushTestLog() }

  document.addEventListener('click', onClick, true)
  document.addEventListener('pointerdown', onPointerDown, true)
  document.addEventListener('pointerup', onPointerUp, true)
  window.addEventListener('error', onWindowError)
  window.addEventListener('unhandledrejection', onUnhandledRejection)
  window.addEventListener('pagehide', onPageHide)
  flushTimer = window.setInterval(() => { void flushTestLog() }, FLUSH_INTERVAL_MS)
  void flushTestLog()

  return () => {
    document.removeEventListener('click', onClick, true)
    document.removeEventListener('pointerdown', onPointerDown, true)
    document.removeEventListener('pointerup', onPointerUp, true)
    window.removeEventListener('error', onWindowError)
    window.removeEventListener('unhandledrejection', onUnhandledRejection)
    window.removeEventListener('pagehide', onPageHide)
    if (flushTimer !== undefined) window.clearInterval(flushTimer)
  }
}
