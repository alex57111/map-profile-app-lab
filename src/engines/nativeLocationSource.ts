import { Capacitor } from '@capacitor/core'
import { Geolocation } from '@capacitor/geolocation'
import type { LocationFix, LocationSource, LocationSourceError } from './locationSources'

function timestampMetadata(timestamp: number): Pick<LocationFix, 'timestamp' | 'timestampOrigin'> {
  const hasProviderTimestamp = Number.isFinite(timestamp) && timestamp > 0
  return {
    timestamp: hasProviderTimestamp ? timestamp : Date.now(),
    timestampOrigin: hasProviderTimestamp ? 'provider' : 'received',
  }
}

export function isNativeLocationRuntime(): boolean {
  return Capacitor.isNativePlatform()
}

/** Must be called from an explicit user gesture before starting native GPS. */
export async function requestNativeLocationPermission(): Promise<boolean> {
  if (!Capacitor.isNativePlatform()) return true
  try {
    let permission = await Geolocation.checkPermissions()
    if (permission.location !== 'granted') {
      permission = await Geolocation.requestPermissions({ permissions: ['location'] })
    }
    return permission.location === 'granted'
  } catch {
    // Includes disabled system location services and restricted permissions.
    return false
  }
}

export class CapacitorLocationSource implements LocationSource {
  readonly id = 'capacitor-native'
  private watchId: string | null = null
  private generation = 0
  private running = false
  private probeInFlight = false
  private onFix?: (fix: LocationFix) => void
  private onError?: (error: LocationSourceError) => void

  async start(onFix: (fix: LocationFix) => void, onError: (error: LocationSourceError) => void): Promise<void> {
    if (!Capacitor.isNativePlatform() || this.running) return
    this.running = true
    this.onFix = onFix
    this.onError = onError
    const generation = ++this.generation

    try {
      const permission = await Geolocation.checkPermissions()
      if (permission.location !== 'granted') {
        this.running = false
        onError({
          source: this.id,
          message: 'Нужно разрешить точную геолокацию в настройках Android',
          recoverable: false,
        })
        return
      }

      // Fast cached/network-assisted fix can place the marker while the
      // high-accuracy watcher is acquiring GNSS. Its original timestamp is
      // preserved, so stale cached coordinates cannot masquerade as live GPS.
      void Geolocation.getCurrentPosition({
        enableHighAccuracy: false,
        maximumAge: 10_000,
        timeout: 5_000,
      }).then((position) => {
        if (!this.running || generation !== this.generation) return
        this.onFix?.({
          latitude: position.coords.latitude,
          longitude: position.coords.longitude,
          accuracy: position.coords.accuracy,
          heading: position.coords.heading,
          speed: position.coords.speed,
          ...timestampMetadata(position.timestamp),
          source: 'capacitor-native-coarse',
        })
      }).catch(() => undefined)

      const watchId = await Geolocation.watchPosition({
        enableHighAccuracy: true,
        maximumAge: 0,
        timeout: 20_000,
        interval: 1_000,
        enableLocationFallback: true,
      }, (position, error) => {
        if (!this.running || generation !== this.generation) return
        if (error || !position) {
          this.onError?.({
            source: this.id,
            message: error?.message || 'Нативный источник не вернул координаты',
            recoverable: true,
          })
          return
        }
        this.onFix?.({
          latitude: position.coords.latitude,
          longitude: position.coords.longitude,
          accuracy: position.coords.accuracy,
          heading: position.coords.heading,
          speed: position.coords.speed,
          ...timestampMetadata(position.timestamp),
          source: this.id,
        })
      })

      if (!this.running || generation !== this.generation) {
        await Geolocation.clearWatch({ id: watchId })
        return
      }
      this.watchId = watchId
    } catch (error) {
      this.running = false
      onError({
        source: this.id,
        message: error instanceof Error ? error.message : 'Не удалось запустить нативную геолокацию',
        recoverable: true,
      })
    }
  }

  async probe(): Promise<void> {
    if (!this.running || this.probeInFlight || !Capacitor.isNativePlatform()) return
    this.probeInFlight = true
    const generation = this.generation
    try {
      const permission = await Geolocation.checkPermissions()
      if (permission.location !== 'granted') {
        this.onError?.({
          source: this.id,
          message: 'Разрешение на геолокацию отключено в настройках устройства',
          recoverable: false,
        })
        return
      }
      const position = await Geolocation.getCurrentPosition({
        enableHighAccuracy: true,
        maximumAge: 0,
        timeout: 5_000,
      })
      if (!this.running || generation !== this.generation) return
      this.onFix?.({
        latitude: position.coords.latitude,
        longitude: position.coords.longitude,
        accuracy: position.coords.accuracy,
        heading: position.coords.heading,
        speed: position.coords.speed,
        ...timestampMetadata(position.timestamp),
        source: this.id,
      })
    } catch (error) {
      if (this.running && generation === this.generation) {
        this.onError?.({
          source: this.id,
          message: error instanceof Error ? error.message : 'Не удалось проверить нативную геолокацию',
          recoverable: true,
        })
      }
    } finally {
      this.probeInFlight = false
    }
  }

  stop(): void {
    this.running = false
    this.generation += 1
    const watchId = this.watchId
    this.watchId = null
    if (watchId) void Geolocation.clearWatch({ id: watchId }).catch(() => undefined)
  }

  async restart(): Promise<void> {
    const onFix = this.onFix
    const onError = this.onError
    if (!onFix || !onError || !Capacitor.isNativePlatform()) return
    this.stop()
    await this.start(onFix, onError)
  }
}
