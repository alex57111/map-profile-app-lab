
import { db, supabase } from "../../supabase"
import { Sentry } from "../../sentry"
import type { EventsAdapter, EventsSyncStatus } from "../interface"
import type { RoadEvent, CreateEventPayload, VoteValue } from "../../../types/event"
import { applyChange, purgeExpired, type EventRow, type RtPayload } from "../../eventsMerge"

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toEvent(row: any): RoadEvent {
  return {
    id: row.id, authorId: row.author_id, type: row.type,
    lat: row.lat, lng: row.lng, description: row.description,
    positiveVotes: row.positive_votes, negativeVotes: row.negative_votes,
    expiresAt: row.expires_at, createdAt: row.created_at,
    // Блок 6: updated_at из БД (обновляется при создании и подтверждении
    // актуальности, не при голосовании — см. supabase/schema.sql).
    ...(row.updated_at !== null && row.updated_at !== undefined && { updatedAt: row.updated_at }),
    // Расхождение Блока 2 (см. AGENT_LOG.md) — теперь мапится из строки БД
    ...(row.heading !== null && row.heading !== undefined && { heading: row.heading }),
    ...(row.end_lat !== null && row.end_lat !== undefined && { endLat: row.end_lat }),
    ...(row.end_lng !== null && row.end_lng !== undefined && { endLng: row.end_lng }),
    ...(row.zone_limit_kmh !== null && row.zone_limit_kmh !== undefined && { zoneLimitKmh: row.zone_limit_kmh }),
  }
}

// Блок 6: expires_at теперь nullable (NULL = не истекает, camera). Простой
// .gt("expires_at", now) молча исключает NULL-строки (NULL > x → NULL →
// false в WHERE) — нужен явный .or() с обеими ветками во всех местах,
// где раньше был .gt().
function notExpiredOrClause(): string {
  return `expires_at.is.null,expires_at.gt.${new Date().toISOString()}`
}

export const supabaseEventsAdapter: EventsAdapter = {
  async getEventsInBounds(minLat, maxLat, minLng, maxLng): Promise<RoadEvent[]> {
    const { data } = await db.from("road_events").select("*")
      .gte("lat", minLat).lte("lat", maxLat).gte("lng", minLng).lte("lng", maxLng)
      .or(notExpiredOrClause()).order("created_at", { ascending: false }).limit(200)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return ((data ?? []) as any[]).map(toEvent)
  },
  async createEvent(payload: CreateEventPayload): Promise<RoadEvent> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (db as any).rpc("create_road_event", {
      p_type: payload.type, p_lat: payload.lat, p_lng: payload.lng, p_description: payload.description ?? null,
      p_heading: payload.heading ?? null, p_end_lat: payload.endLat ?? null,
      p_end_lng: payload.endLng ?? null, p_zone_limit_kmh: payload.zoneLimitKmh ?? null,
    })
    if (error || !data) throw new Error(String(error?.message ?? "Create event failed"))
    return toEvent(data)
  },
  async voteOnEvent(eventId: string, vote: VoteValue): Promise<void> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { error } = await (db as any).rpc("vote_on_event", { p_event_id: eventId, p_vote: vote === "yes" })
    if (error) throw new Error(String(error.message))
  },
  async confirmEventRelevant(eventId: string): Promise<void> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { error } = await (db as any).rpc("confirm_event_relevant", { p_event_id: eventId })
    if (error) throw new Error(String(error.message))
  },
  subscribeToEvents(onUpdate: (events: RoadEvent[]) => void, onStatus?: (status: EventsSyncStatus) => void): () => void {
    // v2.51: вместо полного рефетча таблицы на каждое изменение клиент держит Map строк и применяет к ней
    // realtime-изменения (eventsMerge.ts, тесты scripts/eventsMerge.test.ts). Полная загрузка — при старте,
    // после обрыва канала, при возврате на экран и раз в 5 минут (страховка). Набор событий по-прежнему
    // глобальный (маршрут и оповещения впереди используют события вне экрана) — фильтра по bounds нет.
    const PAGE = 1000          // PostgREST по умолчанию отдаёт максимум 1000 строк — грузим страницами
    const MAX_PAGES = 10
    const RESYNC_MS = 5 * 60_000
    const PURGE_MS = 60_000
    const VISIBLE_RESYNC_MIN_MS = 30_000
    let rows = new Map<string, EventRow>()
    let disposed = false
    let fetching = false
    let buffer: RtPayload[] = []   // изменения, пришедшие во время загрузки — применим поверх свежего снимка
    let broken = false
    let lastSync = 0
    let hasSnapshot = false
    let lastSuccessAt: number | undefined
    let channelState: EventsSyncStatus["channelState"] = "connecting"

    const reportStatus = (syncState: EventsSyncStatus["syncState"]) => {
      if (!disposed) onStatus?.({ syncState, channelState, hasData: hasSnapshot, lastSuccessAt })
    }
    const emit = () => { if (!disposed) onUpdate(Array.from(rows.values()).map(toEvent)) }

    async function fetchAll(op: string): Promise<Map<string, EventRow> | null> {
      const out = new Map<string, EventRow>()
      for (let page = 0; page < MAX_PAGES; page++) {
        const { data, error } = await db.from("road_events").select("*").or(notExpiredOrClause())
          .order("created_at", { ascending: false }).order("id")
          .range(page * PAGE, (page + 1) * PAGE - 1)
        if (error) {
          Sentry.captureException(new Error(error.message), { tags: { op: `subscribeToEvents.${op}` } })
          return null // при ошибке карта НЕ очищается — остаётся прежний набор
        }
        const list = (data ?? []) as EventRow[]
        for (const r of list) out.set(String(r.id), r)
        if (list.length < PAGE) break
      }
      return out
    }

    async function resync(op: string): Promise<void> {
      if (disposed || fetching) return
      fetching = true
      buffer = []
      lastSync = Date.now()
      reportStatus("loading")
      try {
        let fresh: Map<string, EventRow> | null
        try {
          fresh = await fetchAll(op)
        } catch (e) {
          if (!disposed) {
            Sentry.captureException(e, { tags: { op: `subscribeToEvents.${op}` } })
            reportStatus("error")
          }
          return
        }
        if (disposed) return
        if (!fresh) {
          reportStatus("error")
          return
        }
        const now = Date.now()
        for (const p of buffer) applyChange(fresh, p, now)
        rows = fresh
        hasSnapshot = true
        lastSuccessAt = now
        emit()
        reportStatus("ready")
      } finally { fetching = false; buffer = [] }
    }

    const channel = supabase.channel("public:road_events")
      .on("postgres_changes", { event: "*", schema: "public", table: "road_events" },
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (payload: any) => {
          const p: RtPayload = { eventType: payload.eventType, new: payload.new, old: payload.old }
          if (fetching) { buffer.push(p); return }
          if (applyChange(rows, p, Date.now())) emit()
        })
      .subscribe((status, err) => {
        // Ошибки самого realtime-канала (CHANNEL_ERROR/TIMED_OUT) не ловятся
        // обычным try/catch вокруг подписки — нужен колбэк .subscribe().
        if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          broken = true
          channelState = "error"
          reportStatus(hasSnapshot ? "ready" : "error")
          Sentry.captureException(err ?? new Error(`road_events channel status: ${status}`), {
            tags: { op: 'subscribeToEvents.channel', status },
          })
        } else if (status === "CLOSED") {
          broken = true
          channelState = "closed"
          reportStatus(hasSnapshot ? "ready" : "error")
        } else if (status === "SUBSCRIBED") {
          channelState = "subscribed"
          reportStatus(hasSnapshot ? "ready" : "loading")
          if (broken) {
            broken = false
            void resync("reconnectFetch")
          } // пока канал был оборван, изменения могли пройти мимо
        }
      })

    reportStatus("loading")
    void resync("initialFetch")
    const resyncTimer = setInterval(() => void resync("periodicFetch"), RESYNC_MS)
    const purgeTimer = setInterval(() => { if (!fetching && purgeExpired(rows, Date.now())) emit() }, PURGE_MS)
    const onVisible = () => {
      if (document.visibilityState === "visible" && Date.now() - lastSync > VISIBLE_RESYNC_MIN_MS) void resync("visibleFetch")
    }
    document.addEventListener("visibilitychange", onVisible)

    return () => {
      disposed = true
      clearInterval(resyncTimer); clearInterval(purgeTimer)
      document.removeEventListener("visibilitychange", onVisible)
      void supabase.removeChannel(channel)
    }
  },
}
