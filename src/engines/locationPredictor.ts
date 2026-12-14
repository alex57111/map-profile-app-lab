import type { GPSPosition } from '../types/geo'

const EARTH_RADIUS_M = 6_371_000
const MAX_PREDICTION_MS = 10_000
const MAX_SPEED_MPS = 70

function distanceMetres(a: GPSPosition, b: GPSPosition): number {
  const radians = (value: number) => value * Math.PI / 180
  const dLat = radians(b.lat - a.lat)
  const dLng = radians(b.lng - a.lng)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(radians(a.lat)) * Math.cos(radians(b.lat)) * Math.sin(dLng / 2) ** 2
  return EARTH_RADIUS_M * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h))
}

function bearingDegrees(a: GPSPosition, b: GPSPosition): number {
  const radians = (value: number) => value * Math.PI / 180
  const dLng = radians(b.lng - a.lng)
  const lat1 = radians(a.lat)
  const lat2 = radians(b.lat)
  const y = Math.sin(dLng) * Math.cos(lat2)
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng)
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360
}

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
  previousFix?: GPSPosition | null,
  maxAgeMs = MAX_PREDICTION_MS,
): GPSPosition | null {
  const ageMs = now - lastFix.timestamp
  if (!Number.isFinite(ageMs) || ageMs < 0 || ageMs > maxAgeMs) return null

  let speed = Number.isFinite(lastFix.speed) ? Math.max(0, Math.min(MAX_SPEED_MPS, lastFix.speed)) : 0
  let heading = lastFix.heading
  if (previousFix && lastFix.timestamp > previousFix.timestamp) {
    const elapsed = (lastFix.timestamp - previousFix.timestamp) / 1_000
    const travelled = distanceMetres(previousFix, lastFix)
    if (travelled > 3 && elapsed > 0) {
      const derivedSpeed = Math.min(MAX_SPEED_MPS, travelled / elapsed)
      if (speed < 0.5) speed = derivedSpeed
      if (lastFix.heading === 0 || !Number.isFinite(lastFix.heading)) heading = bearingDegrees(previousFix, lastFix)
    }
  }
  const distance = speed * ageMs / 1_000
  const point = destinationPoint(lastFix, distance, heading)
  const uncertaintyGrowth = ageMs / 1_000 * (2 + speed * 0.12)

  return {
    ...point,
    heading,
    speed,
    accuracy: Math.min(5_000, lastFix.accuracy + uncertaintyGrowth),
    timestamp: now,
    timestampOrigin: 'estimated',
  }
}
