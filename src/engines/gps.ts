import type { GPSPosition, GPSStatus } from '../types/geo'
import { isInsideTelegram, hasTelegramLocationManager, getTelegramLocation, getTelegramWebApp, type TelegramLocationData } from '../lib/telegram'
import { hasFreshGpsFix, selectGpsSource, type GpsSourceCandidate } from './gpsSourceArbitration'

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

// Интервал опроса Telegram LocationManager — это one-shot API (getLocation),
// не watch, поэтому поток координат имитируется периодическим вызовом.
const TELEGRAM_POLL_MS = 2_000

// Заход 46: защиты от «GPS не работает».
const TG_CALL_TIMEOUT_MS = 5_000   // getLocation/init иногда не отвечают вообще
const GOOD_ACC_M = 100             // выше — фикс считается неточным
const COARSE_ACC_M = 5_000         // ещё выше — вообще не показываем
const GOOD_WINDOW_MS = 15_000      // неточные фиксы режем, только если недавно был точный
const GAP_RESET_MS = 30_000        // после такой паузы фильтры и калман сбрасываются
const MAX_SPEED_MS = 70            // ~250 км/ч — быстрее не «едем», а «прыгаем»
const MAX_JUMP_REJECTS = 3         // столько подряд «прыжков» режем, потом принимаем
const WATCHDOG_MS = 3_000
const FALLBACK_AFTER_MS = 10_000   // Telegram молчит → подключаем navigator.geolocation
const STALE_AFTER_MS = 15_000      // нет фиксов → статус 'lost'
const RESTART_AFTER_MS = 9_000     // watchdog проверяет каждые 3с; источник перезапускается после 3 неудачных проверок

function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(fallback), ms)
    p.then((v) => { clearTimeout(t); resolve(v) }, () => { clearTimeout(t); resolve(fallback) })
  })
}

export class GPSEngine {
  private watchId: number | null = null // high-accuracy GPS/network watcher
  private coarseWatchId: number | null = null // fused network/Wi-Fi/cell fallback
  private telegramPollId: ReturnType<typeof setInterval> | null = null
  private watchdogId: ReturnType<typeof setInterval> | null = null
  private stopped = false
  private kalman: KalmanState | null = null
  private headingSmoother = new HeadingSmootherImpl(5)
  private lastEmitTime = 0
  private lastEmitLat = 0
  private lastEmitLng = 0
  private lastRawAt = 0        // последний валидный сырой фикс (любой источник)
  private lastGoodAt = 0       // последний фикс с нормальной точностью
  private lastTgFixAt = 0      // последний валидный фикс именно от Telegram
  private telegramRequestInFlight = false
  private jumpRejects = 0
  private lastRestartAt = 0
  private staleReported = false
  private inTelegram = false
  private sourceCandidates = new Map<string, GpsSourceCandidate<{ latitude: number; longitude: number; accuracy: number; heading: number | null; speed: number | null }>>()
  private selectedSource: string | null = null
  private readonly opts: Required<GPSEngineOptions>

  constructor(opts: GPSEngineOptions) {
    this.opts = { maxAge: 3_000, timeout: 10_000, minDistanceM: 2, minIntervalMs: 1_000, onHeartbeat: () => {}, ...opts }
  }

  start(): void {
    this.stopped = false
    this.lastRawAt = Date.now()
    this.inTelegram = isInsideTelegram()
    // Запускаем все доступные независимые источники одновременно на всех
    // платформах Telegram. LocationManager даёт нативный Telegram fix, а
    // Web Geolocation передаёт fused-позицию ОС (GNSS/Wi-Fi/сотовая сеть,
    // если ОС и WebView их предоставляют). Арбитраж выбирает лучший свежий fix.
    if (this.inTelegram) void this.tryStartTelegram()
    this.startBrowserWatch()
    this.watchdogId = setInterval(() => this.watchdog(), WATCHDOG_MS)
    document.addEventListener('visibilitychange', this.onResume)
    try { getTelegramWebApp()?.onEvent('activated', this.onResume) } catch { /* старый клиент */ }
  }

  // Приложение вернулось на экран (сон, сворачивание, звонок): координаты за
  // время паузы «прыгнули» — сбрасываем фильтры, чтобы не застрять на старой
  // точке, и сразу перезапускаем источники.
  private onResume = (): void => {
    if (this.stopped) return
    if (document.visibilityState === 'hidden') return
    this.resetFilters()
    this.restartSources()
    if (this.inTelegram) void this.pollTelegram()
  }

  private resetFilters(): void {
    this.sourceCandidates.clear()
    this.selectedSource = null
    this.kalman = null
    this.jumpRejects = 0
    this.lastEmitTime = 0
    this.lastGoodAt = 0
    this.headingSmoother.reset()
  }

  private async pollTelegram(): Promise<void> {
    if (this.stopped || !hasTelegramLocationManager() || this.telegramRequestInFlight) return
    this.telegramRequestInFlight = true
    try {
      const data = await withTimeout(getTelegramLocation(), TG_CALL_TIMEOUT_MS, null)
      if (!this.stopped && data) this.handleTelegramFix(data)
    } finally {
      this.telegramRequestInFlight = false
    }
  }

  private async tryStartTelegram(): Promise<void> {
    if (hasTelegramLocationManager()) {
      const first = await withTimeout(getTelegramLocation(), TG_CALL_TIMEOUT_MS, null)
      if (this.stopped) return
      if (first) this.handleTelegramFix(first)
      // Опрос идёт всегда (даже если первый ответ пуст): доступ могли выдать
      // позже, а Telegram мог просто не успеть ответить.
      this.telegramPollId = setInterval(() => { void this.pollTelegram() }, TELEGRAM_POLL_MS)
    }
    if (!this.stopped && this.lastTgFixAt === 0) {
      // LocationManager недоступен/нет доступа в этом клиенте — запасной путь.
      this.startBrowserWatch()
    }
  }

  private startBrowserWatch(): void {
    const geo = navigator.geolocation
    if (!geo) {
      if (!this.inTelegram || this.lastTgFixAt === 0) {
        this.opts.onError('denied', 'Геолокация не поддерживается устройством')
      }
      return
    }

    // Быстрый сетевой фикс. enableHighAccuracy:false позволяет ОС использовать
    // доступные Wi-Fi/сотовые источники, не требуя немедленного GNSS-фикса.
    if (this.coarseWatchId === null) {
      try {
        this.coarseWatchId = geo.watchPosition(
          (raw) => this.handleRaw(raw, 'browser-coarse'),
          (err) => this.handleGeoError(err),
          { enableHighAccuracy: false, maximumAge: 15_000, timeout: 20_000 },
        )
      } catch {
        // Высокоточный watcher ниже остаётся независимым fallback.
      }
    }

    // Параллельный высокоточный watcher: браузер/ОС сам выбирает доступные
    // GNSS и fused providers. Нельзя программно включить Wi-Fi или GPS.
    if (this.watchId === null) {
      try {
        this.watchId = geo.watchPosition(
          (raw) => this.handleRaw(raw, 'browser-high'),
          (err) => this.handleGeoError(err),
          { enableHighAccuracy: true, maximumAge: 0, timeout: 20_000 },
        )
      } catch {
        if (this.coarseWatchId === null) {
          this.opts.onError('error', 'Не удалось запустить источники геолокации')
        }
      }
    }
  }

  private restartSources(): void {
    this.lastRestartAt = Date.now()
    const geo = navigator.geolocation
    if (geo && this.watchId !== null) {
      try { geo.clearWatch(this.watchId) } catch { /* ignore */ }
      this.watchId = null
    }
    if (geo && this.coarseWatchId !== null) {
      try { geo.clearWatch(this.coarseWatchId) } catch { /* ignore */ }
      this.coarseWatchId = null
    }
    // Не отключаем браузерные watchers только потому, что Telegram недавно
    // вернул координату: это независимые источники, и более точный fix может
    // прийти от ОС позже. Их постоянное наблюдение дешевле бесконечного
    // clearWatch/watchPosition цикла.
    this.startBrowserWatch()
    if (this.inTelegram) void this.pollTelegram()
  }

  private watchdog(): void {
    if (this.stopped) return
    const now = Date.now()
    const idle = now - this.lastRawAt
    // Telegram LocationManager может продолжать возвращать coarse/устаревшие
    // координаты. Это не должно блокировать независимый browser fallback.
    if (this.inTelegram && now - this.lastTgFixAt > FALLBACK_AFTER_MS &&
      (this.watchId === null || this.coarseWatchId === null)) this.startBrowserWatch()
    if (idle > RESTART_AFTER_MS && now - this.lastRestartAt > RESTART_AFTER_MS &&
      (this.watchId !== null || this.coarseWatchId !== null)) this.restartSources()
    if (idle > STALE_AFTER_MS && !this.staleReported) {
      this.staleReported = true
      this.opts.onError('lost', 'Нет сигнала GPS')
    }
  }

  stop(): void {
    this.stopped = true
    if (this.watchId !== null) {
      try { navigator.geolocation.clearWatch(this.watchId) } catch { /* ignore */ }
      this.watchId = null
    }
    if (this.coarseWatchId !== null) {
      try { navigator.geolocation.clearWatch(this.coarseWatchId) } catch { /* ignore */ }
      this.coarseWatchId = null
    }
    if (this.telegramPollId !== null) {
      clearInterval(this.telegramPollId)
      this.telegramPollId = null
    }
    if (this.watchdogId !== null) {
      clearInterval(this.watchdogId)
      this.watchdogId = null
    }
    document.removeEventListener('visibilitychange', this.onResume)
    try { getTelegramWebApp()?.offEvent('activated', this.onResume) } catch { /* ignore */ }
    this.kalman = null
    this.headingSmoother.reset()
  }

  private handleTelegramFix(data: TelegramLocationData): void {
    if (!Number.isFinite(data.latitude) || !Number.isFinite(data.longitude) ||
      Math.abs(data.latitude) > 90 || Math.abs(data.longitude) > 180) return
    const accuracy = data.horizontal_accuracy ?? 30
    this.emit({
      latitude: data.latitude,
      longitude: data.longitude,
      accuracy,
      heading: data.course ?? null,
      speed: data.speed ?? null,
    }, 'telegram')
  }

  private handleRaw(raw: GeolocationPosition, source: 'browser-coarse' | 'browser-high'): void {
    const { latitude, longitude, accuracy, heading, speed } = raw.coords
    this.emit({ latitude, longitude, accuracy, heading, speed }, source)
  }

  private emit(fix: {
    latitude: number; longitude: number; accuracy: number
    heading: number | null; speed: number | null
  }, source: string): void {
    const { latitude, longitude, heading, speed } = fix
    // Мусорные координаты (NaN/вне диапазона) — отбрасываем до всего остального.
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return
    if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return
    const accuracy = Number.isFinite(fix.accuracy) && fix.accuracy > 0 ? fix.accuracy : 30

    // Координаты хуже 5 км не участвуют ни в арбитраже, ни в watchdog.
    if (accuracy > COARSE_ACC_M) return

    const now = Date.now()
    // Отмечаем живость Telegram-источника независимо от того, выбран ли он
    // арбитражем для отображения. Иначе хороший browser fix скрывал бы факт,
    // что Telegram bridge тоже продолжает отвечать.
    if (source === 'telegram') this.lastTgFixAt = now
    this.sourceCandidates.set(source, {
      source,
      fix: { latitude, longitude, accuracy, heading, speed },
      accuracy,
      receivedAt: now,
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
    if (selected.source === 'telegram' && selectedAccuracy <= GOOD_ACC_M) {
      this.lastTgFixAt = selected.receivedAt
    }

    if (!this.kalman) this.kalman = { lat: selectedLatitude, lng: selectedLongitude, variance: selectedAccuracy * selectedAccuracy }
    this.kalman = kalmanUpdate(this.kalman, selectedLatitude, selectedLongitude, selectedAccuracy)
    if (now - this.lastEmitTime < this.opts.minIntervalMs) return
    const dist = haversineMetres(this.lastEmitLat, this.lastEmitLng, this.kalman.lat, this.kalman.lng)
    if (this.lastEmitTime > 0 && dist < this.opts.minDistanceM) return
    const rawHeading = selectedHeading != null && Number.isFinite(selectedHeading)
      ? selectedHeading : this.derivedHeading(this.kalman.lat, this.kalman.lng)
    const smoothHeading = this.headingSmoother.push(rawHeading)
    const pos: GPSPosition = {
      lat: this.kalman.lat, lng: this.kalman.lng, heading: smoothHeading,
      speed: selectedSpeed != null && Number.isFinite(selectedSpeed) && selectedSpeed >= 0 ? selectedSpeed : 0,
      accuracy: selectedAccuracy, timestamp: selected.receivedAt,
    }
    this.lastEmitTime = now
    this.lastEmitLat = this.kalman.lat
    this.lastEmitLng = this.kalman.lng
    this.opts.onPosition(pos)
  }

  private derivedHeading(lat: number, lng: number): number {
    if (this.lastEmitTime === 0) return 0
    const dLng = lng - this.lastEmitLng
    const dLat = lat - this.lastEmitLat
    const angle = (Math.atan2(dLng, dLat) * 180) / Math.PI
    return (angle + 360) % 360
  }

  private handleGeoError(err: GeolocationPositionError): void {
    const now = Date.now()
    // An error from one browser watcher must not overwrite a fresh fix from
    // the competing watcher or Telegram LocationManager.
    if (hasFreshGpsFix(this.lastRawAt, now, STALE_AFTER_MS)) return
    // В Telegram браузерный GPS — только запасной: пока Telegram отдаёт фиксы,
    // его ошибки (например, запрет в WebView) не должны перебивать статус.
    if (this.inTelegram && hasFreshGpsFix(this.lastTgFixAt, now, FALLBACK_AFTER_MS)) return
    switch (err.code) {
      case err.PERMISSION_DENIED: this.opts.onError('denied', 'Доступ к геолокации запрещён', err.code); break
      case err.POSITION_UNAVAILABLE: this.opts.onError('lost', 'Сигнал GPS потерян', err.code); break
      case err.TIMEOUT: this.opts.onError('error', 'Превышено время ожидания GPS', err.code); break
    }
  }
}
