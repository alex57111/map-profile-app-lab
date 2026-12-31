export interface GpsSourceFixDiagnosticInput {
  source: string
  accuracy: number
  timestamp: number
  timestampOrigin: 'provider' | 'received'
}

export interface GpsSourceFixDiagnostic {
  source: string
  accuracyM: number
  fixAgeMs: number
  timestampOrigin: 'provider' | 'received'
  gpsQuality: 'good' | 'poor' | 'none'
  reason?: 'future_timestamp' | 'stale_timestamp' | 'accuracy_over_5km'
}

/** Build a privacy-safe diagnostic sample; never includes coordinates. */
export function createGpsSourceFixDiagnostic(
  fix: GpsSourceFixDiagnosticInput,
  now: number,
): GpsSourceFixDiagnostic {
  const fixAgeMs = now - fix.timestamp
  const reason = fix.timestamp > now + 5_000
    ? 'future_timestamp'
    : fixAgeMs > 30_000
      ? 'stale_timestamp'
      : fix.accuracy > 5_000
        ? 'accuracy_over_5km'
        : undefined

  return {
    source: fix.source,
    accuracyM: Math.round(fix.accuracy),
    fixAgeMs: Math.max(0, fixAgeMs),
    timestampOrigin: fix.timestampOrigin,
    gpsQuality: fix.accuracy <= 50 ? 'good' : fix.accuracy <= 150 ? 'poor' : 'none',
    ...(reason ? { reason } : {}),
  }
}
