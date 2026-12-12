const MIN_RETRY_DELAY_MS = 1_000
const MAX_RETRY_DELAY_MS = 5 * 60_000

export class OverpassHttpError extends Error {
  readonly status: number
  readonly retryAfterMs: number | null

  constructor(status: number, retryAfterMs: number | null) {
    super(`Overpass HTTP ${status}`)
    this.name = "OverpassHttpError"
    this.status = status
    this.retryAfterMs = retryAfterMs
  }
}

export class OsmRequestTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Overpass request timed out after ${timeoutMs} ms`)
    this.name = "OsmRequestTimeoutError"
  }
}

function parseRetryAfter(value: string | null, nowMs = Date.now()): number | null {
  if (!value?.trim()) return null
  const seconds = Number(value.trim())
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1_000
  const dateMs = Date.parse(value)
  if (!Number.isFinite(dateMs)) return null
  return Math.max(0, dateMs - nowMs)
}

function clampRetryDelay(delayMs: number): number {
  return Math.max(MIN_RETRY_DELAY_MS, Math.min(MAX_RETRY_DELAY_MS, delayMs))
}

/** Return null for permanent HTTP errors and caller-driven cancellation. */
export function getOsmRetryDelay(error: unknown, fallbackMs = 30_000): number | null {
  const fallback = clampRetryDelay(fallbackMs)
  if (error instanceof OverpassHttpError) {
    const retryable = error.status === 408 || error.status === 429 || error.status >= 500
    if (!retryable) return null
    return clampRetryDelay(error.retryAfterMs ?? fallback)
  }
  if (error instanceof Error && error.name === "AbortError") return null
  return fallback
}

/**
 * Shared Overpass response validation.
 * A non-2xx response or malformed payload is an error, never a successful empty result.
 */
export async function fetchOsmElements<T>(
  url: string,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<T[]> {
  const response = await fetcher(url, { signal })
  if (!response.ok) {
    throw new OverpassHttpError(
      response.status,
      parseRetryAfter(response.headers.get("Retry-After")),
    )
  }

  const payload: unknown = await response.json()
  if (
    typeof payload !== "object" ||
    payload === null ||
    !("elements" in payload) ||
    !Array.isArray((payload as { elements?: unknown }).elements)
  ) {
    throw new Error("Invalid Overpass response: elements must be an array")
  }

  return (payload as { elements: T[] }).elements
}
