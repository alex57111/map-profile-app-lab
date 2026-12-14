import type { GPSPosition } from '../types/geo'

const EARTH_RADIUS_M = 6_371_000
const MAX_PREDICTION_MS = 10_000
const MAX_SPEED_MPS = 70

function destinationPoint(position: GPSPosition, distanceM: number, headingDeg: number): { lat: number; lng: number } {
  const bearing = headingDeg * Math.PI / 180
  const angularDistance = distanceM / EARTH_RADIUS_M
  const lat1 = position.lat * Math.PI / 180
  const lng1 = position.lng * Math.PI / 180
  const lat2 = Math.asin(
    Math.sin(lat1) * Math.cos(angularDistance) +
    Math.cos(lat1) * Math.sin(angularDistance) * Math.cos(bearing),
  )
  const lng2 = lng1 + Math.atan2(
    Math.sin(bearing) * Math.sin(angularDistance) * Math.cos(lat1),
    Math.cos(angularDistance) - Math.sin(lat1) * Math.sin(lat2),
  )
  return { lat: lat2 * 180 / Math.PI, lng: ((lng2 * 180 / Math.PI + 540) % 360) - 180 }
}

/**
 * Short dead-reckoning estimate for map continuity only.
 * Never use this result for presence, event creation, voting, or server writes.
 */
export function predictPosition(
  lastFix: GPSPosition,
  now: number,
  maxAgeMs = MAX_PREDICTION_MS,
): GPSPosition | null {
  const ageMs = now - lastFix.timestamp
  if (!Number.isFinite(ageMs) || ageMs < 0 || ageMs > maxAgeMs) return null

  const speed = Number.isFinite(lastFix.speed) ? Math.max(0, Math.min(MAX_SPEED_MPS, lastFix.speed)) : 0
  const distance = speed * ageMs / 1_000
  const point = destinationPoint(lastFix, distance, lastFix.heading)
  const uncertaintyGrowth = ageMs / 1_000 * (2 + speed * 0.12)

  return {
    ...point,
    heading: lastFix.heading,
    speed,
    accuracy: Math.min(5_000, lastFix.accuracy + uncertaintyGrowth),
    timestamp: now,
  }
}
