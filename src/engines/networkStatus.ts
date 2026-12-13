export type BrowserNetworkStatus = "online" | "offline" | "unknown"

// navigator.onLine is only a browser network hint, not a server health check.
export function getBrowserNetworkStatus(isOnline: boolean | undefined): BrowserNetworkStatus {
  if (typeof isOnline !== "boolean") return "unknown"
  return isOnline ? "online" : "offline"
}
