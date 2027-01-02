import { useEffect, useRef, useState, useCallback } from 'react'
import { useAdapters } from './useAdapters'
import { useAuth } from './useAuth'
import { Sentry } from '../lib/sentry'
import { recordTestLog } from '../lib/testLog'
import { notifyEventCreated, syncEventPosts } from '../lib/notifyEvent'
import type { RoadEvent, CreateEventPayload } from '../types/event'
import type { EventsPresenceMode } from '../lib/adapters/interface'
import type { Coords } from '../types/geo'

export interface MapBounds { minLat: number; maxLat: number; minLng: number; maxLng: number }

export function useMapEvents(_bounds: MapBounds | null, presenceMode: EventsPresenceMode = 'real') {
  const { events: eventsAdapter } = useAdapters()
  const { status: authStatus } = useAuth()
  const [events, setEvents] = useState<RoadEvent[]>([])
  const [eventsLoaded, setEventsLoaded] = useState(false)
  const [creating, setCreating] = useState(false)
  const unsubRef = useRef<(() => void) | null>(null)
  const eventRevisionRef = useRef(0)

  // Realtime — доставка изменений с минимальной задержкой. После собственных
  // мутаций делаем контрольный snapshot, чтобы UI не зависел от доставки WS.
  const refreshEvents = useCallback(async (reason: string): Promise<RoadEvent[] | null> => {
    try {
      const revisionAtStart = eventRevisionRef.current
      const fresh = await eventsAdapter.getEventsInBounds(-90, 90, -180, 180)
      // A newer Realtime update wins over a snapshot that started earlier.
      if (revisionAtStart !== eventRevisionRef.current) return fresh
      setEvents(fresh)
      setEventsLoaded(true)
      recordTestLog({ category: 'business', action: 'events_snapshot_refreshed', details: { count: fresh.length, result: reason } })
      return fresh
    } catch (e) {
      Sentry.captureException(e, { tags: { op: 'useMapEvents.refreshEvents', reason } })
      return null
    }
  }, [eventsAdapter])

  // Показываем ВСЕ активные события без фильтра по bounds
  // Leaflet сам покажет только те маркеры что в viewport
  useEffect(() => {
    if (import.meta.env.VITE_USE_SUPABASE === 'true' && authStatus !== 'authenticated') return
    const unsub = eventsAdapter.subscribeToEvents((all) => {
      eventRevisionRef.current += 1
      setEvents(all)
      setEventsLoaded(true)
    }, presenceMode)
    unsubRef.current = unsub
    // subscribeToEvents owns the initial snapshot for both adapters. A second
    // screen-open fetch here duplicated the full PostgREST snapshot in Supabase.
    syncEventPosts() // при открытии карты — убрать сообщения по уже истёкшим событиям
    return () => { unsub(); unsubRef.current = null }
  }, [eventsAdapter, refreshEvents, authStatus, presenceMode])

  const createEvent = useCallback(async (payload: CreateEventPayload): Promise<void> => {
    setCreating(true)
    try {
      const created = await eventsAdapter.createEvent(payload)
      await refreshEvents('afterCreate')
      notifyEventCreated(created.id, created.lat, created.lng)
    } catch (e) {
      Sentry.captureException(e, {
        tags: { op: 'useMapEvents.createEvent', authStatus },
        extra: {
          type: payload.type,
          lat: payload.lat, lng: payload.lng, // округляются централизованно в beforeSend
        },
      })
      throw e
    } finally {
      setCreating(false)
    }
  }, [eventsAdapter, authStatus, refreshEvents])

  const voteOnEvent = useCallback(async (eventId: string, vote: 'yes' | 'no'): Promise<boolean> => {
    try {
      const result = await eventsAdapter.voteOnEvent(eventId, vote)
      recordTestLog({ category: 'business', action: 'event_vote_result', details: {
        eventId, vote, result, backendMode: import.meta.env.VITE_USE_SUPABASE === 'true' ? 'supabase' : 'mock',
      } })
      // A duplicate is already a committed vote by this user. Acknowledge it
      // locally so the alert can close; it does not increment server counters.
      if (result !== 'accepted' && result !== 'duplicate') return false
      // The RPC result is authoritative. Refresh is a UI consistency fallback,
      // not a condition for reporting a committed vote as accepted.
      await refreshEvents('afterVote')
      syncEventPosts()
      return true
    } catch (e) {
      Sentry.captureException(e, {
        tags: { op: 'useMapEvents.voteOnEvent' },
        extra: { eventId, vote },
      })
      return false
    }
  }, [eventsAdapter, refreshEvents])

  // Блок 6: «Подтвердить, что событие всё ещё актуально» — продлевает TTL.
  const confirmEventRelevant = useCallback(async (eventId: string): Promise<boolean> => {
    try {
      const accepted = await eventsAdapter.confirmEventRelevant(eventId)
      if (!accepted) return false
      await refreshEvents('afterConfirm')
      return true
    } catch (e) {
      Sentry.captureException(e, {
        tags: { op: 'useMapEvents.confirmEventRelevant' },
        extra: { eventId },
      })
      return false
    }
  }, [eventsAdapter, refreshEvents])

  return { events, eventsLoaded, createEvent, voteOnEvent, confirmEventRelevant, creating }
}

export function boundsFromCenter(center: Coords, radiusKm = 5): MapBounds {
  const dLat = radiusKm / 111.32
  const dLng = radiusKm / (111.32 * Math.cos((center.lat * Math.PI) / 180))
  return {
    minLat: center.lat - dLat, maxLat: center.lat + dLat,
    minLng: center.lng - dLng, maxLng: center.lng + dLng,
  }
}
