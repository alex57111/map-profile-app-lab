import { useEffect, useRef, useState } from "react"
import type { Coords } from "../types/geo"
import type { RoadEvent } from "../types/event"
import { haversineMetres } from "../engines/haversine"
import {
  OSM_GEO_FETCH_STAGES_KM,
  OSM_GEO_RELOAD_DISTANCE_M,
} from "../engines/osmCameraStages"
import {
  buildOsmSpeedZoneStageQuery,
  mergeOsmSpeedZones,
  parseOsmSpeedZoneResponse,
} from "../engines/osmSpeedZoneStages"
import type { OsmStageLoadStatus } from "../types/osm"
import { Sentry } from "../lib/sentry"
import { fetchOsmElements, getOsmRetryDelay, OsmRequestTimeoutError } from "../lib/osmFetch"

const cache = new Map<string, { zones: RoadEvent[]; ts: number }>()
const CACHE_TTL_MS = 10 * 60_000
const CACHE_MAX_ENTRIES = 128
const REQUEST_TIMEOUT_MS = 20_000
const RETRY_DELAY_MS = 30_000

function stageCacheKey(lat: number, lng: number, innerKm: number, outerKm: number): string {
  return `${lat.toFixed(4)}_${lng.toFixed(4)}_${innerKm}_${outerKm}`
}

function readCache(key: string): RoadEvent[] | null {
  const entry = cache.get(key)
  if (!entry) return null
  if (Date.now() - entry.ts >= CACHE_TTL_MS) {
    cache.delete(key)
    return null
  }
  return entry.zones
}

function writeCache(key: string, zones: RoadEvent[]): void {
  const now = Date.now()
  for (const [cacheKey, entry] of cache) {
    if (now - entry.ts >= CACHE_TTL_MS) cache.delete(cacheKey)
  }
  while (cache.size >= CACHE_MAX_ENTRIES) {
    const oldestKey = cache.keys().next().value
    if (oldestKey === undefined) break
    cache.delete(oldestKey)
  }
  cache.set(key, { zones, ts: now })
}

async function fetchZoneStage(
  lat: number,
  lng: number,
  innerKm: number,
  outerKm: number,
  signal: AbortSignal,
): Promise<RoadEvent[]> {
  const query = buildOsmSpeedZoneStageQuery(lat, lng, outerKm, innerKm)
  const url = `https://overpass-api.de/api/interpreter?data=${encodeURIComponent(query)}`
  const requestController = new AbortController()
  const abortRequest = () => requestController.abort()
  signal.addEventListener("abort", abortRequest, { once: true })
  let timedOut = false
  const timeoutId = setTimeout(() => {
    timedOut = true
    requestController.abort()
  }, REQUEST_TIMEOUT_MS)

  try {
    const elements = await fetchOsmElements<unknown>(url, requestController.signal)
    return parseOsmSpeedZoneResponse({ elements })
  } catch (error) {
    if (timedOut) throw new OsmRequestTimeoutError(REQUEST_TIMEOUT_MS)
    throw error
  } finally {
    clearTimeout(timeoutId)
    signal.removeEventListener("abort", abortRequest)
  }
}

export function useOsmSpeedZones(
  position: Coords | null,
  onStatus?: (status: OsmStageLoadStatus) => void,
): RoadEvent[] {
  const [zones, setZones] = useState<RoadEvent[]>([])
  const [retryToken, setRetryToken] = useState(0)
  const lastRetryTokenRef = useRef(0)
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const retryScheduledRef = useRef(false)
  const statusCallbackRef = useRef(onStatus)
  statusCallbackRef.current = onStatus
  const activeRequestRef = useRef<{ controller: AbortController; center: Coords } | null>(null)
  const lastCenterRef = useRef<Coords | null>(null)

  useEffect(() => {
    if (!position) {
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current)
      retryTimerRef.current = null
      retryScheduledRef.current = false
      activeRequestRef.current?.controller.abort()
      activeRequestRef.current = null
      lastCenterRef.current = null
      statusCallbackRef.current?.({ firstStage: "idle", state: "idle", completedRadiusKm: 0 })
      return
    }

    const isScheduledRetry = retryToken !== lastRetryTokenRef.current
    lastRetryTokenRef.current = retryToken
    const previousCenter = lastCenterRef.current
    if (
      !isScheduledRetry &&
      previousCenter &&
      haversineMetres(previousCenter.lat, previousCenter.lng, position.lat, position.lng) <
        OSM_GEO_RELOAD_DISTANCE_M
    ) return

    if (!isScheduledRetry) {
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current)
      retryTimerRef.current = null
      retryScheduledRef.current = false
    }
    activeRequestRef.current?.controller.abort()
    const controller = new AbortController()
    const center = { lat: position.lat, lng: position.lng }
    const request = { controller, center }
    activeRequestRef.current = request
    lastCenterRef.current = center
    statusCallbackRef.current?.({ firstStage: "loading", state: "loading", completedRadiusKm: 0 })

    const isCurrent = () => activeRequestRef.current === request && !controller.signal.aborted

    const loadStages = async () => {
      let accumulated: RoadEvent[] = []
      let previousRadiusKm = 0

      for (const radiusKm of OSM_GEO_FETCH_STAGES_KM) {
        if (!isCurrent()) return
        const key = stageCacheKey(center.lat, center.lng, previousRadiusKm, radiusKm)
        let stageZones = readCache(key)

        if (stageZones === null) {
          try {
            stageZones = await fetchZoneStage(
              center.lat,
              center.lng,
              previousRadiusKm,
              radiusKm,
              controller.signal,
            )
          } catch (error) {
            if (!isCurrent()) return
            Sentry.captureException(error, {
              tags: { op: "useOsmSpeedZones.stage" },
              extra: {
                lat: center.lat,
                lng: center.lng,
                innerRadiusKm: previousRadiusKm,
                outerRadiusKm: radiusKm,
              },
            })
            statusCallbackRef.current?.({
              firstStage: previousRadiusKm === 0 ? "error" : "ready",
              state: "error",
              completedRadiusKm: previousRadiusKm,
            })
            // One delayed retry avoids leaving a failed stage permanently stuck,
            // while preventing repeated requests against an unavailable Overpass.
            const retryDelayMs = getOsmRetryDelay(error, RETRY_DELAY_MS)
            if (retryDelayMs !== null && !retryScheduledRef.current) {
              retryScheduledRef.current = true
              retryTimerRef.current = setTimeout(() => {
                retryTimerRef.current = null
                if (activeRequestRef.current === request) {
                  setRetryToken((current) => current + 1)
                }
              }, retryDelayMs)
            }
            return
          }
          if (!isCurrent()) return
          writeCache(key, stageZones)
        }

        accumulated = mergeOsmSpeedZones(accumulated, stageZones)
        setZones((current) => mergeOsmSpeedZones(current, accumulated))
        previousRadiusKm = radiusKm
        statusCallbackRef.current?.({
          firstStage: "ready",
          state: radiusKm === OSM_GEO_FETCH_STAGES_KM[OSM_GEO_FETCH_STAGES_KM.length - 1] ? "ready" : "loading",
          completedRadiusKm: radiusKm,
        })
      }
      retryScheduledRef.current = false
    }

    void loadStages()
  }, [position?.lat, position?.lng, retryToken])

  useEffect(() => () => {
    if (retryTimerRef.current) clearTimeout(retryTimerRef.current)
    retryTimerRef.current = null
    activeRequestRef.current?.controller.abort()
    activeRequestRef.current = null
  }, [])

  return zones
}
