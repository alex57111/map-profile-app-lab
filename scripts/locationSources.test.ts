import assert from 'node:assert/strict'
import { BrowserLocationSource, TelegramLocationSource } from '../src/engines/locationSources.ts'

async function testBrowserWatchersStartBeforePermissionsResolve(): Promise<void> {
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  const watchers: Array<{ success: (position: unknown) => void; error: (error: unknown) => void; options: unknown }> = []
  const permissionStatus = {
    state: 'granted',
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }
  let resolvePermission!: (status: typeof permissionStatus) => void
  const pendingPermission = new Promise<typeof permissionStatus>((resolve) => { resolvePermission = resolve })
  let permissionQueries = 0

  const fakeNavigator = {
    permissions: {
      query: () => {
        permissionQueries += 1
        return pendingPermission
      },
    },
    geolocation: {
      watchPosition: (success: (position: unknown) => void, error: (value: unknown) => void, options: unknown) => {
        watchers.push({ success, error, options })
        return watchers.length
      },
      clearWatch: () => undefined,
      getCurrentPosition: () => undefined,
    },
  }

  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: fakeNavigator })
  const source = new BrowserLocationSource()
  const fixes: Array<{ timestamp: number; timestampOrigin: string; source: string }> = []

  try {
    // A deliberately unresolved Permissions API call must not delay watchPosition.
    await source.start((fix) => fixes.push(fix), () => undefined)
    assert.equal(watchers.length, 2, 'coarse and high-accuracy watchers start immediately')
    assert.equal(permissionQueries, 1, 'permission observation still runs in parallel')

    const staleCallback = watchers[0].success
    source.stop()

    fakeNavigator.permissions.query = async () => permissionStatus
    await source.start((fix) => fixes.push(fix), () => undefined)
    assert.equal(watchers.length, 4, 'restart creates exactly two new watchers')

    const rawFix = {
      coords: { latitude: 51.5, longitude: -0.12, accuracy: 8, heading: 90, speed: 5 },
      timestamp: Date.now(),
    }
    staleCallback(rawFix)
    assert.equal(fixes.length, 0, 'callbacks from a stopped generation are ignored')

    watchers[2].success(rawFix)
    assert.equal(fixes.length, 1)
    assert.equal(fixes[0].timestampOrigin, 'provider')

    watchers[3].success({ ...rawFix, timestamp: 0 })
    assert.equal(fixes.length, 2)
    assert.equal(fixes[1].timestampOrigin, 'received', 'missing provider time is explicitly labelled receipt time')

    source.stop()
    resolvePermission(permissionStatus)
    await Promise.resolve()
  } finally {
    source.stop()
    if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator)
    else Reflect.deleteProperty(globalThis, 'navigator')
  }
}

async function testTelegramTimestampIsReceiptTime(): Promise<void> {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  let data = {
    latitude: 51.501,
    longitude: -0.141,
    altitude: null,
    course: 180,
    speed: 4,
    horizontal_accuracy: 9 as number | null,
    vertical_accuracy: null,
    course_accuracy: null,
    speed_accuracy: null,
  }
  const locationManager = {
    isInited: true,
    isLocationAvailable: true,
    isAccessRequested: true,
    isAccessGranted: true,
    init: () => undefined,
    getLocation: (callback: (value: typeof data) => void) => callback(data),
    openSettings: () => undefined,
  }
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { Telegram: { WebApp: { LocationManager: locationManager } } },
  })

  const source = new TelegramLocationSource()
  const before = Date.now()
  try {
    const fix = await new Promise<{ timestamp: number; timestampOrigin: string; source: string }>((resolve, reject) => {
      void source.start(resolve, (error) => reject(new Error(error.message)))
    })
    assert.equal(fix.timestampOrigin, 'received', 'Telegram LocationData does not expose measurement time')
    assert.equal(fix.source, 'telegram')
    assert.ok(fix.timestamp >= before && fix.timestamp <= Date.now())

    data = { ...data, horizontal_accuracy: null }
    const unknownAccuracySource = new TelegramLocationSource()
    const unknownAccuracyFix = await new Promise<{ accuracy: number }>((resolve, reject) => {
      void unknownAccuracySource.start(resolve, (error) => reject(new Error(error.message)))
    })
    assert.equal(unknownAccuracyFix.accuracy, Number.POSITIVE_INFINITY,
      'missing Telegram horizontal_accuracy must not be replaced with an invented 30m fix')
    unknownAccuracySource.stop()
  } finally {
    source.stop()
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow)
    else Reflect.deleteProperty(globalThis, 'window')
  }
}

await testBrowserWatchersStartBeforePermissionsResolve()
await testTelegramTimestampIsReceiptTime()
console.log('locationSources: 2 integration checks passed')
