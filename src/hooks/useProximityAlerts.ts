import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { findNearbyEvents, type Hit } from '../engines/proximity'
import { haversineMetres } from '../engines/haversine'
import { EVENT_TYPE_CONFIG, type RoadEvent } from '../types/event'
import type { GPSPosition } from '../types/geo'
import type { EventAlert } from './useEventsAhead'
import { installAudioUnlock, notifyProximity } from '../lib/alertFeedback'

export interface ProximityAlert extends EventAlert { dir: 'ahead' | 'near'; count: number }
interface PendingAlert { id: string; dir: 'ahead' | 'near' }
interface StoredAlertState { pending: PendingAlert[]; acknowledged: string[] }

const STORAGE_KEY = 'event_alert_queue_v2'
const MAX_ACCURACY_M = 50
const ALERT_RADIUS_M = 20
const REARM_RADIUS_M = 35
const MAX_FIX_AGE_MS = 15_000
// Acknowledgement is session-scoped: returning to the app re-evaluates an active event.
const sessionAcknowledged = new Set<string>()

function readStoredState(): StoredAlertState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return { pending: [], acknowledged: [] }
    const value = JSON.parse(raw) as Partial<StoredAlertState>
    return {
      pending: Array.isArray(value.pending) ? value.pending.filter((item): item is PendingAlert =>
        !!item && typeof item.id === 'string' && (item.dir === 'ahead' || item.dir === 'near')) : [],
      acknowledged: [],
    }
  } catch { return { pending: [], acknowledged: [] } }
}

function persistState(state: StoredAlertState): void {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ pending: state.pending, acknowledged: [] })) } catch { /* private mode / storage quota */ }
}

export function useProximityAlerts(
  position: GPSPosition | null, events: RoadEvent[], simulationMode = false, eventsLoaded = false,
): { alerts: ProximityAlert[]; dismiss: (eventId?: string) => void; failed: boolean } {
  const initial = useRef<StoredAlertState | null>(null)
  if (initial.current === null) initial.current = readStoredState()
  const [active, setActive] = useState<ProximityAlert[]>([])
  const pendingRef = useRef<PendingAlert[]>(initial.current.pending)
  const acknowledgedRef = useRef<Set<string>>(sessionAcknowledged)
  const knownRef = useRef(new Map<string, RoadEvent>())
  const positionRef = useRef(position)
  positionRef.current = position

  const persist = useCallback(() => persistState({
    pending: pendingRef.current, acknowledged: [...acknowledgedRef.current],
  }), [])

  const buildQueue = useCallback((eventMap: Map<string, RoadEvent>, current: GPSPosition | null) => {
    const next = pendingRef.current.map((item) => {
      const event = eventMap.get(item.id)
      if (!event) return null
      return {
        event, dir: item.dir, count: 1,
        distanceM: current ? haversineMetres(current.lat, current.lng, event.lat, event.lng) : 0,
      } satisfies ProximityAlert
    }).filter((item): item is ProximityAlert => item !== null)
      .sort((a, b) => a.distanceM - b.distanceM)
    setActive(next)
  }, [])

  const dismiss = useCallback((eventId?: string) => {
    const id = eventId ?? pendingRef.current[0]?.id
    if (!id) return
    pendingRef.current = pendingRef.current.filter((item) => item.id !== id)
    acknowledgedRef.current.add(id)
    persist()
    buildQueue(knownRef.current, positionRef.current)
  }, [buildQueue, persist])

  const updatePosition = useCallback((current: GPSPosition) => {
    const fixAgeMs = Date.now() - current.timestamp
    if (current.accuracy > MAX_ACCURACY_M ||
        !Number.isFinite(current.lat) || !Number.isFinite(current.lng) ||
        !Number.isFinite(current.timestamp) || fixAgeMs < -5_000 || fixAgeMs > MAX_FIX_AGE_MS) return

    const hits = findNearbyEvents(
      [...knownRef.current.values()],
      current,
      ALERT_RADIUS_M,
    )
    const pendingIds = new Set(pendingRef.current.map((item) => item.id))
    const newHits: Hit<RoadEvent>[] = []

    for (const hit of hits) {
      if (acknowledgedRef.current.has(hit.event.id) || pendingIds.has(hit.event.id)) continue
      pendingRef.current.push({ id: hit.event.id, dir: hit.dir })
      pendingIds.add(hit.event.id)
      newHits.push(hit)
    }

    // A dismissed event becomes eligible again only after leaving the 35m rearm radius.
    for (const id of [...acknowledgedRef.current]) {
      const event = knownRef.current.get(id)
      if (!event || haversineMetres(current.lat, current.lng, event.lat, event.lng) > REARM_RADIUS_M) {
        acknowledgedRef.current.delete(id)
      }
    }

    if (newHits.length > 0) {
      persist()
      const nearest = newHits[0]!
      notifyProximity(`Рядом ${EVENT_TYPE_CONFIG[nearest.event.type].label}, ${Math.round(nearest.distanceM)} метров`)
    }
    persist()
    buildQueue(knownRef.current, current)
  }, [buildQueue, persist])

  useEffect(() => installAudioUnlock(), [])

  // Server events are authoritative. A completed snapshot prunes only events
  // which were actually deleted or expired; an empty initial load is not proof.
  useEffect(() => {
    const next = new Map<string, RoadEvent>()
    for (const event of events) {
      if (event.type === 'speed_zone') continue
      next.set(event.id, event)
    }
    knownRef.current = next

    if (eventsLoaded) {
      pendingRef.current = pendingRef.current.filter((item) => next.has(item.id))
      for (const id of [...acknowledgedRef.current]) if (!next.has(id)) acknowledgedRef.current.delete(id)
      persist()
    }
    buildQueue(next, positionRef.current)
    if (positionRef.current) updatePosition(positionRef.current)
  }, [events, eventsLoaded, buildQueue, persist, updatePosition])

  // Use every fresh accepted real or simulated GPS fix directly. The 20m circle is
  // radial (all directions); heading and approach history never gate the alert.
  // No road-snap debounce,
  // map display coordinate, heading or direction filter can delay a 20m alert.
  useEffect(() => {
    if (!position || position.accuracy > MAX_ACCURACY_M ||
        Date.now() - position.timestamp > MAX_FIX_AGE_MS) return
    updatePosition(position)
  }, [position, simulationMode, updatePosition])

  const alerts = useMemo(() => active.map((alert) => ({
    ...alert,
    distanceM: position ? haversineMetres(position.lat, position.lng, alert.event.lat, alert.event.lng) : alert.distanceM,
  })).sort((a, b) => a.distanceM - b.distanceM), [active, position])

  return { alerts, dismiss, failed: false }
}
