import * as Sentry from "@sentry/react"

const COORD_KEY_RE = /(^|_)(lat|lng|latitude|longitude)($|_)/i

function roundCoordsDeep(value: unknown, depth = 0): unknown {
  if (depth > 4 || value === null || value === undefined) return value
  if (Array.isArray(value)) return value.map((v) => roundCoordsDeep(v, depth + 1))
  if (typeof value === "object") {
    const out: Record<string, unknown> = {}
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (typeof val === "number" && COORD_KEY_RE.test(key)) {
        out[key] = Math.round(val * 100) / 100
      } else {
        out[key] = roundCoordsDeep(val, depth + 1)
      }
    }
    return out
  }
  return value
}

/** Единая точка инициализации Sentry до рендера приложения. */
export function initSentry(): void {
  const dsn = import.meta.env.VITE_SENTRY_DSN as string | undefined
  const isStaging = import.meta.env.VITE_STAGING === "true"
  const isProd = import.meta.env.MODE === "production" && !isStaging

  if (isProd && !dsn) {
    console.error(
      "[Sentry] VITE_SENTRY_DSN отсутствует в production-сборке — мониторинг ошибок выключен."
    )
  }

  Sentry.init({
    dsn,
    environment: isStaging ? "staging" : import.meta.env.MODE,
    enabled: !!dsn,
    sendDefaultPii: false,
    tracesSampleRate: 0.2,
    sampleRate: 1.0,
    beforeSend(event) {
      if (event.extra) event.extra = roundCoordsDeep(event.extra) as typeof event.extra
      if (event.contexts) event.contexts = roundCoordsDeep(event.contexts) as typeof event.contexts
      return event
    },
  })
}

export { Sentry }
