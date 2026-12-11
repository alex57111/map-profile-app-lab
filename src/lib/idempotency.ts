export type PendingRequestMap = Map<string, string>

export function getOrCreateRequestId(
  pending: PendingRequestMap,
  fingerprint: string,
  createId: () => string = createRequestId,
): string {
  const existing = pending.get(fingerprint)
  if (existing) return existing
  const requestId = createId()
  pending.set(fingerprint, requestId)
  return requestId
}

export function clearPendingRequestId(pending: PendingRequestMap, fingerprint: string, requestId: string): void {
  if (pending.get(fingerprint) === requestId) pending.delete(fingerprint)
}

export function createRequestId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") return globalThis.crypto.randomUUID()
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`
}
