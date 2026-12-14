export interface Coords { lat: number; lng: number }
export interface GPSPosition extends Coords {
  heading: number; speed: number; accuracy: number; timestamp: number
  /** Selected provider, for diagnostics only. */
  source?: string
  /** Distinguishes provider measurement time from client receipt or derived time. */
  timestampOrigin?: 'provider' | 'received' | 'simulated' | 'estimated'
}
export type GPSStatus = 'idle' | 'acquiring' | 'active' | 'lost' | 'denied' | 'error'
export interface GPSState {
  position: GPSPosition | null; status: GPSStatus; error: string | null
  // Краткосрочная расчётная позиция только для визуальной непрерывности карты.
  // Не является GPS-фиксом и не должна использоваться для серверных операций.
  estimatedPosition?: GPSPosition | null
  // Заход 46: для индикатора качества связи. lastFixAt/lastAccuracy обновляются
  // на каждый валидный сырой фикс (даже если position не менялась).
  startedAt?: number; lastFixAt?: number; lastAccuracy?: number
}
