import assert from 'node:assert/strict'
import { GPSEngine } from '../src/engines/gps.ts'
import { clearTestLog, getTestLog } from '../src/lib/testLog.ts'

const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
const watchers: Array<{ success: (position: unknown) => void; error: (error: unknown) => void; options: PositionOptions }> = []

const fakeNavigator = {
  geolocation: {
    watchPosition: (
      success: (position: unknown) => void,
      error: (error: unknown) => void,
      options: PositionOptions,
    ) => {
      watchers.push({ success, error, options })
      return watchers.length
    },
    clearWatch: () => undefined,
    getCurrentPosition: () => undefined,
  },
}

Object.defineProperty(globalThis, 'navigator', { configurable: true, value: fakeNavigator })
Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: {
    Telegram: undefined,
    location: { hostname: 'localhost', origin: 'http://localhost' },
    dispatchEvent: () => true,
  },
})

const engine = new GPSEngine({ onPosition: () => undefined, onError: () => undefined })

try {
  clearTestLog()
  engine.start()
  assert.equal(watchers.length, 2, 'both browser location watchers start')

  const now = Date.now()
  watchers[1].success({
    coords: {
      latitude: 51.5,
      longitude: -0.12,
      accuracy: 230,
      heading: null,
      speed: null,
    },
    timestamp: now,
  })

  const fixLog = getTestLog().find((entry) => entry.action === 'gps_source_fix')
  assert.ok(fixLog, 'a successful source fix is recorded')
  assert.equal(fixLog?.details?.source, 'browser-high')
  assert.equal(fixLog?.details?.accuracyM, 230)
  assert.equal(fixLog?.details?.gpsQuality, 'none')
  assert.equal(fixLog?.details?.timestampOrigin, 'provider')
  assert.equal(fixLog?.details?.fixAgeMs, 0)
  assert.equal(fixLog?.details?.latitude, undefined, 'coordinates are never written to diagnostics')
  console.log('gpsEngineDiagnostics: 8 checks passed')
} finally {
  engine.stop()
  clearTestLog()
  if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator)
  else Reflect.deleteProperty(globalThis, 'navigator')
  if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow)
  else Reflect.deleteProperty(globalThis, 'window')
}
