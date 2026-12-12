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
export const TEST_LOG_LIMIT = 100
let memoryEntries: TestLogEntry[] = []
let nextId = 1

const SAFE_DETAIL_KEYS = new Set([
  'tab', 'zoom', 'gpsQuality', 'gpsStatus', 'eventType', 'result',
  'durationMs', 'distanceBand', 'target', 'count', 'status', 'source',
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

export function getTestLog(): TestLogEntry[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as TestLogEntry[]
      if (Array.isArray(parsed)) {
        memoryEntries = parsed.slice(-TEST_LOG_LIMIT)
        return [...memoryEntries]
      }
    }
  } catch {
    // Private mode / storage quota: keep the current session in memory.
  }
  return [...memoryEntries]
}

export function recordTestLog(input: TestLogInput): void {
  if (typeof window === 'undefined') return
  const entry: TestLogEntry = {
    id: nextId++,
    timestamp: new Date().toISOString(),
    category: input.category,
    action: input.action.slice(0, 100),
    ...(input.screen ? { screen: input.screen.slice(0, 40) } : {}),
    ...(safeDetails(input.details) ? { details: safeDetails(input.details) } : {}),
  }
  memoryEntries = [...getTestLog(), entry].slice(-TEST_LOG_LIMIT)
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(memoryEntries))
  } catch {
    // Logging must never interfere with app functionality.
  }
  window.dispatchEvent(new CustomEvent('map-profile-test-log-updated'))
}

export function clearTestLog(): void {
  memoryEntries = []
  try { localStorage.removeItem(STORAGE_KEY) } catch { /* no-op */ }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('map-profile-test-log-updated'))
  }
}

export function initTestLogCapture(): () => void {
  if (typeof document === 'undefined') return () => undefined

  const onClick = (event: MouseEvent) => {
    const target = event.target
    if (!(target instanceof Element)) return
    const control = target.closest('button, a, [role="button"], input[type="button"], input[type="submit"], input[type="checkbox"], input[type="radio"], select')
    if (!control || control.closest('[data-test-log-ignore]')) return

    const explicit = control.getAttribute('data-log-action') ||
      control.getAttribute('aria-label') || control.getAttribute('title')
    const text = (control.textContent || '').replace(/\s+/g, ' ').trim()
    const safeText = text.length <= 48 && !/[\w.+-]+@[\w.-]+\.[a-z]{2,}|\+?\d[\d ()-]{7,}/i.test(text)
      ? text : ''
    recordTestLog({
      category: 'ui',
      action: 'control_click',
      screen: location.pathname,
      details: { target: explicit || safeText || control.tagName.toLowerCase() },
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

  document.addEventListener('click', onClick, true)
  document.addEventListener('pointerdown', onPointerDown, true)
  document.addEventListener('pointerup', onPointerUp, true)
  return () => {
    document.removeEventListener('click', onClick, true)
    document.removeEventListener('pointerdown', onPointerDown, true)
    document.removeEventListener('pointerup', onPointerUp, true)
  }
}

export function downloadTestLog(format: 'json' | 'md'): void {
  const entries = getTestLog()
  const content = format === 'json'
    ? JSON.stringify({ exportedAt: new Date().toISOString(), count: entries.length, entries }, null, 2)
    : [
        '# Журнал тестирования',
        '',
        `Экспорт: ${new Date().toISOString()}`,
        `Записей: ${entries.length}/${TEST_LOG_LIMIT}`,
        '',
        ...entries.map((entry) => {
          const details = entry.details ? ` — ${Object.entries(entry.details).map(([k, v]) => `${k}: ${v}`).join(', ')}` : ''
          return `- ${entry.timestamp} [${entry.category}] ${entry.screen ?? ''} ${entry.action}${details}`
        }),
        '',
      ].join('\n')
  const blob = new Blob([content], { type: format === 'json' ? 'application/json' : 'text/markdown' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `test-log-${new Date().toISOString().replace(/[:.]/g, '-')}.${format}`
  anchor.click()
  URL.revokeObjectURL(url)
  recordTestLog({ category: 'app', action: 'log_export', details: { target: format } })
}
