import type { GPSPosition } from '../types/geo'

export type RoadMatchDisplayStatus = 'checking' | 'on-road' | 'off-road' | 'unavailable'

/**
 * The user's live marker must not wait for the external road-matching service.
 * A confirmed match may refine the marker; road-dependent features use their
 * own roadConfirmed gate and never consume this display fallback.
 */
export function getMapDisplayPosition(
  gpsPosition: GPSPosition | null,
  matchedPosition: GPSPosition | null,
  roadStatus: RoadMatchDisplayStatus,
  simulationMode: boolean,
): GPSPosition | null {
  if (!gpsPosition) return null
  if (simulationMode || roadStatus !== 'on-road') return gpsPosition
  return matchedPosition ?? gpsPosition
}
