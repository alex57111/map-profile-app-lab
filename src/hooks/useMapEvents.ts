import { useEffect, useRef, useState, useCallback } from 'react'
import { useAdapters } from './useAdapters'
import { useAuth } from './useAuth'
import { Sentry } from '../lib/sentry'
import { recordTestLog } from '../lib/testLog'
import { notifyEventCreated, syncEventPosts } from '../lib/notifyEvent'
import type { RoadEvent, CreateEventPayload } from '../types/event'
import type { Coords } from '../types/geo'

export interface MapBounds { minLat: number; maxLat: number; minLng: number; maxLng: number }

export function useMapEvents(_bounds: MapBounds | null) {
  const { events: eventsAdapter } = useAdapters()
  const { status: authStatus } = useAuth()
  const [events, setEvents] = useState<RoadEvent[]>([])
  const [creating, setCreating] = useState(false)
  const unsubRef = useRef<(() => void) | null>(null)

  // Realtime — доставка изменений с минимальной задержкой. После собственных
  // мутаций делаем контрольный snapshot, чтобы UI не зависел от доставки WS.
  const refreshEvents = useCallback(async (reason: string): Promise<RoadEvent[] | null> => {
    try {
      const fresh = await eventsAdapter.getEventsInBounds(-90, 90, -180, 180)
      setEvents(fresh)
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
    const unsub = eventsAdapter.subscribeToEvents((all) => {
      setEvents(all)
    })
    unsubRef.current = unsub
    void refreshEvents('screenOpen')
    syncEventPosts() // при открытии карты — убрать сообщения по уже истёкшим событиям
    return () => { unsub(); unsubRef.current = null }
  }, [eventsAdapter, refreshEvents])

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
      const before = events.find((event) => event.id === eventId)
      await eventsAdapter.voteOnEvent(eventId, vote)
      const fresh = await refreshEvents('afterVote')
      if (!fresh) return false

      const after = fresh.find((event) => event.id === eventId)
      if (before && after) {
        const previousCount = vote === 'yes' ? before.positiveVotes : before.negativeVotes
        const currentCount = vote === 'yes' ? after.positiveVotes : after.negativeVotes
        // vote_on_event may silently ignore a duplicate/rate-limited request.
        // Verify persisted counters before the UI reports that the vote counted.
        if (currentCount <= previousCount) {
          recordTestLog({ category: 'business', action: 'event_vote_not_applied', details: { result: 'rate_limited_or_duplicate' } })
          return false
        }
      }

      syncEventPosts()
      return true
    } catch (e) {
      Sentry.captureException(e, {
        tags: { op: 'useMapEvents.voteOnEvent' },
        extra: { eventId, vote },
      })
      return false
    }
  }, [events, eventsAdapter, refreshEvents])

  // Блок 6: «Подтвердить, что событие всё ещё актуально» — продлевает TTL.
  const confirmEventRelevant = useCallback(async (eventId: string): Promise<void> => {
    try {
      await eventsAdapter.confirmEventRelevant(eventId)
      await refreshEvents('afterConfirm')
    } catch (e) {
      Sentry.captureException(e, {
        tags: { op: 'useMapEvents.confirmEventRelevant' },
        extra: { eventId },
      })
      throw e
    }
  }, [eventsAdapter, refreshEvents])

  return { events, createEvent, voteOnEvent, confirmEventRelevant, creating }
}

export function boundsFromCenter(center: Coords, radiusKm = 5): MapBounds {
  const dLat = radiusKm / 111.32
  const dLng = radiusKm / (111.32 * Math.cos((center.lat * Math.PI) / 180))
  return {
    minLat: center.lat - dLat, maxLat: center.lat + dLat,
    minLng: center.lng - dLng, maxLng: center.lng + dLng,
  }
}
