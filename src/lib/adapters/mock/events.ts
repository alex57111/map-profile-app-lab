
import type { EventsAdapter } from "../interface"
import type { RoadEvent, CreateEventPayload, VoteValue } from "../../../types/event"
import { EVENT_TYPE_CONFIG } from "../../../types/event"
import { mockAuthAdapter } from "./auth"
import { applyMockVoteToEvent, evaluateMockVote } from "./votePolicy"

// Блок 6: negativeStreak — внутреннее поле мок-адаптера (аналог
// road_events.negative_streak в SQL), в публичный RoadEvent-тип не входит.
type MockRoadEvent = RoadEvent & { negativeStreak?: number }

const eventsStore: MockRoadEvent[] = [
  {
    id: "mock-ev-1", authorId: "mock-user-3", type: "camera",
    lat: 55.762, lng: 37.625, description: null,
    positiveVotes: 4, negativeVotes: 1,
    // camera теперь "стационарная" (Блок 6) — не истекает.
    expiresAt: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    // Без heading — алерт всем (обратная совместимость)
  },
  {
    id: "mock-ev-2", authorId: "mock-user-4", type: "police",
    lat: 55.748, lng: 37.612, description: "Пост ДПС",
    positiveVotes: 2, negativeVotes: 0,
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    heading: 90, // направленное — только для едущих на восток ±45°
  },
  {
    id: "mock-ev-3", authorId: "mock-user-5", type: "speed_zone",
    lat: 55.755, lng: 37.620, description: "Средняя скорость 2 км",
    positiveVotes: 0, negativeVotes: 0,
    expiresAt: new Date(Date.now() + 360 * 60_000).toISOString(),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    // TODO: endLat/endLng = точка в ~2км по направлению 90°
    endLat: 55.755, endLng: 37.648,
    zoneLimitKmh: 60,
  },
]

const votesStore = new Map<string, Map<string, VoteValue>>()
// SQL vote_rate_log parity: rolling 10-minute window, shared across all events per user.
const voteRateLog = new Map<string, number[]>()
const confirmTimestamps = new Map<string, Map<string, number>>()
const subscribers: Array<(events: RoadEvent[]) => void> = []

function activeEvents(): RoadEvent[] {
  const now = Date.now()
  // expiresAt === null → никогда не истекает (camera / camera_stationary).
  return eventsStore.filter((e) => e.expiresAt === null || new Date(e.expiresAt).getTime() > now)
}

function notifySubscribers(): void {
  subscribers.forEach((fn) => fn(activeEvents()))
}

function delay(ms: number): Promise<void> {
  return new Promise((res) => setTimeout(res, ms))
}

export const mockEventsAdapter: EventsAdapter = {
  async getEventsInBounds(minLat, maxLat, minLng, maxLng): Promise<RoadEvent[]> {
    await delay(150)
    return activeEvents().filter(
      (e) => e.lat >= minLat && e.lat <= maxLat && e.lng >= minLng && e.lng <= maxLng
    )
  },

  async createEvent(payload: CreateEventPayload): Promise<RoadEvent> {
    await delay(250)
    const cfg = EVENT_TYPE_CONFIG[payload.type]
    const stored = localStorage.getItem("mock_user_profile")
    const user = stored ? JSON.parse(stored) : { id: "anon" }

    const now = new Date().toISOString()
    const event: MockRoadEvent = {
      id: `ev_${Date.now()}`,
      authorId: user.id,
      type: payload.type,
      lat: payload.lat,
      lng: payload.lng,
      description: payload.description ?? null,
      positiveVotes: 0,
      negativeVotes: 0,
      // Блок 6: ttlMins === null → событие не истекает (camera).
      expiresAt: cfg.ttlMins === null ? null : new Date(Date.now() + cfg.ttlMins * 60_000).toISOString(),
      createdAt: now,
      updatedAt: now,
      negativeStreak: 0,
      // Опциональные поля из ТЗ №2
      ...(payload.heading !== undefined && { heading: payload.heading }),
      ...(payload.endLat !== undefined && { endLat: payload.endLat }),
      ...(payload.endLng !== undefined && { endLng: payload.endLng }),
      ...(payload.zoneLimitKmh !== undefined && { zoneLimitKmh: payload.zoneLimitKmh }),
    }

    eventsStore.push(event)
    notifySubscribers()
    return event
  },

  async voteOnEvent(eventId: string, vote: VoteValue): Promise<boolean> {
    await delay(150)
    const stored = localStorage.getItem("mock_user_profile")
    const userId = stored ? JSON.parse(stored).id : "anon"
    const isAdmin = await mockAuthAdapter.isAdmin()

    if (!votesStore.has(userId)) votesStore.set(userId, new Map())
    const userVotes = votesStore.get(userId)!
    const now = Date.now()
    const decision = evaluateMockVote({
      isAdmin,
      vote,
      previousVote: userVotes.get(eventId),
      recentVoteTimestamps: voteRateLog.get(userId) ?? [],
      now,
    })

    if (decision.recordRateLimit) voteRateLog.set(userId, decision.nextRateTimestamps)
    if (decision.status === "rate_limited" || decision.status === "duplicate") return false
    if (decision.status === "too_many") {
      throw new Error("Too many votes, try again later")
    }

    // SQL upserts the latest vote, but counters are cumulative: changing a vote
    // does not decrement the previous counter.
    userVotes.set(eventId, vote)
    const ev = eventsStore.find((e) => e.id === eventId)
    if (!ev) return false

    applyMockVoteToEvent(ev, vote, isAdmin, now)
    notifySubscribers()
    return true
  },

  async confirmEventRelevant(eventId: string): Promise<boolean> {
    await delay(150)
    const ev = eventsStore.find((e) => e.id === eventId)
    if (!ev) return false

    const stored = localStorage.getItem("mock_user_profile")
    const userId = stored ? JSON.parse(stored).id : "anon"
    const isAdmin = await mockAuthAdapter.isAdmin()
    const now = Date.now()
    let userConfirms = confirmTimestamps.get(userId)
    if (!userConfirms) {
      userConfirms = new Map()
      confirmTimestamps.set(userId, userConfirms)
    }
    const lastConfirmedAt = userConfirms.get(eventId)
    if (!isAdmin && lastConfirmedAt !== undefined && now - lastConfirmedAt < 10 * 60_000) {
      return false
    }

    const cfg = EVENT_TYPE_CONFIG[ev.type]
    ev.expiresAt = cfg.ttlMins === null ? null : new Date(now + cfg.ttlMins * 60_000).toISOString()
    ev.updatedAt = new Date(now).toISOString()
    ev.negativeStreak = 0
    userConfirms.set(eventId, now)
    notifySubscribers()
    return true
  },

  subscribeToEvents(onUpdate: (events: RoadEvent[]) => void): () => void {
    subscribers.push(onUpdate)
    onUpdate(activeEvents())
    return () => {
      const idx = subscribers.indexOf(onUpdate)
      if (idx !== -1) subscribers.splice(idx, 1)
    }
  },
}
