import { useEffect, useRef } from "react"
import type { GPSPosition } from "../types/geo"
import type { RoadEvent } from "../types/event"
import { haversineMetres } from "../engines/haversine"
import { Sentry } from "../lib/sentry"

const ZONE_ENTER_RADIUS_M = 30
const ZONE_EXIT_RADIUS_M = 30
const MAX_FIX_GAP_MS = 30_000
const MAX_SPEED_MPS = 70
const MIN_ACCURACY_M = 50
const REARM_MS = 60_000

interface ZoneState {
  zoneId: string
  entryTimestamp: number
  entryLat: number
  entryLng: number
  limitKmh: number
  accumulatedDistM: number
  lastLat: number
  lastLng: number
  lastTimestamp: number
}

function speak(text: string) {
  if (!("speechSynthesis" in window)) return
  window.speechSynthesis.cancel()
  const utterance = new SpeechSynthesisUtterance(text)
  utterance.lang = "ru-RU"
  utterance.rate = 1
  window.speechSynthesis.speak(utterance)
}

/**
 * Average-speed monitoring only consumes fresh, accurate GPS fixes.
 * Any GPS loss, poor accuracy, timestamp gap, or implausible jump resets the
 * active section instead of carrying a misleading average across missing data.
 */
export function useAverageSpeedZone(position: GPSPosition | null, events: RoadEvent[]) {
  const activeZoneRef = useRef<ZoneState | null>(null)
  const notifiedUntilRef = useRef<Map<string, number>>(new Map())

  useEffect(() => {
    if (!position || !Number.isFinite(position.accuracy) || position.accuracy > MIN_ACCURACY_M) {
      activeZoneRef.current = null
      notifiedUntilRef.current.clear()
      return
    }

    const zones = events.filter((event) =>
      event.type === "speed_zone" &&
      Number.isFinite(event.lat) &&
      Number.isFinite(event.lng) &&
      Number.isFinite(event.endLat) &&
      Number.isFinite(event.endLng),
    )
    if (zones.length === 0) {
      activeZoneRef.current = null
      return
    }

    try {
      const { lat, lng, timestamp } = position
      let active = activeZoneRef.current

      if (active) {
        const elapsedMs = timestamp - active.lastTimestamp
        if (elapsedMs <= 0 || elapsedMs > MAX_FIX_GAP_MS) {
          activeZoneRef.current = null
          return
        }

        const moved = haversineMetres(active.lastLat, active.lastLng, lat, lng)
        const maxPlausibleDistance = MAX_SPEED_MPS * (elapsedMs / 1_000) + Math.max(10, position.accuracy * 2)
        if (moved > maxPlausibleDistance) {
          activeZoneRef.current = null
          return
        }

        active = {
          ...active,
          accumulatedDistM: active.accumulatedDistM + moved,
          lastLat: lat,
          lastLng: lng,
          lastTimestamp: timestamp,
        }
        activeZoneRef.current = active
      }

      for (const zone of zones) {
        const distanceToEntry = haversineMetres(lat, lng, zone.lat, zone.lng)

        if (!activeZoneRef.current && distanceToEntry <= ZONE_ENTER_RADIUS_M) {
          const rearmAt = notifiedUntilRef.current.get(zone.id) ?? 0
          if (timestamp < rearmAt) continue

          const limitKmh = zone.zoneLimitKmh ?? 60
          active = {
            zoneId: zone.id,
            entryTimestamp: timestamp,
            entryLat: lat,
            entryLng: lng,
            limitKmh,
            accumulatedDistM: 0,
            lastLat: lat,
            lastLng: lng,
            lastTimestamp: timestamp,
          }
          activeZoneRef.current = active
          speak(`Начинается контроль средней скорости. Лимит ${limitKmh} километров в час`)
        }

        if (
          activeZoneRef.current &&
          activeZoneRef.current.zoneId === zone.id &&
          zone.endLat !== undefined &&
          zone.endLng !== undefined
        ) {
          const distanceToExit = haversineMetres(lat, lng, zone.endLat, zone.endLng)
          if (distanceToExit <= ZONE_EXIT_RADIUS_M) {
            const state = activeZoneRef.current
            const elapsedSeconds = (timestamp - state.entryTimestamp) / 1_000
            const distanceM = state.accumulatedDistM > 10
              ? state.accumulatedDistM
              : haversineMetres(state.entryLat, state.entryLng, lat, lng)
            const averageKmh = elapsedSeconds > 0 ? (distanceM / elapsedSeconds) * 3.6 : 0
            const message = averageKmh > state.limitKmh
              ? `Зона пройдена. Средняя скорость ${Math.round(averageKmh)} километров в час — превышение лимита ${state.limitKmh}`
              : `Зона пройдена. Средняя скорость ${Math.round(averageKmh)} километров в час — всё в порядке`
            speak(message)
            activeZoneRef.current = null
            notifiedUntilRef.current.set(zone.id, timestamp + REARM_MS)
          }
        }
      }
    } catch (error) {
      activeZoneRef.current = null
      Sentry.captureException(error, { tags: { op: "useAverageSpeedZone" } })
    }
  }, [position, events])
}
