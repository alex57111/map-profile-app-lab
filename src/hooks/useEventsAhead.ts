import { useCallback, useEffect, useRef, useState } from "react"
import { eventsAhead, haversineMetres } from "../engines/haversine"
import type { RoadEvent } from "../types/event"
import type { GPSPosition } from "../types/geo"
import { Sentry } from "../lib/sentry"

function alertDistanceM(speedKmh: number): number {
  if (speedKmh < 30) return 150
  if (speedKmh < 60) return 300
  if (speedKmh < 90) return 500
  return 700
}

const MIN_AHEAD_SPEED_MPS = 1.5
const AHEAD_FOV_DEG = 35
const NEAR_ALERT_RADIUS_M = 20
const MAX_FIX_AGE_MS = 15_000

export interface EventAlert { event: RoadEvent; distanceM: number }

export function useEventsAhead(
  position: GPSPosition | null,
  events: RoadEvent[],
  snapshotComplete = false,
): { alerts: EventAlert[]; dismiss: (eventId?: string) => void } {
  const [alerts, setAlerts] = useState<EventAlert[]>([])
  const dismissedRef = useRef<Set<string>>(new Set())

  const dismiss = useCallback((eventId?: string) => {
    setAlerts((current) => {
      const id = eventId ?? current[0]?.event.id
      if (!id) return current
      dismissedRef.current.add(id)
      return current.filter((item) => item.event.id !== id)
    })
  }, [])

  useEffect(() => {
    // A weak or temporarily lost fix pauses detection. It must not clear an
    // alert that is waiting for an explicit vote.
    if (!position || !Number.isFinite(position.accuracy) || position.accuracy > 50 ||
        !Number.isFinite(position.lat) || !Number.isFinite(position.lng) ||
        !Number.isFinite(position.timestamp)) return
    const fixAgeMs = Date.now() - position.timestamp
    if (fixAgeMs < -5_000 || fixAgeMs > MAX_FIX_AGE_MS) return

    try {
      const speedMps = Number.isFinite(position.speed) ? Math.max(0, position.speed) : 0
      const lookAheadM = alertDistanceM(speedMps * 3.6)
      // Follow the proven forward-cone pattern: only classify an event as ahead
      // when the moving GPS fix has a usable course. The separate 20m proximity
      // check remains radial and catches events regardless of heading.
      const candidates = speedMps >= MIN_AHEAD_SPEED_MPS && Number.isFinite(position.heading)
        ? eventsAhead(
            position.lat, position.lng, position.heading,
            events.filter((event) => event.type !== "speed_zone"),
            lookAheadM, AHEAD_FOV_DEG,
          )
            .filter((item) => item.distanceM > NEAR_ALERT_RADIUS_M)
            .map((item) => ({ event: item.event, distanceM: item.distanceM }))
        : []
      const candidateIds = new Set(candidates.map(({ event }) => event.id))

      for (const id of [...dismissedRef.current]) {
        const event = events.find((item) => item.id === id)
        if (!event || haversineMetres(position.lat, position.lng, event.lat, event.lng) > lookAheadM + 100) {
          dismissedRef.current.delete(id)
        }
      }

      setAlerts((previous) => {
        const byId = new Map(previous.map((item) => [item.event.id, item]))
        for (const item of candidates) {
          if (dismissedRef.current.has(item.event.id)) continue
          const existing = byId.get(item.event.id)
          byId.set(item.event.id, {
            event: item.event,
            distanceM: item.distanceM,
          })
          if (existing) continue
        }
        // Keep pending alerts until the user votes; only refresh their live distance.
        for (const [id, item] of byId) {
          const fresh = events.find((event) => event.id === id)
          if (fresh) byId.set(id, {
            event: fresh,
            distanceM: haversineMetres(position.lat, position.lng, fresh.lat, fresh.lng),
          })
          if (!candidateIds.has(id) && dismissedRef.current.has(id)) byId.delete(id)
        }
        return [...byId.values()].sort((a, b) => a.distanceM - b.distanceM)
      })
    } catch (error) {
      Sentry.captureException(error, { tags: { op: "useEventsAhead.detectAlerts" } })
    }
  }, [position?.lat, position?.lng, position?.heading, position?.speed, position?.accuracy, position?.timestamp, events])

  // A completed authoritative snapshot removes deleted/expired events from
  // the pending queue. A temporary GPS loss does not count as an empty snapshot.
  useEffect(() => {
    if (!snapshotComplete) return
    const eventIds = new Set(events.map((event) => event.id))
    for (const id of [...dismissedRef.current]) if (!eventIds.has(id)) dismissedRef.current.delete(id)
    setAlerts((current) => {
      const next = current.filter((item) => eventIds.has(item.event.id))
      return next.length === current.length ? current : next
    })
  }, [events, snapshotComplete])

  return { alerts, dismiss }
}
