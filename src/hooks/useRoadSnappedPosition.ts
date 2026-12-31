import { useEffect, useRef, useState } from 'react'
import type { GPSPosition } from '../types/geo'
import { snapToRoad } from '../lib/roadSnap'
import { haversineMetres } from '../engines/haversine'

const MIN_REQUEST_INTERVAL_MS = 2_500
const MIN_REQUEST_MOVEMENT_M = 12
const ROAD_MATCH_SEARCH_MAX_M = 1_000
export const MAX_DISTANCE_FROM_ROAD_M = 50

export type RoadMatchStatus = 'checking' | 'on-road' | 'off-road' | 'unavailable'
export interface RoadMatchedPosition {
  position: GPSPosition | null
  status: RoadMatchStatus
  distanceToRoadM: number | null
}

/**
 * Match only the displayed marker. Raw GPS remains authoritative for motion
 * and proximity calculations. Events are enabled by the caller only after a
 * fresh, accurate fix has been matched to a road within 50 m.
 */
export function useRoadSnappedPosition(
  position: GPSPosition | null,
  simulationMode: boolean,
): RoadMatchedPosition {
  const [match, setMatch] = useState<RoadMatchedPosition>({
    position: null, status: 'unavailable', distanceToRoadM: null,
  })
  const requestRef = useRef<{ lat: number; lng: number; at: number } | null>(null)
  const generationRef = useRef(0)

  useEffect(() => {
    if (simulationMode) {
      generationRef.current += 1
      setMatch({ position, status: 'on-road', distanceToRoadM: 0 })
      requestRef.current = null
      return
    }
    if (!position) {
      generationRef.current += 1
      setMatch({ position: null, status: 'unavailable', distanceToRoadM: null })
      requestRef.current = null
      return
    }
    // A poor fix cannot reliably decide whether the user is more than 50 m
    // from a road. Keep the true position visible, but do not enable events.
    if (!Number.isFinite(position.accuracy) || position.accuracy > MAX_DISTANCE_FROM_ROAD_M) {
      generationRef.current += 1
      setMatch({ position, status: 'unavailable', distanceToRoadM: null })
      return
    }

    const now = Date.now()
    const previous = requestRef.current
    if (previous) {
      const moved = haversineMetres(previous.lat, previous.lng, position.lat, position.lng)
      if (now - previous.at < MIN_REQUEST_INTERVAL_MS || moved < MIN_REQUEST_MOVEMENT_M) {
        setMatch((current) => current.status === 'on-road' && current.position
          ? { ...current, position: { ...position, lat: current.position.lat, lng: current.position.lng } }
          : current.status === 'off-road'
            ? { ...current, position }
            : { position, status: 'checking', distanceToRoadM: null })
        return
      }
    }

    const generation = ++generationRef.current
    const requestedPosition = position
    setMatch({ position, status: 'checking', distanceToRoadM: null })
    const timer = window.setTimeout(() => {
      requestRef.current = { lat: requestedPosition.lat, lng: requestedPosition.lng, at: Date.now() }
      void snapToRoad(
        { lat: requestedPosition.lat, lng: requestedPosition.lng },
        ROAD_MATCH_SEARCH_MAX_M,
      ).then((result) => {
        if (generation !== generationRef.current) return
        if (!result) {
          setMatch({ position: requestedPosition, status: 'unavailable', distanceToRoadM: null })
          return
        }
        const onRoad = result.distanceM <= MAX_DISTANCE_FROM_ROAD_M
        setMatch({
          position: onRoad
            ? { ...requestedPosition, lat: result.lat, lng: result.lng }
            : requestedPosition,
          status: onRoad ? 'on-road' : 'off-road',
          distanceToRoadM: result.distanceM,
        })
      })
    }, 150)

    return () => window.clearTimeout(timer)
  }, [position?.lat, position?.lng, position?.accuracy, position?.timestamp, simulationMode])

  return match
}
