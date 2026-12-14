import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { GridIndex, ProximityEngine, DEFAULT_CFG, type Hit } from '../engines/proximity'
import { haversineMetres } from '../engines/haversine'
import { EVENT_TYPE_CONFIG, type RoadEvent } from '../types/event'
import type { GPSPosition } from '../types/geo'
import type { EventAlert } from './useEventsAhead'
import { getProximityRadius } from '../lib/settings'
import { installAudioUnlock, notifyProximity } from '../lib/alertFeedback'
import { Sentry } from '../lib/sentry'

export interface ProximityAlert extends EventAlert { dir: 'ahead' | 'near'; count: number }
interface PendingAlert { id: string; dir: 'ahead' | 'near' }
interface StoredAlertState { pending: PendingAlert[]; acknowledged: string[] }

const STORAGE_KEY = 'event_alert_queue_v2'
const MAX_ACCURACY_M = 50
const HYSTERESIS_M = 15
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
      acknowledged: [], // old persisted acknowledgements are intentionally ignored on app restart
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
  const [failed, setFailed] = useState(false)
  const failedRef = useRef(false)
  const coreRef = useRef<{ index: GridIndex<RoadEvent>; engine: ProximityEngine<RoadEvent> } | null>(null)
  const knownRef = useRef(new Map<string, RoadEvent>())
  const pendingRef = useRef<PendingAlert[]>(initial.current.pending)
  const acknowledgedRef = useRef<Set<string>>(sessionAcknowledged)
  const positionRef = useRef(position)
  const lastEngineTimestampRef = useRef(0)
  positionRef.current = position

  const persist = useCallback(() => persistState({
    pending: pendingRef.current, acknowledged: [...acknowledgedRef.current],
  }), [])

  const fail = useCallback((op: string, error: unknown) => {
    if (failedRef.current) return
    failedRef.current = true
    setFailed(true)
    Sentry.captureException(error, { tags: { op: `useProximityAlerts.${op}` } })
  }, [])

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

  const publishHits = useCallback((hits: Hit<RoadEvent>[]) => {
    if (hits.length === 0) return
    const acknowledged = acknowledgedRef.current
    const pendingIds = new Set(pendingRef.current.map((item) => item.id))
    const newHits = hits.filter((hit) => !acknowledged.has(hit.event.id) && !pendingIds.has(hit.event.id))
      .sort((a, b) => a.distanceM - b.distanceM)
    for (const hit of newHits) {
      pendingRef.current.push({ id: hit.event.id, dir: hit.dir })
      pendingIds.add(hit.event.id)
    }
    if (newHits.length > 0) {
      persist()
      const first = newHits[0]!
      notifyProximity(`${first.dir === 'ahead' ? 'Впереди' : 'Рядом'} ${EVENT_TYPE_CONFIG[first.event.type].label}, ${Math.round(first.distanceM)} метров`)
    }
    buildQueue(knownRef.current, positionRef.current)
  }, [buildQueue, persist])

  const updateEngine = useCallback((current: GPSPosition) => {
    if (!coreRef.current || current.accuracy > MAX_ACCURACY_M) return
    const previousTimestamp = lastEngineTimestampRef.current
    // A long GPS/background gap breaks the previous approach session. On return,
    // a still-active event close to the user must be eligible to alert again.
    if (previousTimestamp > 0 && current.timestamp - previousTimestamp > 30_000) {
      acknowledgedRef.current.clear()
    }
    const ts = Math.max(current.timestamp, previousTimestamp + 1)
    lastEngineTimestampRef.current = ts
    const hits = coreRef.current.engine.update({
      lat: current.lat, lng: current.lng, heading: current.heading,
      speed: current.speed, accuracy: current.accuracy, ts,
    }, { triggerOnFirstFix: true })
    publishHits(hits)

    const rearmDistance = getProximityRadius() + HYSTERESIS_M
    for (const id of [...acknowledgedRef.current]) {
      const event = knownRef.current.get(id)
      if (!event || haversineMetres(current.lat, current.lng, event.lat, event.lng) > rearmDistance) {
        acknowledgedRef.current.delete(id)
      }
    }
    persist()
    buildQueue(knownRef.current, current)
  }, [buildQueue, persist, publishHits])

  useEffect(() => installAudioUnlock(), [])

  // Saved alerts survive a reload; server events remain the source of truth.
  useEffect(() => {
    if (failedRef.current) return
    try {
      if (!coreRef.current) {
        const radius = getProximityRadius()
        const index = new GridIndex<RoadEvent>()
        const engine = new ProximityEngine<RoadEvent>(index, {
          ...DEFAULT_CFG, radiusM: radius, hysteresisM: HYSTERESIS_M, maxAccuracyM: MAX_ACCURACY_M,
        })
        coreRef.current = { index, engine }
      }
      const next = new Map<string, RoadEvent>()
      for (const event of events) {
        if (event.type === 'speed_zone') continue
        next.set(event.id, event)
        if (knownRef.current.get(event.id) !== event) coreRef.current.index.upsert(event)
      }
      for (const id of knownRef.current.keys()) if (!next.has(id)) coreRef.current.index.remove(id)
      knownRef.current = next

      // Only a completed server snapshot/realtime subscription can prove that
      // an event was deleted or expired. Empty initial state is still "loading".
      if (eventsLoaded) {
        pendingRef.current = pendingRef.current.filter((item) => next.has(item.id))
        for (const id of [...acknowledgedRef.current]) if (!next.has(id)) acknowledgedRef.current.delete(id)
        persist()
      }
      buildQueue(next, positionRef.current)
      if (positionRef.current) updateEngine(positionRef.current)
    } catch (error) { fail('syncEvents', error) }
  }, [events, eventsLoaded, buildQueue, fail, persist, updateEngine])

  // First valid fix checks already-nearby events too. GPS loss pauses detection,
  // but an unconfirmed card is never silently removed.
  useEffect(() => {
    if (failedRef.current || !position || position.accuracy > MAX_ACCURACY_M) return
    try { updateEngine(position) } catch (error) { fail('update', error) }
  }, [position, fail, updateEngine, simulationMode])

  const alerts = useMemo(() => active.map((alert) => ({
    ...alert,
    distanceM: position ? haversineMetres(position.lat, position.lng, alert.event.lat, alert.event.lng) : alert.distanceM,
  })).sort((a, b) => a.distanceM - b.distanceM), [active, position])

  return { alerts, dismiss, failed }
}
