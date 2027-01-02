export function retainAlertsForSnapshot<T extends { event: { id: string } }>(
  alerts: T[],
  authoritativeEventIds: ReadonlySet<string>,
): T[] {
  return alerts.filter((alert) => authoritativeEventIds.has(alert.event.id))
}
