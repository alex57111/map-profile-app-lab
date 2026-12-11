import assert from "node:assert/strict"
import { clearPendingRequestId, getOrCreateRequestId } from "../src/lib/idempotency.ts"

const pending = new Map<string, string>()
let generated = 0
const createId = () => `request-${++generated}`
const first = getOrCreateRequestId(pending, "same-payload", createId)
assert.equal(first, "request-1")
assert.equal(getOrCreateRequestId(pending, "same-payload", createId), first)
assert.equal(generated, 1)
assert.equal(getOrCreateRequestId(pending, "different-payload", createId), "request-2")
clearPendingRequestId(pending, "same-payload", "stale-id")
assert.equal(pending.get("same-payload"), first)
clearPendingRequestId(pending, "same-payload", first)
assert.equal(pending.has("same-payload"), false)
assert.equal(getOrCreateRequestId(pending, "same-payload", createId), "request-3")
console.log("5/5 idempotency tests passed")
