import type { GPSPosition } from '../types/geo'

// Great-circle step for a simulated vehicle. GPSPosition.speed is meters/second.
export function advanceSimulatedPosition(
  position: GPSPosition,
  speedKmh: number,
  heading: number,
  elapsedMs: number,
  timestamp = Date.now(),
): GPSPosition {
  const distance = (speedKmh / 3.6) * (elapsedMs / 1_000)
  const angularDistance = distance / 6_371_000
  const bearing = heading * Math.PI / 180
  const lat1 = position.lat * Math.PI / 180
  const lng1 = position.lng * Math.PI / 180
  const lat2 = Math.asin(
    Math.sin(lat1) * Math.cos(angularDistance) +
    Math.cos(lat1) * Math.sin(angularDistance) * Math.cos(bearing)
  )
  const lng2 = lng1 + Math.atan2(
    Math.sin(bearing) * Math.sin(angularDistance) * Math.cos(lat1),
    Math.cos(angularDistance) - Math.sin(lat1) * Math.sin(lat2)
  )
  return {
    ...position,
    lat: lat2 * 180 / Math.PI,
    lng: ((lng2 * 180 / Math.PI + 540) % 360) - 180,
    heading: ((heading % 360) + 360) % 360,
    speed: speedKmh / 3.6,
    timestamp,
  }
}
