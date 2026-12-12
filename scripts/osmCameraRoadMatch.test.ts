import assert from "node:assert/strict"
import {
  isDrivableOsmHighway,
  matchOsmCameraToRoad,
  parseOsmRoadWays,
  type OsmRoadWay,
} from "../src/engines/osmCameraRoadMatch.ts"
import { parseOsmCameraResponse } from "../src/engines/osmCameraStages.ts"

const camera = { lat: 52, lng: 5 }
const road = (overrides: Partial<OsmRoadWay> = {}): OsmRoadWay => ({
  id: "100",
  highway: "primary",
  geometry: [
    { lat: 52, lng: 4.999 },
    { lat: 52, lng: 5.001 },
  ],
  name: "Main Road",
  ref: "N1",
  ...overrides,
})

assert.equal(matchOsmCameraToRoad(camera, [road()])?.wayId, "100")
assert.equal(matchOsmCameraToRoad(camera, [road()])?.distanceM, 0)

const nearby = road({
  id: "101",
  geometry: [
    { lat: 52.0001, lng: 4.999 },
    { lat: 52.0001, lng: 5.001 },
  ],
})
assert.ok((matchOsmCameraToRoad(camera, [nearby])?.distanceM ?? Infinity) > 10)
assert.ok((matchOsmCameraToRoad(camera, [nearby])?.distanceM ?? Infinity) < 12)

const tooFar = road({
  id: "102",
  geometry: [
    { lat: 52.0005, lng: 4.999 },
    { lat: 52.0005, lng: 5.001 },
  ],
})
assert.equal(matchOsmCameraToRoad(camera, [tooFar]), null)

const parallelNear = road({
  id: "103",
  geometry: [
    { lat: 52.00005, lng: 4.999 },
    { lat: 52.00005, lng: 5.001 },
  ],
  ref: "N1",
})
assert.equal(matchOsmCameraToRoad(camera, [road(), parallelNear]), null)

const clearlyNearest = road({
  id: "104",
  geometry: [
    { lat: 52.0002, lng: 4.999 },
    { lat: 52.0002, lng: 5.001 },
  ],
  ref: "N2",
})
assert.equal(matchOsmCameraToRoad(camera, [road(), clearlyNearest])?.wayId, "100")

const connectedA = road({
  id: "105",
  geometry: [
    { lat: 52, lng: 4.999 },
    { lat: 52, lng: 5 },
  ],
})
const connectedB = road({
  id: "108",
  geometry: [
    { lat: 52, lng: 5 },
    { lat: 52, lng: 5.001 },
  ],
})
assert.equal(matchOsmCameraToRoad(camera, [connectedA, connectedB])?.wayId, "105")

const eastbound = road({
  id: "106",
  oneway: "yes",
  geometry: [
    { lat: 52, lng: 4.999 },
    { lat: 52, lng: 5.001 },
  ],
  ref: "N3",
})
const northbound = road({
  id: "107",
  oneway: "yes",
  geometry: [
    { lat: 51.999, lng: 5 },
    { lat: 52.001, lng: 5 },
  ],
  ref: "N4",
})
assert.equal(matchOsmCameraToRoad({ ...camera, direction: 90 }, [eastbound, northbound])?.wayId, "106")

const ambiguousTwoWay = road({
  id: "109",
  ref: "N5",
  oneway: undefined,
  geometry: [
    { lat: 51.999, lng: 5 },
    { lat: 52.001, lng: 5 },
  ],
})
assert.equal(matchOsmCameraToRoad({ ...camera, direction: 90 }, [eastbound, ambiguousTwoWay]), null)

assert.equal(isDrivableOsmHighway("primary"), true)
assert.equal(isDrivableOsmHighway("footway"), false)
assert.deepEqual(parseOsmRoadWays([
  { type: "way", id: 1, tags: { highway: "footway" }, geometry: [{ lat: 52, lon: 5 }, { lat: 52, lon: 5.001 }] },
  { type: "way", id: 2, tags: { highway: "primary", name: "A1" }, geometry: [{ lat: 52, lon: 5 }, { lat: 52, lon: 5.001 }] },
]).map((item) => item.id), ["2"])

const parsed = parseOsmCameraResponse({
  elements: [
    { type: "node", id: 42, lat: 52, lon: 5, tags: { highway: "speed_camera", maxspeed: "50" } },
    { type: "way", id: 100, tags: { highway: "primary", name: "Main Road", ref: "N1" }, geometry: [
      { lat: 52, lon: 4.999 },
      { lat: 52, lon: 5.001 },
    ] },
  ],
})
assert.equal(parsed.length, 1)
assert.equal(parsed[0].roadMatch?.wayId, "100")
assert.equal(parsed[0].roadMatch?.ref, "N1")
assert.equal(parsed[0].roadMatch?.distanceM, 0)

console.log("osmCameraRoadMatch: distance, ambiguity, direction, parsing and camera association passed")
