import { useEffect, useRef, useState } from 'react'
import type { GPSPosition } from '../types/geo'
import { snapToRoad } from '../lib/roadSnap'
import { haversineMetres } from '../engines/haversine'

const MIN_REQUEST_INTERVAL_MS = 2_500
const MIN_REQUEST_MOVEMENT_M = 12
const DISPLAY_SNAP_MAX_M = 80

/**
 * Road-snapped position is presentation-only.
 * Raw GPS remains authoritative for speed, proximity, presence and routing.
 * GPS TEST is deliberately excluded so simulator coordinates stay exact.
 */
export function useRoadSnappedPosition(
  position: GPSPosition | null,
  simulationMode: boolean,
): GPSPosition | null {
  const [snapped, setSnapped] = useState<GPSPosition | null>(null)
  const requestRef = useRef<{ lat: number; lng: number; at: number } | null>(null)
  const generationRef = useRef(0)

  useEffect(() => {
    if (simulationMode || !position || position.accuracy > 100) {
      generationRef.current += 1
      setSnapped(null)
      requestRef.current = null
      return
    }

    const now = Date.now()
    const previous = requestRef.current
    if (previous) {
      const moved = haversineMetres(previous.lat, previous.lng, position.lat, position.lng)
      if (now - previous.at < MIN_REQUEST_INTERVAL_MS || moved < MIN_REQUEST_MOVEMENT_M) return
    }

    const generation = ++generationRef.current
    const timer = window.setTimeout(() => {
      requestRef.current = { lat: position.lat, lng: position.lng, at: Date.now() }
      void snapToRoad({ lat: position.lat, lng: position.lng }, DISPLAY_SNAP_MAX_M).then((result) => {
        if (generation !== generationRef.current) return
        setSnapped(result
          ? { ...position, lat: result.lat, lng: result.lng }
          : null)
      })
    }, 250)

    return () => {
      // Cancel only a not-yet-started debounce. An in-flight snap may complete
      // for this fix; a newer request or simulator switch invalidates it.
      window.clearTimeout(timer)
    }
  }, [position?.lat, position?.lng, position?.accuracy, position?.timestamp, simulationMode])

  if (simulationMode) return position
  return snapped ?? position
}
