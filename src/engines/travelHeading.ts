import { bearingDeg, haversineMetres } from './haversine.ts'

export interface TravelHeadingFix {
  lat: number
  lng: number
  accuracy: number
  timestamp: number
  heading: number | null
  speed: number | null
}

const MAX_ACCURACY_M = 50
const MAX_DERIVED_ACCURACY_M = 25
const MIN_SPEED_MPS = 1.5
const MAX_SPEED_MPS = 70
const MIN_FIX_GAP_MS = 1_000
const MAX_FIX_GAP_MS = 15_000
const MIN_DERIVED_DISPLACEMENT_M = 15

/**
 * Produces a course only when movement is supported by a reliable fix.
 * Device course is preferred; coordinate-derived course requires two
 * accurate fixes with enough displacement to exceed their position noise.
 */
export class TravelHeadingTracker {
  private previous: TravelHeadingFix | null = null

  update(fix: TravelHeadingFix): number | null {
    if (
      !Number.isFinite(fix.lat) ||
      !Number.isFinite(fix.lng) ||
      Math.abs(fix.lat) > 90 ||
      Math.abs(fix.lng) > 180 ||
      !Number.isFinite(fix.timestamp) ||
      !Number.isFinite(fix.accuracy) ||
      fix.accuracy <= 0 ||
      fix.accuracy > MAX_ACCURACY_M
    ) {
      this.reset()
      return null
    }

    const speed = fix.speed
    if (speed !== null && (!Number.isFinite(speed) || speed < 0 || speed > MAX_SPEED_MPS)) {
      this.reset()
      return null
    }

    const previous = this.previous
    if (speed !== null && speed < MIN_SPEED_MPS) {
      this.previous = { ...fix }
      return null
    }

    if (
      fix.heading !== null &&
      Number.isFinite(fix.heading) &&
      fix.heading >= 0 &&
      fix.heading < 360 &&
      speed !== null &&
      speed >= MIN_SPEED_MPS &&
      speed <= MAX_SPEED_MPS
    ) {
      this.previous = { ...fix }
      return fix.heading
    }

    if (!previous) {
      this.previous = { ...fix }
      return null
    }
    if (fix.accuracy > MAX_DERIVED_ACCURACY_M || previous.accuracy > MAX_DERIVED_ACCURACY_M) {
      this.previous = { ...fix }
      return null
    }

    const elapsedMs = fix.timestamp - previous.timestamp
    if (elapsedMs <= 0 || elapsedMs > MAX_FIX_GAP_MS) {
      this.previous = { ...fix }
      return null
    }
    // Keep the anchor while displacement is below the noise threshold.
    // Advancing it on every small GPS fix would prevent slow movement from
    // ever accumulating enough distance to derive a stable course.
    if (elapsedMs < MIN_FIX_GAP_MS) return null

    const distanceM = haversineMetres(previous.lat, previous.lng, fix.lat, fix.lng)
    const minimumDistanceM = Math.max(
      MIN_DERIVED_DISPLACEMENT_M,
      2 * Math.max(previous.accuracy, fix.accuracy),
    )
    if (distanceM < minimumDistanceM) return null

    const derivedSpeed = distanceM / (elapsedMs / 1000)
    if (derivedSpeed < MIN_SPEED_MPS || derivedSpeed > MAX_SPEED_MPS) {
      this.previous = { ...fix }
      return null
    }

    this.previous = { ...fix }
    return bearingDeg(previous.lat, previous.lng, fix.lat, fix.lng)
  }

  reset(): void {
    this.previous = null
  }
}
