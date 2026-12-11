import type { RoadEvent } from "../types/event"

export interface PrioritizedEvent {
  event: RoadEvent
  distanceM: number
}

/** Two-or-more independent confirmations outrank unconfirmed events.
 * Among confirmed events, the newest independent confirmation wins.
 * Distance remains the tie-breaker and default ordering.
 */
export function sortEventPriority<T extends PrioritizedEvent>(items: T[]): T[] {
  return [...items].sort((a, b) => {
    const aConfirmed = (a.event.independentConfirmations ?? 0) >= 2
    const bConfirmed = (b.event.independentConfirmations ?? 0) >= 2
    if (aConfirmed !== bConfirmed) return aConfirmed ? -1 : 1

    if (aConfirmed && bConfirmed) {
      const aTime = Date.parse(a.event.lastIndependentConfirmedAt ?? "")
      const bTime = Date.parse(b.event.lastIndependentConfirmedAt ?? "")
      const validA = Number.isFinite(aTime) ? aTime : 0
      const validB = Number.isFinite(bTime) ? bTime : 0
      if (validA !== validB) return validB - validA
    }
    return a.distanceM - b.distanceM
  })
}
