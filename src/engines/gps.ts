import type { GPSPosition, GPSStatus } from '../types/geo'
import { isInsideTelegram, getTelegramWebApp } from '../lib/telegram'
import { BrowserLocationSource, LocationSourceManager, TelegramLocationSource, type LocationSourceError } from './locationSources'
import { CapacitorLocationSource, isNativeLocationRuntime } from './nativeLocationSource'
import { hasFreshGpsFix, selectGpsSource, type GpsSourceCandidate } from './gpsSourceArbitration'
import { deriveGpsMotion } from './gpsMotion'
import { GPS_ACCURACY_GOOD_M, isValidGpsAccuracy } from './gpsQuality'
import { recordTestLog } from '../lib/testLog'

export type GPSCallback = (pos: GPSPosition) => void
export type GPSErrorCallback = (status: GPSStatus, msg: string, code?: number) => void

interface GPSEngineOptions {
  onPosition: GPSCallback
  onError: GPSErrorCallback
  maxAge?: number
  timeout?: number
  minDistanceM?: number
  minIntervalMs?: number
  // Заход 46: «пульс» — вызывается на КАЖДЫЙ валидный сырой фикс (даже если
  // позиция отфильтрована как неподвижная/неточная). Нужен для индикатора
  // качества связи: по нему видно, что GPS жив, хотя position не менялась.
  onHeartbeat?: (hb: { at: number; accuracy: number }) => void
  onSourceError?: (error: LocationSourceError) => void
}

interface KalmanState { lat: number; lng: number; variance: number }

const EARTH_R = 6_371_000

function haversineMetres(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const dLat = ((lat2 - lat1) * Math.PI) / 180
  const dLng = ((lng2 - lng1) * Math.PI) / 180
  const a = Math.sin(dLat / 2) ** 2 + Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLng / 2) ** 2
  return EARTH_R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

function kalmanUpdate(state: KalmanState, measLat: number, measLng: number, accuracy: number, q = 3): KalmanState {
  const r = accuracy * accuracy
  const newVariance = state.variance + q
  const k = newVariance / (newVariance + r)
  return {
    lat: state.lat + k * (measLat - state.lat),
    lng: state.lng + k * (measLng - state.lng),
    variance: (1 - k) * newVariance,
  }
}

class HeadingSmootherImpl {
  private samples: number[] = []
  private readonly maxSamples: number
  constructor(maxSamples = 5) { this.maxSamples = maxSamples }
  push(heading: number): number {
    this.samples.push(heading)
    if (this.samples.length > this.maxSamples) this.samples.shift()
    let sinSum = 0, cosSum = 0
    for (const h of this.samples) {
      const r = (h * Math.PI) / 180
      sinSum += Math.sin(r)
      cosSum += Math.cos(r)
    }
    const mean = (Math.atan2(sinSum, cosSum) * 180) / Math.PI
    return (mean + 360) % 360
  }
  reset(): void { this.samples = [] }
}

// Заход 46: защиты от «GPS не работает».
const GOOD_ACC_M = GPS_ACCURACY_GOOD_M // единственный порог уверенной точности
const COARSE_ACC_M = 5_000         // ещё выше — вообще не показываем
const GOOD_WINDOW_MS = 15_000      // неточные фиксы режем, только если недавно был точный
const GAP_RESET_MS = 30_000        // после такой паузы фильтры и калман сбрасываются
const MAX_SPEED_MS = 70            // ~250 км/ч — быстрее не «едем», а «прыгаем»
const MAX_JUMP_REJECTS = 3         // столько подряд «прыжков» режем, потом принимаем
const WATCHDOG_MS = 3_000
const STALE_AFTER_MS = 15_000      // нет фиксов → статус 'lost'
const PROBE_AFTER_MS = 12_000      // периодический one-shot контроль при молчащем watcher
const SOURCE_RESTART_AFTER_MS = 24_000 // перезапуск только зависшего источника, не всего GPS

export class GPSEngine {
  private watchdogId: ReturnType<typeof setInterval> | null = null
  private sourceManager: LocationSourceManager | null = null
  private sourceLastFixAt = new Map<string, number>()
  private sourceErrors = new Map<string, LocationSourceError>()
  private sourceErrorLoggedAt = new Map<string, number>()
  private sourceRestartAt = new Map<string, number>()
  private lastBrowserProbeAt = 0
  private lastNativeProbeAt = 0
  private stopped = false
  private kalman: KalmanState | null = null
  private headingSmoother = new HeadingSmootherImpl(5)
  private lastEmitTime = 0
  private lastEmitLat = 0
  private lastEmitLng = 0
  private lastRawAt = 0        // последний валидный сырой фикс (любой источник)
  private lastGoodAt = 0       // последний фикс с нормальной точностью
  private lastMotionPosition: GPSPosition | null = null

  private jumpRejects = 0

  private staleReported = false
  private inTelegram = false
  private sourceCandidates = new Map<string, GpsSourceCandidate<{ latitude: number; longitude: number; accuracy: number; heading: number | null; speed: number | null; timestamp: number; timestampOrigin: 'provider' | 'received' }>>()
  private sourceTelemetryAt = new Map<string, number>()
  private selectedSource: string | null = null
  private readonly opts: Required<GPSEngineOptions>

  constructor(opts: GPSEngineOptions) {
    this.opts = { maxAge: 3_000, timeout: 10_000, minDistanceM: 2, minIntervalMs: 1_000, onHeartbeat: () => {}, onSourceError: () => {}, ...opts }
  }

  start(): void {
    if (!this.stopped && this.sourceManager) return
    this.stopped = false
    this.lastRawAt = Date.now()
    this.inTelegram = isInsideTelegram()
    this.sourceLastFixAt.clear()
    this.sourceErrors.clear()
    this.sourceTelemetryAt.clear()
    const sources = [
      ...(this.inTelegram ? [new TelegramLocationSource()] : []),
      ...(isNativeLocationRuntime() ? [new CapacitorLocationSource()] : []),
      new BrowserLocationSource(),
    ]
    this.sourceManager = new LocationSourceManager(sources)
    // Источники стартуют параллельно. Ни один Promise не блокирует остальные.
    void this.sourceManager.start(
      (fix) => {
        if (this.stopped) return
        this.emit({
          latitude: fix.latitude,
          longitude: fix.longitude,
          accuracy: fix.accuracy,
          heading: fix.heading,
          speed: fix.speed,
          timestamp: fix.timestamp,
          timestampOrigin: fix.timestampOrigin,
        }, fix.source)
      },
      (error) => this.handleSourceError(error),
    )
    this.watchdogId = setInterval(() => this.watchdog(), WATCHDOG_MS)
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.onResume)
      try { getTelegramWebApp()?.onEvent('activated', this.onResume) } catch { /* старый клиент */ }
    }
  }

  // Приложение вернулось на экран (сон, сворачивание, звонок): координаты за
  // время паузы «прыгнули» — сбрасываем фильтры, чтобы не застрять на старой
  // точке, и сразу перезапускаем источники.
  private onResume = (): void => {
    if (this.stopped || (typeof document !== 'undefined' && document.visibilityState === 'hidden')) return
    this.resetFilters()
    this.lastRawAt = Date.now()
    this.lastBrowserProbeAt = 0
    this.lastNativeProbeAt = 0
    // Restart every provider so Telegram's one-shot poll runs immediately too.
    void this.sourceManager?.restart('telegram')
    void this.sourceManager?.restart('browser')
    void this.sourceManager?.restart('capacitor-native')
  }

  private resetFilters(): void {
    this.sourceCandidates.clear()
    this.selectedSource = null
    this.kalman = null
    this.jumpRejects = 0
    this.lastEmitTime = 0
    this.lastGoodAt = 0
    this.headingSmoother.reset()
    this.lastMotionPosition = null
  }

  private watchdog(): void {
    if (this.stopped) return
    const now = Date.now()
    const idle = now - this.lastRawAt

    if (idle > STALE_AFTER_MS && !this.staleReported) {
      this.staleReported = true
      this.opts.onError('lost', 'Нет свежих координат от доступных источников')
      // Telegram polling continues independently every 2 s. Probe Browser and
      // Native immediately when the combined stream is stale instead of
      // waiting for the next periodic probe window.
      recordTestLog({ category: 'gps', action: 'gps_recovery_search_started', details: {
        reason: 'stale_fix', target: 'browser_native',
      } })
      void this.sourceManager?.probeBrowser()
      void this.sourceManager?.probeNative()
    }

    // Каждый источник проверяется независимо: активный Telegram не должен
    // скрывать отказ Browser/Native и блокировать их восстановление.
    const browserLastFix = Math.max(
      this.sourceLastFixAt.get('browser') ?? 0,
      this.sourceLastFixAt.get('browser-high') ?? 0,
      this.sourceLastFixAt.get('browser-coarse') ?? 0,
    )
    if (now - browserLastFix > PROBE_AFTER_MS &&
      now - this.lastBrowserProbeAt >= PROBE_AFTER_MS) {
      this.lastBrowserProbeAt = now
      void this.sourceManager?.probeBrowser()
    }

    const nativeLastFix = Math.max(
      this.sourceLastFixAt.get('capacitor-native') ?? 0,
      this.sourceLastFixAt.get('capacitor-native-coarse') ?? 0,
    )
    if (nativeLastFix === 0 || now - nativeLastFix > PROBE_AFTER_MS) {
      if (now - this.lastNativeProbeAt >= PROBE_AFTER_MS) {
        this.lastNativeProbeAt = now
        void this.sourceManager?.probeNative()
      }
    }

    // Watchdog runs every 3 s, but re-registers a provider no more often than
    // every 24 s. Permission state is rechecked by the adapter before restart.
    const lastBrowserRestart = this.sourceRestartAt.get('browser') ?? 0
    if (now - browserLastFix > SOURCE_RESTART_AFTER_MS &&
      now - lastBrowserRestart > SOURCE_RESTART_AFTER_MS) {
      this.sourceRestartAt.set('browser', now)
      void this.sourceManager?.restart('browser')
    }

    const nativeRestartAt = this.sourceRestartAt.get('capacitor-native') ?? 0
    if ((nativeLastFix === 0 || now - nativeLastFix > SOURCE_RESTART_AFTER_MS) &&
      now - nativeRestartAt > SOURCE_RESTART_AFTER_MS) {
      this.sourceRestartAt.set('capacitor-native', now)
      void this.sourceManager?.restart('capacitor-native')
    }
  }

  private handleSourceError(error: LocationSourceError): void {
    if (this.stopped) return
    const now = Date.now()
    const previous = this.sourceErrors.get(error.source)
    this.sourceErrors.set(error.source, error)
    const lastLoggedAt = this.sourceErrorLoggedAt.get(error.source) ?? 0
    if (!previous || previous.message !== error.message || now - lastLoggedAt >= 15_000) {
      this.sourceErrorLoggedAt.set(error.source, now)
      this.opts.onSourceError(error)
    }
    if (hasFreshGpsFix(this.lastRawAt, now, STALE_AFTER_MS)) return

    const sourceIds = this.sourceManager?.sourceIds ?? []
    const allUnavailable = sourceIds.length > 0 && sourceIds.every((id) => {
      const item = this.sourceErrors.get(id)
      return item !== undefined && !item.recoverable
    })
    if (allUnavailable) {
      this.opts.onError('denied', 'Нет разрешённого источника геолокации', error.code)
    }
  }

  stop(): void {
    this.stopped = true
    this.sourceManager?.stop()
    this.sourceManager = null
    if (this.watchdogId !== null) {
      clearInterval(this.watchdogId)
      this.watchdogId = null
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onResume)
      try { getTelegramWebApp()?.offEvent('activated', this.onResume) } catch { /* ignore */ }
    }
    this.sourceLastFixAt.clear()
    this.sourceErrors.clear()
    this.sourceErrorLoggedAt.clear()
    this.sourceTelemetryAt.clear()
    this.sourceRestartAt.clear()
    this.kalman = null
    this.headingSmoother.reset()
    this.lastMotionPosition = null
  }

  private emit(fix: {
    latitude: number; longitude: number; accuracy: number
    heading: number | null; speed: number | null; timestamp: number
    timestampOrigin: 'provider' | 'received'
  }, source: string): void {
    const { latitude, longitude, heading, speed } = fix
    // Мусорные координаты (NaN/вне диапазона) — отбрасываем до всего остального.
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return
    if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return
    const sourceId = source === 'browser-high' || source === 'browser-coarse'
      ? 'browser'
      : source === 'capacitor-native-coarse' ? 'capacitor-native' : source
    if (!isValidGpsAccuracy(fix.accuracy)) {
      this.handleSourceError({ source: sourceId, message: 'GPS accuracy unavailable', recoverable: true })
      return
    }
    const accuracy = fix.accuracy

    // Timestamp источника обязателен для отсечения устаревших cached fixes.
    const now = Date.now()
    const timestamp = Number.isFinite(fix.timestamp) && fix.timestamp > 0 ? fix.timestamp : now
    const fixAgeMs = now - timestamp
    const lastTelemetryAt = this.sourceTelemetryAt.get(source) ?? 0
    // Log one privacy-safe accuracy sample per provider every 15s. This makes
    // indoor/network-assisted fixes observable without storing coordinates or
    // uploading every high-frequency browser callback.
    if (now - lastTelemetryAt >= 15_000) {
      const reason = timestamp > now + 5_000
        ? 'future_timestamp'
        : fixAgeMs > 30_000
          ? 'stale_timestamp'
          : accuracy > COARSE_ACC_M
            ? 'accuracy_over_5km'
            : undefined
      recordTestLog({
        category: 'gps',
        action: 'gps_source_fix',
        details: {
          source,
          accuracyM: Math.round(accuracy),
          fixAgeMs: Math.max(0, fixAgeMs),
          timestampOrigin: fix.timestampOrigin,
          gpsQuality: accuracy <= GOOD_ACC_M ? 'good' : accuracy <= 150 ? 'poor' : 'none',
          ...(reason ? { reason } : {}),
        },
      })
      this.sourceTelemetryAt.set(source, now)
    }
    if (timestamp > now + 5_000 || fixAgeMs > 30_000) return

    // Координаты хуже 5 км не участвуют ни в арбитраже, ни в watchdog.
    if (accuracy > COARSE_ACC_M) return

    this.sourceLastFixAt.set(source, timestamp)
    this.sourceErrors.delete(sourceId)
    this.sourceCandidates.set(source, {
      source,
      fix: { latitude, longitude, accuracy, heading, speed, timestamp, timestampOrigin: fix.timestampOrigin },
      accuracy,
      receivedAt: timestamp,
    })
    const selected = selectGpsSource(
      Array.from(this.sourceCandidates.values()),
      this.selectedSource,
      now,
    )
    if (!selected) return
    this.selectedSource = selected.source
    const chosen = selected.fix
    const chosenAccuracy = chosen.accuracy
    // All following filters consume the selected candidate, never the raw callback.
    const selectedFix = chosen
    const selectedLatitude = selectedFix.latitude
    const selectedLongitude = selectedFix.longitude
    const selectedHeading = selectedFix.heading
    const selectedSpeed = selectedFix.speed
    const selectedAccuracy = chosenAccuracy

    // Точность: раньше любой фикс >100 м резался насовсем — в городе/в
    // помещении позиция так и не появлялась. Теперь неточный фикс принимается,
    // пока точного ещё не было; точные потом уточняют его.
    if (selectedAccuracy > GOOD_ACC_M && now - this.lastGoodAt < GOOD_WINDOW_MS) return

    // Долгая пауза (тоннель, сон) — начинаем с чистого листа.
    if (this.lastEmitTime > 0 && now - this.lastEmitTime > GAP_RESET_MS) this.resetFilters()

    // Фильтр «прыжков». Раньше после ОДНОГО прыжка >500 м от первой (возможно
    // плохой) точки все дальнейшие фиксы отбрасывались навсегда. Теперь порог
    // растёт со временем, а после нескольких подряд «прыжков» новая точка
    // принимается как истинная.
    if (this.lastEmitTime > 0) {
      const jump = haversineMetres(this.lastEmitLat, this.lastEmitLng, selectedLatitude, selectedLongitude)
      const dt = (now - this.lastEmitTime) / 1000
      if (jump > Math.max(500, MAX_SPEED_MS * dt)) {
        this.jumpRejects++
        if (this.jumpRejects < MAX_JUMP_REJECTS) return
        this.kalman = null
      }
    }
    this.jumpRejects = 0

    // A fix refreshes the watchdog only after accuracy and jump filters accept it.
    // Raw callbacks rejected by filters must not keep a broken GPS session alive.
    this.lastRawAt = selected.receivedAt
    this.staleReported = false
    this.opts.onHeartbeat({ at: selected.receivedAt, accuracy: selectedAccuracy })
    if (selectedAccuracy <= GOOD_ACC_M) this.lastGoodAt = selected.receivedAt

    if (!this.kalman) this.kalman = { lat: selectedLatitude, lng: selectedLongitude, variance: selectedAccuracy * selectedAccuracy }
    this.kalman = kalmanUpdate(this.kalman, selectedLatitude, selectedLongitude, selectedAccuracy)
    if (now - this.lastEmitTime < this.opts.minIntervalMs) return
    const dist = haversineMetres(this.lastEmitLat, this.lastEmitLng, this.kalman.lat, this.kalman.lng)
    if (this.lastEmitTime > 0 && dist < this.opts.minDistanceM) return
    const motion = deriveGpsMotion(
      this.lastMotionPosition,
      { lat: this.kalman.lat, lng: this.kalman.lng, accuracy: selectedAccuracy, timestamp: selected.receivedAt },
      selectedSpeed,
      selectedHeading,
    )
    const smoothHeading = this.headingSmoother.push(motion.heading)
    const pos: GPSPosition = {
      lat: this.kalman.lat, lng: this.kalman.lng, heading: smoothHeading,
      speed: motion.speed,
      accuracy: selectedAccuracy, timestamp: selected.receivedAt, source: selected.source,
      timestampOrigin: selectedFix.timestampOrigin,
    }
    this.lastMotionPosition = pos
    this.lastEmitTime = now
    this.lastEmitLat = this.kalman.lat
    this.lastEmitLng = this.kalman.lng
    this.opts.onPosition(pos)
  }

}
