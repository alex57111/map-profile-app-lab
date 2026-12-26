import type { GPSState } from '../types/geo'

// Заход 46: качество связи GPS для плашки. good — зелёный, poor — жёлтый,
// none — красный («нет связи»).
export type GpsQuality = 'good' | 'poor' | 'none'

const FRESH_MS = 12_000      // фикс свежее — связь уверенная
const STALE_MS = 30_000      // старше — связи нет
const SEARCH_MS = 15_000     // первый фикс ищем не дольше — потом «нет связи»
export const GPS_ACCURACY_GOOD_M = 50
export const GPS_ACCURACY_POOR_M = 150

export function isValidGpsAccuracy(value: number): boolean {
  return Number.isFinite(value) && value > 0
}

const rank: Record<GpsQuality, number> = { good: 0, poor: 1, none: 2 }
const worst = (a: GpsQuality, b: GpsQuality): GpsQuality => (rank[a] >= rank[b] ? a : b)

export function gpsQuality(gps: GPSState, now: number): GpsQuality {
  if (gps.status === 'denied' || gps.status === 'idle' || gps.status === 'lost' || gps.status === 'error') return 'none'
  const at = gps.lastFixAt
  if (at === undefined) {
    // Фиксов ещё не было: ищем (жёлтый), а если долго — нет связи.
    const since = gps.startedAt ?? now
    return now - since > SEARCH_MS ? 'none' : 'poor'
  }
  const age = now - at
  let q: GpsQuality = age <= FRESH_MS ? 'good' : age <= STALE_MS ? 'poor' : 'none'
  const acc = gps.lastAccuracy
  if (acc === undefined || !isValidGpsAccuracy(acc)) {
    // Unknown accuracy is never promoted to a confident fix.
    q = worst(q, 'poor')
  } else {
    q = worst(q, acc <= GPS_ACCURACY_GOOD_M ? 'good' : acc <= GPS_ACCURACY_POOR_M ? 'poor' : 'none')
  }
  return q
}


/** Manual event creation gate: good GPS for ordinary users; simulator/admin may bypass it. */
export function canCreateManualEvent(gps: GPSState, now: number, simulationMode = false, adminMode = false): boolean {
  // GPS TEST is an explicit simulator, not a physical fix. It may create
  // test events at its exact simulated coordinate, including poor-quality tests.
  // Admins may choose a point directly on the map when GPS is unavailable.
  return adminMode || (gps.position !== null && (simulationMode || gpsQuality(gps, now) === 'good'))
}
