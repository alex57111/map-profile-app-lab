// Заход 64: привязка точки к ближайшей дороге (OSRM `nearest`, тот же публичный сервер, что и маршруты).
// Used for event creation and display-only GPS road alignment. Callers must
// decide whether a failed match is acceptable; event creation never saves an unsnapped point.
import type { Coords } from '../types/geo'

export interface SnapResult { lat: number; lng: number; distanceM: number; roadName: string | null }

const ENDPOINT = 'https://router.project-osrm.org/nearest/v1/driving'
export const SNAP_MAX_M = 40      // дальше — точка явно не на дороге (двор, парковка): не двигаем
const TIMEOUT_MS = 2500
const cache = new Map<string, SnapResult | null>()

const key = (c: Coords) => `${c.lat.toFixed(5)},${c.lng.toFixed(5)}`

export async function snapToRoad(point: Coords, maxM = SNAP_MAX_M): Promise<SnapResult | null> {
  const k = key(point)
  const hit = cache.get(k)
  if (hit !== undefined) return hit && hit.distanceM <= maxM ? hit : null
  try {
    const r = await fetch(`${ENDPOINT}/${point.lng},${point.lat}?number=1`, { signal: AbortSignal.timeout(TIMEOUT_MS) })
    if (!r.ok) return null
    const j = await r.json()
    const w = j?.waypoints?.[0]
    if (j?.code !== 'Ok' || !Array.isArray(w?.location) || typeof w.distance !== 'number') return null
    const res: SnapResult = { lng: w.location[0], lat: w.location[1], distanceM: w.distance, roadName: w.name || null }
    if (cache.size > 200) cache.clear()
    cache.set(k, res)
    return res.distanceM <= maxM ? res : null
  } catch {
    return null // нет сети/таймаут — не страшно
  }
}
