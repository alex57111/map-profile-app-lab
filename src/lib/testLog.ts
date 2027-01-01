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

export interface TestLogTransportStatus {
  state: 'idle' | 'sending' | 'retrying' | 'ok' | 'unconfigured'
  pendingCount: number
  lastAttemptAt?: string
  lastSuccessAt?: string
  lastError?: string
}

const STORAGE_KEY = 'map-profile-test-log-v1'
const PENDING_KEY = 'map-profile-test-log-pending-v1'
const TRANSPORT_STATUS_KEY = 'map-profile-test-log-transport-v1'
export const TEST_LOG_LIMIT = 100
const BATCH_SIZE = 10
let memoryEntries: TestLogEntry[] = []
let pendingEntries: TestLogEntry[] = []
let nextId = 1
let flushInProgress = false
let retryTimer: ReturnType<typeof setTimeout> | undefined
let flushTimer: ReturnType<typeof setTimeout> | undefined
let retryAttempt = 0
let transportStatus: TestLogTransportStatus = { state: 'idle', pendingCount: 0 }

function updateTransportStatus(patch: Partial<TestLogTransportStatus>): void {
  transportStatus = { ...transportStatus, ...patch, pendingCount: pendingEntries.length }
  try { localStorage.setItem(TRANSPORT_STATUS_KEY, JSON.stringify(transportStatus)) } catch {
    // Transport diagnostics must never interfere with app functionality.
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('map-profile-test-log-transport-updated'))
  }
}

export function getTestLogTransportStatus(): TestLogTransportStatus {
  return { ...transportStatus, pendingCount: pendingEntries.length }
}

const SAFE_DETAIL_KEYS = new Set([
  'accuracyM', 'fixAgeMs', 'timestampOrigin', 'eventCount', 'candidateCount', 'queueCount', 'alertRadiusM', 'nearest1Id', 'nearest1Type', 'nearest1DistanceM', 'nearest1NorthM', 'nearest1EastM', 'nearest2Id', 'nearest2Type', 'nearest2DistanceM', 'nearest2NorthM', 'nearest2EastM', 'nearest3Id', 'nearest3Type', 'nearest3DistanceM', 'nearest3NorthM', 'nearest3EastM', 'decision', 'reason', 'simulated', 'displayedEventId',
  'tab', 'zoom', 'gpsQuality', 'gpsStatus', 'eventType', 'result',
  'durationMs', 'distanceBand', 'target', 'count', 'status', 'source', 'eventId', 'vote', 'backendMode',
  'errorType', 'errorCode', 'recoverable', 'reason', 'initDataLength', 'telegramPresent',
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
  const stored = readEntries(STORAGE_KEY)
  if (stored.length) memoryEntries = stored
  return [...memoryEntries]
}

export function getPendingTestLogCount(): number {
  return pendingEntries.length
}

function getTransportEndpoint(): string {
  // Prefer the existing KV-backed Worker: its awaited KV.put() is the durable
  // acknowledgement path for test logs. Pages Function is only a same-origin
  // fallback when a Preview has no configured Worker endpoint.
  const configured = import.meta.env.VITE_TEST_LOG_ENDPOINT?.trim()
  if (configured) return configured
  if (typeof window !== 'undefined' && window.location.hostname.endsWith('.map-profile-app-lab-preview.pages.dev')) {
    return `${window.location.origin}/api/test-logs`
  }
  return ''
}

export function isTestLogTransportConfigured(): boolean {
  return Boolean(getTransportEndpoint())
}

function scheduleRetry(): void {
  if (retryTimer || pendingEntries.length === 0) return
  const delay = Math.min(30_000, 1_000 * (2 ** Math.min(retryAttempt, 5)))
  retryAttempt += 1
  retryTimer = setTimeout(() => {
    retryTimer = undefined
    void flushTestLog()
  }, delay)
}

function scheduleFlush(): void {
  // Coalesce nearby diagnostics into one request instead of uploading every
  // UI/GPS event separately. Full batches are sent immediately.
  if (pendingEntries.length >= BATCH_SIZE) {
    if (flushTimer) clearTimeout(flushTimer)
    flushTimer = undefined
    void flushTestLog()
    return
  }
  if (flushTimer) return
  flushTimer = setTimeout(() => {
    flushTimer = undefined
    void flushTestLog()
  }, 350)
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
  scheduleFlush()
}

export async function flushTestLog(): Promise<void> {
  const endpoint = getTransportEndpoint()
  if (flushInProgress || pendingEntries.length === 0) return
  if (!endpoint) {
    updateTransportStatus({ state: 'unconfigured', lastError: 'transport_not_configured' })
    return
  }
  if (flushTimer) clearTimeout(flushTimer)
  flushTimer = undefined
  flushInProgress = true
  const batch = [...pendingEntries].slice(0, BATCH_SIZE)
  let uploaded = false
  updateTransportStatus({ state: 'sending', lastAttemptAt: new Date().toISOString(), lastError: undefined })
  try {
    const response = await fetch(`${endpoint.replace(/\/$/, '')}/ingest`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain;charset=UTF-8' },
      body: JSON.stringify({ schemaVersion: 1, entries: batch }),
      mode: 'cors',
      credentials: 'omit',
      keepalive: true,
    })
    if (!response.ok) throw new Error(`Test log upload failed: ${response.status}`)
    const acknowledgement = await response.json() as { accepted?: number }
    if (acknowledgement.accepted !== batch.length) throw new Error('Test log batch was not fully acknowledged')
    const sentIds = new Set(batch.map((entry) => entry.id))
    pendingEntries = pendingEntries.filter((entry) => !sentIds.has(entry.id))
    persistEntries(PENDING_KEY, pendingEntries)
    window.dispatchEvent(new CustomEvent('map-profile-test-log-updated'))
    uploaded = true
    retryAttempt = 0
    updateTransportStatus({ state: 'ok', lastSuccessAt: new Date().toISOString(), lastError: undefined })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'unknown_transport_error'
    const safeMessage = message.startsWith('Test log upload failed: ')
      ? message
      : message.includes('acknowledged') ? 'invalid_server_acknowledgement' : 'network_or_response_error'
    updateTransportStatus({ state: 'retrying', lastError: safeMessage })
    console.warn('[test-log] batch delivery failed; queued events retained', {
      pendingCount: pendingEntries.length,
      error: safeMessage,
    })
    // Keep the durable local queue and retry automatically with bounded backoff.
  } finally {
    flushInProgress = false
    if (pendingEntries.length > 0) {
      if (uploaded) scheduleFlush()
      else scheduleRetry()
    }
  }
}

export function clearTestLog(): void {
  memoryEntries = []
  pendingEntries = []
  if (retryTimer) clearTimeout(retryTimer)
  if (flushTimer) clearTimeout(flushTimer)
  retryTimer = undefined
  flushTimer = undefined
  retryAttempt = 0
  transportStatus = { state: 'idle', pendingCount: 0 }
  try {
    localStorage.removeItem(STORAGE_KEY)
    localStorage.removeItem(PENDING_KEY)
    localStorage.removeItem(TRANSPORT_STATUS_KEY)
  } catch { /* no-op */ }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('map-profile-test-log-updated'))
    window.dispatchEvent(new CustomEvent('map-profile-test-log-transport-updated'))
  }
}

export function initTestLogCapture(): () => void {
  if (typeof document === 'undefined') return () => undefined

  memoryEntries = readEntries(STORAGE_KEY)
  pendingEntries = readEntries(PENDING_KEY)
  try {
    const savedStatus = localStorage.getItem(TRANSPORT_STATUS_KEY)
    if (savedStatus) {
      const parsed = JSON.parse(savedStatus) as Partial<TestLogTransportStatus>
      if (parsed && typeof parsed.state === 'string') transportStatus = {
        state: parsed.state === 'sending' ? 'retrying' : ['idle', 'retrying', 'ok', 'unconfigured'].includes(parsed.state)
          ? parsed.state as TestLogTransportStatus['state'] : 'idle',
        pendingCount: pendingEntries.length,
        ...(typeof parsed.lastAttemptAt === 'string' ? { lastAttemptAt: parsed.lastAttemptAt } : {}),
        ...(typeof parsed.lastSuccessAt === 'string' ? { lastSuccessAt: parsed.lastSuccessAt } : {}),
        ...(typeof parsed.lastError === 'string' ? { lastError: parsed.lastError } : {}),
      }
    }
  } catch {
    transportStatus = { state: 'idle', pendingCount: pendingEntries.length }
  }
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
  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden') void flushTestLog()
    else if (document.visibilityState === 'visible') void flushTestLog()
  }
  const onOnline = () => { void flushTestLog() }
  const onPageHide = () => { void flushTestLog() }

  document.addEventListener('click', onClick, true)
  document.addEventListener('pointerdown', onPointerDown, true)
  document.addEventListener('pointerup', onPointerUp, true)
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('online', onOnline)
  window.addEventListener('error', onWindowError)
  window.addEventListener('unhandledrejection', onUnhandledRejection)
  window.addEventListener('pagehide', onPageHide)
  // Confirms browser → Pages Function → Analytics Engine delivery even before the first user action.
  recordTestLog({ category: 'app', action: 'session_start', screen: location.pathname })
  void flushTestLog()

  return () => {
    document.removeEventListener('click', onClick, true)
    document.removeEventListener('pointerdown', onPointerDown, true)
    document.removeEventListener('pointerup', onPointerUp, true)
    document.removeEventListener('visibilitychange', onVisibilityChange)
    window.removeEventListener('online', onOnline)
    window.removeEventListener('error', onWindowError)
    window.removeEventListener('unhandledrejection', onUnhandledRejection)
    window.removeEventListener('pagehide', onPageHide)
  }
}
