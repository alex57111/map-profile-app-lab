import assert from "node:assert/strict"
import { retainAlertsForSnapshot } from "../src/engines/eventAlertQueue.ts"

const pending = [
  { event: { id: "still-active" }, distanceM: 120 },
  { event: { id: "outside-five-km" }, distanceM: 5_200 },
  { event: { id: "deleted" }, distanceM: 800 },
]
const authoritativeIds = new Set(["still-active", "outside-five-km"])

const retained = retainAlertsForSnapshot(pending, authoritativeIds)
assert.deepEqual(retained.map((item) => item.event.id), ["still-active", "outside-five-km"])
assert.equal(retained[1]?.distanceM, 5_200)
assert.equal(retainAlertsForSnapshot(pending, new Set()).length, 0)

console.log("ok  pending ahead alert remains queued after leaving 5 km")
console.log("ok  deleted event is removed by authoritative snapshot")
console.log("ok  empty authoritative snapshot clears the queue")
