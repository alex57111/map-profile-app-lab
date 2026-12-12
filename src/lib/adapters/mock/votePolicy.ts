import type { VoteValue } from "../../../types/event"

export const VOTE_WINDOW_MS = 10 * 60_000
export const VOTE_COOLDOWN_MS = 30_000
export const MAX_VOTES_PER_WINDOW = 20

export type MockVoteStatus = "accepted" | "rate_limited" | "duplicate" | "too_many"

export interface MockVoteDecision {
  status: MockVoteStatus
  recordRateLimit: boolean
  nextRateTimestamps: number[]
}

interface EvaluateMockVoteInput {
  isAdmin: boolean
  vote: VoteValue
  previousVote?: VoteValue
  recentVoteTimestamps: number[]
  now: number
}

/** Mirrors migration 0012_vote_silent_30s.sql for the local-only adapter. */
export function evaluateMockVote(input: EvaluateMockVoteInput): MockVoteDecision {
  const { isAdmin, vote, previousVote, now } = input
  if (isAdmin) {
    return { status: "accepted", recordRateLimit: false, nextRateTimestamps: input.recentVoteTimestamps }
  }

  const recent = input.recentVoteTimestamps.filter((time) => time > now - VOTE_WINDOW_MS)
  if (recent.some((time) => time > now - VOTE_COOLDOWN_MS)) {
    return { status: "rate_limited", recordRateLimit: false, nextRateTimestamps: recent }
  }
  if (recent.length >= MAX_VOTES_PER_WINDOW) {
    return { status: "too_many", recordRateLimit: false, nextRateTimestamps: recent }
  }

  // SQL records the attempt before checking whether it duplicates the current vote.
  const nextRateTimestamps = [...recent, now]
  if (previousVote === vote) {
    return { status: "duplicate", recordRateLimit: true, nextRateTimestamps }
  }
  return { status: "accepted", recordRateLimit: true, nextRateTimestamps }
}

export interface MockVotableEvent {
  positiveVotes: number
  negativeVotes: number
  negativeStreak?: number
  expiresAt: string | null
}

/** Applies the cumulative counters and hide threshold used by SQL migration 0012. */
export function applyMockVoteToEvent(
  event: MockVotableEvent,
  vote: VoteValue,
  isAdmin: boolean,
  now: number,
): void {
  if (vote === "yes") {
    event.positiveVotes++
    event.negativeStreak = 0
    return
  }

  event.negativeVotes++
  event.negativeStreak = (event.negativeStreak ?? 0) + 1
  if (isAdmin || event.negativeStreak >= 2) {
    event.expiresAt = new Date(now - 60_000).toISOString()
  }
}
