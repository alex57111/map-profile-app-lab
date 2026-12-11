import { useEffect, useState } from "react"
import { getBrowserNetworkStatus, type BrowserNetworkStatus } from "../engines/networkStatus"

function readNetworkStatus(): BrowserNetworkStatus {
  return typeof navigator === "undefined"
    ? "unknown"
    : getBrowserNetworkStatus(navigator.onLine)
}

export function useBrowserNetworkStatus(): BrowserNetworkStatus {
  const [status, setStatus] = useState<BrowserNetworkStatus>(readNetworkStatus)

  useEffect(() => {
    const update = () => setStatus(readNetworkStatus())
    window.addEventListener("online", update)
    window.addEventListener("offline", update)
    update()
    return () => {
      window.removeEventListener("online", update)
      window.removeEventListener("offline", update)
    }
  }, [])

  return status
}
