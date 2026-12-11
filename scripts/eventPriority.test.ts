import assert from "node:assert/strict"
import { sortEventPriority } from "../src/lib/eventPriority.ts"
import type { RoadEvent } from "../src/types/event.ts"

const event = (id: string, independentConfirmations = 0, lastIndependentConfirmedAt?: string): RoadEvent => ({
  id, authorId: "author", type: "police", lat: 0, lng: 0, description: null,
  positiveVotes: 0, negativeVotes: 0, expiresAt: null, createdAt: "2026-01-01T00:00:00Z",
  independentConfirmations, lastIndependentConfirmedAt,
})
const sorted = sortEventPriority([
  { event: event("near-unconfirmed"), distanceM: 50 },
  { event: event("older-confirmed", 2, "2026-01-01T10:00:00Z"), distanceM: 300 },
  { event: event("newer-confirmed", 2, "2026-01-01T11:00:00Z"), distanceM: 500 },
  { event: event("far-unconfirmed"), distanceM: 900 },
])
assert.deepEqual(sorted.map(x => x.event.id), [
  "newer-confirmed", "older-confirmed", "near-unconfirmed", "far-unconfirmed",
])
console.log("1/1 event priority tests passed")
