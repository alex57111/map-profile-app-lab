import assert from "node:assert/strict"
import { getBrowserNetworkStatus } from "../src/engines/networkStatus.ts"

assert.equal(getBrowserNetworkStatus(true), "online")
assert.equal(getBrowserNetworkStatus(false), "offline")
assert.equal(getBrowserNetworkStatus(undefined), "unknown")

console.log("3/3 browser network status tests passed")
