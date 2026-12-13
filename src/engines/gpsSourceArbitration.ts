export interface GpsSourceCandidate<T> {
  source: string
  fix: T
  accuracy: number
  receivedAt: number
}

const SOURCE_FRESH_MS = 8_000
const CURRENT_SOURCE_TOLERANCE = 1.25

/**
 * Selects the freshest accurate-enough source without letting small accuracy
 * fluctuations cause the active source to oscillate.
 */
export function selectGpsSource<T>(
  candidates: readonly GpsSourceCandidate<T>[],
  currentSource: string | null,
  now: number,
): GpsSourceCandidate<T> | null {
  const fresh = candidates.filter((candidate) =>
    Number.isFinite(candidate.accuracy) &&
    candidate.accuracy > 0 &&
    now - candidate.receivedAt >= 0 &&
    now - candidate.receivedAt <= SOURCE_FRESH_MS
  )
  if (fresh.length === 0) return null

  const best = fresh.reduce((winner, candidate) =>
    candidate.accuracy < winner.accuracy ? candidate : winner
  )
  const current = fresh.find((candidate) => candidate.source === currentSource)
  if (current && current.accuracy <= best.accuracy * CURRENT_SOURCE_TOLERANCE) return current
  return best
}

export function hasFreshGpsFix(lastFixAt: number, now: number, maxAgeMs: number): boolean {
  return lastFixAt > 0 && lastFixAt <= now && now - lastFixAt < maxAgeMs
}
