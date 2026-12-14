import type { GPSPosition } from '../types/geo'

const EARTH_RADIUS_M = 6_371_000
const MAX_SPEED_MPS = 70
const MIN_DERIVED_SPEED_MPS = 0.5
const MIN_HEADING_SPEED_MPS = 1.2

export interface GpsMotionFix {
  lat: number
  lng: number
  accuracy: number
  timestamp: number
}

export interface GpsMotion {
  speed: number
  heading: number
}

function radians(value: number): number {
  return value * Math.PI / 180
}

function normalizeHeading(value: number): number {
  return ((value % 360) + 360) % 360
}

function distanceMetres(a: GpsMotionFix, b: GpsMotionFix): number {
  const dLat = radians(b.lat - a.lat)
  const dLng = radians(b.lng - a.lng)
  const h = Math.sin(dLat / 2) ** 2 +
    Math.cos(radians(a.lat)) * Math.cos(radians(b.lat)) * Math.sin(dLng / 2) ** 2
  return EARTH_RADIUS_M * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h))
}

function bearingDegrees(a: GpsMotionFix, b: GpsMotionFix): number {
  const dLng = radians(b.lng - a.lng)
  const lat1 = radians(a.lat)
  const lat2 = radians(b.lat)
  const y = Math.sin(dLng) * Math.cos(lat2)
  const x = Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng)
  return normalizeHeading(Math.atan2(y, x) * 180 / Math.PI)
}

/**
 * Prefer valid sensor-reported motion. Derive missing/zero speed and course
 * from consecutive accepted fixes, rejecting GPS jitter and implausible jumps.
 * GPSPosition.speed is always metres per second.
 */
export function deriveGpsMotion(
  previous: GPSPosition | null,
  current: GpsMotionFix,
  reportedSpeed: number | null,
  reportedHeading: number | null,
): GpsMotion {
  const hasReportedSpeed = reportedSpeed !== null &&
    Number.isFinite(reportedSpeed) && reportedSpeed >= 0
  const safeReportedSpeed = hasReportedSpeed
    ? Math.min(MAX_SPEED_MPS, reportedSpeed)
    : 0

  const hasReportedHeading = reportedHeading !== null &&
    Number.isFinite(reportedHeading) && reportedHeading >= 0
  const safeReportedHeading = hasReportedHeading
    ? normalizeHeading(reportedHeading)
    : null

  if (!previous || current.timestamp <= previous.timestamp) {
    return {
      speed: safeReportedSpeed,
      heading: safeReportedHeading ?? previous?.heading ?? 0,
    }
  }

  const elapsedSeconds = (current.timestamp - previous.timestamp) / 1_000
  if (elapsedSeconds < 0.25 || elapsedSeconds > 30) {
    return {
      speed: safeReportedSpeed,
      heading: safeReportedHeading ?? previous.heading,
    }
  }

  const travelled = distanceMetres(previous, current)
  const noiseFloor = Math.max(3, Math.min(20, (previous.accuracy + current.accuracy) * 0.15))
  const moving = travelled >= noiseFloor
  const derivedSpeed = moving ? travelled / elapsedSeconds : 0
  const plausibleDerivedSpeed = derivedSpeed <= MAX_SPEED_MPS

  const speed = safeReportedSpeed > MIN_DERIVED_SPEED_MPS
    ? safeReportedSpeed
    : plausibleDerivedSpeed && derivedSpeed > MIN_DERIVED_SPEED_MPS
      ? derivedSpeed
      : 0

  const heading = speed >= MIN_HEADING_SPEED_MPS && moving && plausibleDerivedSpeed
    ? bearingDegrees(previous, current)
    : speed >= MIN_HEADING_SPEED_MPS && safeReportedHeading !== null
      ? safeReportedHeading
      : previous.heading

  return { speed, heading }
}
