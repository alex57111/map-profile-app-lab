
import { db, supabase } from "../../supabase"
import { Sentry } from "../../sentry"
import { recordTestLog } from "../../testLog"
import type { EventsAdapter } from "../interface"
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
    const PAGE_SIZE = 1_000
    const MAX_PAGES = 10
    // PostgREST caps each response; fetch stable pages so global refreshes do
    // not silently truncate the event set at the first 1,000 rows.
    const rows: unknown[] = []
    for (let page = 0; page < MAX_PAGES; page++) {
      const { data, error } = await db.from("road_events").select("*")
        .gte("lat", minLat).lte("lat", maxLat).gte("lng", minLng).lte("lng", maxLng)
        .or(notExpiredOrClause())
        .order("created_at", { ascending: false })
        .order("id", { ascending: true })
        .range(page * PAGE_SIZE, (page + 1) * PAGE_SIZE - 1)
      if (error) throw new Error(error.message)
      const batch = data ?? []
      rows.push(...batch)
      if (batch.length < PAGE_SIZE) return rows.map(toEvent)
    }
    Sentry.captureMessage('Event snapshot reached the 10,000 row safety limit', {
      level: 'warning',
      tags: { op: 'supabaseEvents.getEventsInBounds' },
    })
    return rows.map(toEvent)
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
  async voteOnEvent(eventId: string, vote: VoteValue): Promise<boolean> {
    // Explicit result avoids treating silent legacy RPC returns as success.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (db as any).rpc("vote_on_event_result", { p_event_id: eventId, p_vote: vote === "yes" })
    if (error) throw new Error(String(error.message))
    // A duplicate means this user already recorded the same vote. Treat it as
    // completed so a persisted alert can recover after a reload between commit
    // and local queue acknowledgement.
    if (data === "accepted" || data === "duplicate") return true
    if (data === "rate_limited" || data === "too_many" || data === "not_found") return false
    throw new Error("Unexpected vote result from backend")
  },
  async confirmEventRelevant(eventId: string): Promise<boolean> {
    // Explicit result distinguishes a real TTL extension from cooldown.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (db as any).rpc("confirm_event_relevant_result", { p_event_id: eventId })
    if (error) throw new Error(String(error.message))
    if (data === "accepted") return true
    if (data === "cooldown" || data === "not_found") return false
    throw new Error("Unexpected confirmation result from backend")
  },
  subscribeToEvents(onUpdate: (events: RoadEvent[]) => void): () => void {
    // v2.51: вместо полного рефетча таблицы на каждое изменение клиент держит Map строк и применяет к ней
    // realtime-изменения (eventsMerge.ts, тесты scripts/eventsMerge.test.ts). Полная загрузка — при старте,
    // после обрыва канала, при возврате на экран и раз в 5 минут (страховка). Набор событий по-прежнему
    // глобальный (маршрут и оповещения впереди используют события вне экрана) — фильтра по bounds нет.
    const PAGE = 1000          // PostgREST по умолчанию отдаёт максимум 1000 строк — грузим страницами
    const MAX_PAGES = 10
    const RESYNC_MS = 2 * 60_000
    const PURGE_MS = 60_000
    const VISIBLE_RESYNC_MIN_MS = 30_000
    let rows = new Map<string, EventRow>()
    let disposed = false
    let fetching = false
    let buffer: RtPayload[] = []   // изменения, пришедшие во время загрузки — применим поверх свежего снимка
    let broken = false
    let hasSubscribed = false
    let resyncPending = false
    let pendingReason = "queuedResync"
    let lastSync = 0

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
      if (disposed) return
      if (fetching) { resyncPending = true; pendingReason = op; return }
      fetching = true
      buffer = []
      lastSync = Date.now()
      try {
        const fresh = await fetchAll(op)
        if (disposed || !fresh) return
        const now = Date.now()
        for (const p of buffer) applyChange(fresh, p, now)
        rows = fresh
        emit()
      } finally {
        fetching = false
        buffer = []
        if (resyncPending && !disposed) {
          const nextOp = pendingReason
          resyncPending = false
          void resync(nextOp)
        }
      }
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
        recordTestLog({ category: "business", action: "events_realtime_status", details: { status } })
        if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          broken = true
          Sentry.captureException(err ?? new Error(`road_events channel status: ${status}`), {
            tags: { op: 'subscribeToEvents.channel', status },
          })
        } else if (status === "CLOSED") {
          broken = true
        } else if (status === "SUBSCRIBED") {
          // Всегда делаем snapshot после первого SUBSCRIBED и после каждого
          // reconnect: initial HTTP snapshot мог завершиться до подключения WS.
          const needsResync = !hasSubscribed || broken
          hasSubscribed = true
          broken = false
          if (needsResync) void resync("subscribedSnapshot")
        }
      })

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
