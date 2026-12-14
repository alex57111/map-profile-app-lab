import { useCallback, useEffect, useRef, useState } from "react"
import { eventsAhead, haversineMetres, type EventAhead } from "../engines/haversine"
import type { RoadEvent } from "../types/event"
import type { GPSPosition } from "../types/geo"
import { Sentry } from "../lib/sentry"

function alertDistanceM(speedKmh: number): number {
  if (speedKmh < 30) return 150
  if (speedKmh < 60) return 300
  if (speedKmh < 90) return 500
  return 700
}

function angleDiff(a: number, b: number): number {
  const diff = Math.abs(a - b) % 360
  return Math.min(diff, 360 - diff)
}

const HEADING_FILTER_DEG = 45
export interface EventAlert { event: RoadEvent; distanceM: number }

export function useEventsAhead(
  position: GPSPosition | null,
  events: RoadEvent[],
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
    if (!position || position.accuracy > 50) return

    try {
      const speedKmh = Math.max(0, position.speed * 3.6)
      const lookAheadM = alertDistanceM(speedKmh)
      const alertableEvents = events.filter((event) => event.type !== "speed_zone")
      const ahead: EventAhead<RoadEvent>[] = eventsAhead(
        position.lat, position.lng, position.heading, alertableEvents, lookAheadM, 35,
      )
      const candidates = ahead.filter(({ event }) =>
        event.heading == null || angleDiff(event.heading, position.heading) <= HEADING_FILTER_DEG,
      )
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
            distanceM: haversineMetres(position.lat, position.lng, item.event.lat, item.event.lng),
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
  }, [position?.lat, position?.lng, position?.heading, position?.speed, position?.accuracy, events])

  return { alerts, dismiss }
}
