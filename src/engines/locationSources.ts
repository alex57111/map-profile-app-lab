import { getTelegramLocation, hasTelegramLocationManager, type TelegramLocationData } from '../lib/telegram'

export interface LocationFix {
  latitude: number
  longitude: number
  accuracy: number
  heading: number | null
  speed: number | null
  timestamp: number
  source: string
}

export interface LocationSourceError {
  source: string
  message: string
  code?: number
  recoverable: boolean
}

export interface LocationSource {
  readonly id: string
  start(onFix: (fix: LocationFix) => void, onError: (error: LocationSourceError) => void): Promise<void>
  stop(): void
  restart(): Promise<void>
  probe?(): Promise<void>
}

function fromTelegram(data: TelegramLocationData): Omit<LocationFix, 'source'> {
  return {
    latitude: data.latitude,
    longitude: data.longitude,
    accuracy: data.horizontal_accuracy ?? 30,
    heading: data.course,
    speed: data.speed,
    timestamp: Date.now(),
  }
}

export class TelegramLocationSource implements LocationSource {
  readonly id = 'telegram'
  private timer: ReturnType<typeof setTimeout> | null = null
  private running = false
  private inFlight = false
  private generation = 0
  private onFix?: (fix: LocationFix) => void
  private onError?: (error: LocationSourceError) => void

  async start(onFix: (fix: LocationFix) => void, onError: (error: LocationSourceError) => void): Promise<void> {
    if (this.running) return
    this.running = true
    this.onFix = onFix
    this.onError = onError
    this.generation += 1
    if (!hasTelegramLocationManager()) {
      onError({ source: this.id, message: 'Telegram LocationManager недоступен', recoverable: false })
      return
    }
    void this.poll(this.generation)
  }

  private async poll(generation: number): Promise<void> {
    if (!this.running || generation !== this.generation || this.inFlight) return
    this.inFlight = true
    let data: TelegramLocationData | null = null
    try {
      data = await new Promise<TelegramLocationData | null>((resolve) => {
        const timeout = setTimeout(() => resolve(null), 2_500)
        getTelegramLocation().then((value) => {
          clearTimeout(timeout)
          resolve(value)
        }).catch(() => {
          clearTimeout(timeout)
          resolve(null)
        })
      })
      if (this.running && generation === this.generation) {
        if (data) this.onFix?.({ ...fromTelegram(data), source: this.id })
        else this.onError?.({ source: this.id, message: 'Telegram пока не вернул координаты', recoverable: true })
      }
    } finally {
      if (generation === this.generation) {
        this.inFlight = false
        if (this.running) this.timer = setTimeout(() => { void this.poll(generation) }, 2_000)
      }
    }
  }

  stop(): void {
    this.running = false
    this.generation += 1
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.inFlight = false
  }

  async restart(): Promise<void> {
    const onFix = this.onFix
    const onError = this.onError
    if (!onFix || !onError) return
    this.stop()
    await this.start(onFix, onError)
  }
}

export class BrowserLocationSource implements LocationSource {
  readonly id = 'browser'
  private watchIds: number[] = []
  private running = false
  private denied = false
  private permissionStatus: PermissionStatus | null = null
  private generation = 0
  private onFix?: (fix: LocationFix) => void
  private onError?: (error: LocationSourceError) => void

  private onPermissionChange = (): void => {
    const state = this.permissionStatus?.state
    this.denied = state === 'denied'
    if (state === 'granted' && this.running) void this.restart()
  }

  private async observePermission(generation: number): Promise<void> {
    if (typeof navigator === 'undefined' || !navigator.permissions?.query) return
    try {
      const status = await navigator.permissions.query({ name: 'geolocation' as PermissionName })
      if (!this.running || generation !== this.generation) return
      this.permissionStatus?.removeEventListener('change', this.onPermissionChange)
      this.permissionStatus = status
      this.denied = status.state === 'denied'
      status.addEventListener('change', this.onPermissionChange)
    } catch {
      // Safari/WebView may not expose geolocation permission queries.
    }
  }

  async start(onFix: (fix: LocationFix) => void, onError: (error: LocationSourceError) => void): Promise<void> {
    if (this.running) return
    this.running = true
    const generation = ++this.generation
    this.onFix = onFix
    this.onError = onError
    await this.observePermission(generation)
    if (!this.running || generation !== this.generation) return
    if (this.denied) {
      onError({ source: this.id, message: 'Доступ к геолокации запрещён в настройках браузера', recoverable: false })
      return
    }
    const geo = typeof navigator !== 'undefined' ? navigator.geolocation : undefined
    if (!geo) {
      onError({ source: this.id, message: 'Browser Geolocation недоступен', recoverable: false })
      return
    }

    this.addWatcher(geo, { enableHighAccuracy: false, maximumAge: 5_000, timeout: 12_000 })
    this.addWatcher(geo, { enableHighAccuracy: true, maximumAge: 0, timeout: 15_000 })
  }

  private addWatcher(
    geo: Geolocation,
    options: PositionOptions,
  ): void {
    try {
      const id = geo.watchPosition(
        (raw) => {
          if (!this.running) return
          this.onFix?.({
            latitude: raw.coords.latitude,
            longitude: raw.coords.longitude,
            accuracy: raw.coords.accuracy,
            heading: raw.coords.heading,
            speed: raw.coords.speed,
            timestamp: raw.timestamp || Date.now(),
            source: options.enableHighAccuracy ? 'browser-high' : 'browser-coarse',
          })
        },
        (error) => {
          if (!this.running) return
          const denied = error.code === error.PERMISSION_DENIED
          this.denied = this.denied || denied
          this.onError?.({
            source: this.id,
            message: error.message || 'Ошибка Browser Geolocation',
            code: error.code,
            recoverable: !denied,
          })
        },
        options,
      )
      this.watchIds.push(id)
    } catch (error) {
      this.onError?.({
        source: this.id,
        message: error instanceof Error ? error.message : 'Не удалось запустить Browser Geolocation',
        recoverable: true,
      })
    }
  }

  async probe(): Promise<void> {
    const geo = typeof navigator !== 'undefined' ? navigator.geolocation : undefined
    if (!this.running || !geo || this.denied) return
    await new Promise<void>((resolve) => {
      let settled = false
      const finish = () => { if (!settled) { settled = true; resolve() } }
      const timeout = setTimeout(finish, 5_000)
      geo.getCurrentPosition(
        (raw) => {
          clearTimeout(timeout)
          if (this.running) this.onFix?.({
            latitude: raw.coords.latitude,
            longitude: raw.coords.longitude,
            accuracy: raw.coords.accuracy,
            heading: raw.coords.heading,
            speed: raw.coords.speed,
            timestamp: raw.timestamp || Date.now(),
            source: this.id,
          })
          finish()
        },
        (error) => {
          clearTimeout(timeout)
          const denied = error.code === error.PERMISSION_DENIED
          this.denied = this.denied || denied
          this.onError?.({
            source: this.id,
            message: error.message || 'Не удалось обновить Browser Geolocation',
            code: error.code,
            recoverable: !denied,
          })
          finish()
        },
        { enableHighAccuracy: true, maximumAge: 0, timeout: 4_500 },
      )
    })
  }

  stop(): void {
    this.running = false
    this.generation += 1
    this.permissionStatus?.removeEventListener('change', this.onPermissionChange)
    this.permissionStatus = null
    const geo = typeof navigator !== 'undefined' ? navigator.geolocation : undefined
    if (geo) for (const id of this.watchIds) {
      try { geo.clearWatch(id) } catch { /* source already stopped */ }
    }
    this.watchIds = []
  }

  async restart(): Promise<void> {
    // Не повторяем бесполезные запросы, если браузер явно сообщает denied.
    // Если Permissions API недоступен, периодический watchdog всё же пробует восстановить источник.
    if (this.denied && this.permissionStatus?.state === 'denied') return
    const onFix = this.onFix
    const onError = this.onError
    if (!onFix || !onError) return
    this.denied = false
    this.stop()
    await this.start(onFix, onError)
  }
}

export class LocationSourceManager {
  private readonly sources: LocationSource[]
  constructor(sources: LocationSource[]) { this.sources = sources }

  async start(
    onFix: (fix: LocationFix) => void,
    onError: (error: LocationSourceError) => void,
  ): Promise<void> {
    await Promise.allSettled(this.sources.map((source) => source.start(onFix, onError)))
  }

  async restart(sourceId: string): Promise<void> {
    const source = this.sources.find((item) => item.id === sourceId)
    if (source) await source.restart()
  }

  async probeBrowser(): Promise<void> {
    const source = this.sources.find((item): item is BrowserLocationSource => item instanceof BrowserLocationSource)
    await source?.probe()
  }

  async probeNative(): Promise<void> {
    const source = this.sources.find((item) => item.id === 'capacitor-native')
    await source?.probe?.()
  }

  stop(): void { for (const source of this.sources) source.stop() }
  get sourceIds(): string[] { return this.sources.map((source) => source.id) }
}
