import assert from "node:assert/strict"
import {
  applyMockVoteToEvent,
  evaluateMockVote,
  MAX_VOTES_PER_WINDOW,
} from "../src/lib/adapters/mock/votePolicy.ts"

const NOW = 1_800_000_000_000
const tests: Array<[string, () => void]> = []
const t = (name: string, fn: () => void) => tests.push([name, fn])

t("admin bypasses quota and duplicate suppression", () => {
  const result = evaluateMockVote({
    isAdmin: true, vote: "no", previousVote: "no",
    recentVoteTimestamps: Array.from({ length: 25 }, (_, i) => NOW - i * 1_000), now: NOW,
  })
  assert.equal(result.status, "accepted")
  assert.equal(result.recordRateLimit, false)
})

t("regular users can vote on separate events without a global cooldown", () => {
  const result = evaluateMockVote({
    isAdmin: false, vote: "no",
    recentVoteTimestamps: [NOW - 1_000], now: NOW,
  })
  assert.equal(result.status, "accepted")
  assert.equal(result.recordRateLimit, true)
})

t("same vote returns duplicate acknowledgement without consuming quota", () => {
  const result = evaluateMockVote({
    isAdmin: false, vote: "no", previousVote: "no",
    recentVoteTimestamps: [NOW - 1_000], now: NOW,
  })
  assert.equal(result.status, "duplicate")
  assert.equal(result.recordRateLimit, false)
  assert.deepEqual(result.nextRateTimestamps, [NOW - 1_000])
})

t("regular user is blocked at 20 accepted votes in rolling 10 minutes", () => {
  const result = evaluateMockVote({
    isAdmin: false, vote: "yes",
    recentVoteTimestamps: Array.from({ length: MAX_VOTES_PER_WINDOW }, (_, i) => NOW - 60_000 - i * 1_000),
    now: NOW,
  })
  assert.equal(result.status, "too_many")
  assert.equal(result.recordRateLimit, false)
})

t("opposite vote is accepted immediately and updates the latest vote", () => {
  const result = evaluateMockVote({
    isAdmin: false, vote: "no", previousVote: "yes",
    recentVoteTimestamps: [NOW - 1_000], now: NOW,
  })
  assert.equal(result.status, "accepted")
})

t("admin 'no' immediately hides event; ordinary user needs two negative votes", () => {
  const adminEvent = { positiveVotes: 0, negativeVotes: 0, negativeStreak: 0, expiresAt: null as string | null }
  applyMockVoteToEvent(adminEvent, "no", true, NOW)
  assert.equal(adminEvent.negativeVotes, 1)
  assert.ok(Date.parse(adminEvent.expiresAt!) < NOW)

  const regularEvent = { positiveVotes: 0, negativeVotes: 0, negativeStreak: 0, expiresAt: null as string | null }
  applyMockVoteToEvent(regularEvent, "no", false, NOW)
  assert.equal(regularEvent.expiresAt, null)
  applyMockVoteToEvent(regularEvent, "no", false, NOW + 1)
  assert.ok(Date.parse(regularEvent.expiresAt!) < NOW + 1)
})

t("a 'yes' resets the negative streak; counters remain cumulative when vote changes", () => {
  const event = { positiveVotes: 0, negativeVotes: 0, negativeStreak: 1, expiresAt: null as string | null }
  applyMockVoteToEvent(event, "yes", false, NOW)
  assert.equal(event.positiveVotes, 1)
  assert.equal(event.negativeStreak, 0)
  applyMockVoteToEvent(event, "no", false, NOW + 1)
  assert.equal(event.negativeVotes, 1)
  assert.equal(event.positiveVotes, 1)
  assert.equal(event.negativeStreak, 1)
})

let failed = 0
for (const [name, fn] of tests) {
  try { fn(); console.log("ok  ", name) }
  catch (error) { failed++; console.error("FAIL", name, (error as Error).message) }
}
console.log(`${tests.length - failed}/${tests.length}`)
process.exit(failed ? 1 : 0)
