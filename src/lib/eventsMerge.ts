// Чистая логика слияния событий из realtime (без сети и React) — покрыта scripts/eventsMerge.test.ts.
// Вместо полного рефетча всей таблицы на каждое изменение клиент держит Map строк и применяет к ней изменения.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type EventRow = Record<string, any>
export interface RtPayload {
  eventType: 'INSERT' | 'UPDATE' | 'DELETE'
  new?: EventRow | null
  old?: EventRow | null
}

/** Convert Supabase Broadcast Changes payloads to the existing in-memory merge contract. */
export function fromBroadcastPayload(payload: unknown): RtPayload | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null
  const data = payload as Record<string, unknown>
  const eventType = data.operation
  if (eventType !== 'INSERT' && eventType !== 'UPDATE' && eventType !== 'DELETE') return null
  const asRow = (value: unknown): EventRow | null =>
    value && typeof value === 'object' && !Array.isArray(value) ? value as EventRow : null
  const newRow = asRow(data.record)
  const oldRow = asRow(data.old_record)
  if ((eventType === 'INSERT' || eventType === 'UPDATE') && (newRow?.id === undefined || newRow.id === null)) return null
  if (eventType === 'DELETE' && (oldRow?.id === undefined || oldRow.id === null)) return null
  return { eventType, new: newRow, old: oldRow }
}

/** Строка «живая»: expires_at пустой (не истекает) или в будущем — то же условие, что в SQL-фильтре notExpiredOrClause. */
export function isActiveRow(row: EventRow, nowMs: number): boolean {
  const e = row.expires_at
  if (e === null || e === undefined) return true
  const t = Date.parse(String(e))
  return Number.isFinite(t) && t > nowMs
}

/** Применяет одно realtime-изменение к Map (по id). Возвращает true, если Map изменилась. */
export function applyChange(rows: Map<string, EventRow>, p: RtPayload, nowMs: number): boolean {
  if (p.eventType === 'DELETE') {
    const id = p.old?.id
    return id !== undefined && id !== null ? rows.delete(String(id)) : false
  }
  const row = p.new
  if (!row || row.id === undefined || row.id === null) return false
  const id = String(row.id)
  if (!isActiveRow(row, nowMs)) return rows.delete(id) // истёкшее/скрытое голосом — убираем
  rows.set(id, row)
  return true
}

/** Убирает из Map истёкшие строки. Возвращает true, если что-то убрано. */
export function purgeExpired(rows: Map<string, EventRow>, nowMs: number): boolean {
  let changed = false
  for (const [id, row] of rows) {
    if (!isActiveRow(row, nowMs)) { rows.delete(id); changed = true }
  }
  return changed
}
