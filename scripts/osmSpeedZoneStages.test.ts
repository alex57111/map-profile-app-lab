import assert from "node:assert/strict"
import {
  buildOsmSpeedZoneStageQuery,
  mergeOsmSpeedZones,
  filterOsmSpeedZonesWithinRadius,
  parseOsmSpeedZoneResponse,
} from "../src/engines/osmSpeedZoneStages.ts"

const tests: Array<[string, () => void]> = []
const t = (name: string, run: () => void) => tests.push([name, run])

t("первый этап зон загружает круг 1 км с геометрией участников", () => {
  const query = buildOsmSpeedZoneStageQuery(52.1, 5.1, 1)
  assert.match(query, /around:1000,52\.1,5\.1/)
  assert.match(query, /out body;\n>;\nout geom qt;/)
})

t("следующий этап зон запрашивает внешнее кольцо 1–5 км", () => {
  const query = buildOsmSpeedZoneStageQuery(52.1, 5.1, 5, 1)
  assert.match(query, /around:5000,52\.1,5\.1/)
  assert.match(query, /around:1000,52\.1,5\.1/)
  assert.match(query, /\(\.outer; - \.inner;\);/)
})

t("некорректный центр и радиусы этапа отклоняются", () => {
  assert.throws(() => buildOsmSpeedZoneStageQuery(91, 5, 1), RangeError)
  assert.throws(() => buildOsmSpeedZoneStageQuery(52, 5, 5, 5), RangeError)
  assert.throws(() => buildOsmSpeedZoneStageQuery(52, 5, 51, 49), RangeError)
})

t("ошибочная структура ответа не становится пустым набором зон", () => {
  assert.throws(() => parseOsmSpeedZoneResponse({}), /elements array/)
  assert.deepEqual(parseOsmSpeedZoneResponse({ elements: [] }), [])
})

t("зона средней скорости разбирается по from/to и сохраняет лимит", () => {
  const result = parseOsmSpeedZoneResponse({
    elements: [
      { type: "relation", id: 100, tags: { enforcement: "average_speed", maxspeed: "90" }, members: [
        { type: "node", ref: 1, role: "from" },
        { type: "node", ref: 2, role: "to" },
      ] },
      { type: "node", id: 1, lat: 52.1, lon: 5.1 },
      { type: "node", id: 2, lat: 52.2, lon: 5.2 },
    ],
  })
  assert.equal(result.length, 1)
  assert.equal(result[0].id, "osm-zone-100")
  assert.equal(result[0].type, "speed_zone")
  assert.equal(result[0].lat, 52.1)
  assert.equal(result[0].lng, 5.1)
  assert.equal(result[0].endLat, 52.2)
  assert.equal(result[0].endLng, 5.2)
  assert.equal(result[0].zoneLimitKmh, 90)
})

t("объединение колец сохраняет зону, если её начало вне радиуса, а конец внутри", () => {
  const longZone = {
    id: "osm-zone-long",
    authorId: "osm",
    type: "speed_zone" as const,
    lat: 52.9,
    lng: 5.1,
    description: "OSM",
    positiveVotes: 0,
    negativeVotes: 0,
    expiresAt: "2027-01-01T00:00:00.000Z",
    createdAt: "2026-12-06T00:00:00.000Z",
    endLat: 52.1,
    endLng: 5.1,
    zoneLimitKmh: 90,
  }
  const merged = mergeOsmSpeedZones([], [longZone])
  assert.equal(merged.length, 1)
  assert.equal(merged[0].id, "osm-zone-long")
})

t("фильтр сохраняет длинную зону, пересекающую радиус, даже если оба конца снаружи", () => {
  const crossing = {
    id: "osm-zone-crossing",
    authorId: "osm",
    type: "speed_zone" as const,
    lat: 52.9,
    lng: 5.1,
    description: "OSM",
    positiveVotes: 0,
    negativeVotes: 0,
    expiresAt: "2027-01-01T00:00:00.000Z",
    createdAt: "2026-12-06T00:00:00.000Z",
    endLat: 51.3,
    endLng: 5.1,
    zoneLimitKmh: 90,
  }
  const center = { lat: 52.1, lng: 5.1 }
  assert.equal(filterOsmSpeedZonesWithinRadius([crossing], center, 50_000).length, 1)
})

t("фильтр удаляет зоны, полностью оставшиеся позади за пределами радиуса", () => {
  const stale = {
    id: "osm-zone-stale",
    authorId: "osm",
    type: "speed_zone" as const,
    lat: 51.2,
    lng: 5.1,
    description: "OSM",
    positiveVotes: 0,
    negativeVotes: 0,
    expiresAt: "2027-01-01T00:00:00.000Z",
    createdAt: "2026-12-06T00:00:00.000Z",
    endLat: 51.3,
    endLng: 5.1,
    zoneLimitKmh: 90,
  }
  assert.deepEqual(
    filterOsmSpeedZonesWithinRadius([stale], { lat: 52.1, lng: 5.1 }, 50_000),
    [],
  )
})

t("объединение колец удаляет дубликаты по ID", () => {
  const zone = {
    id: "osm-zone-1",
    authorId: "osm",
    type: "speed_zone" as const,
    lat: 52.1,
    lng: 5.1,
    description: "OSM",
    positiveVotes: 0,
    negativeVotes: 0,
    expiresAt: "2027-01-01T00:00:00.000Z",
    createdAt: "2026-12-06T00:00:00.000Z",
    endLat: 52.2,
    endLng: 5.2,
    zoneLimitKmh: 90,
  }
  assert.equal(mergeOsmSpeedZones([zone], [zone]).length, 1)
})

t("зона без лимита скорости не отображается", () => {
  const result = parseOsmSpeedZoneResponse({
    elements: [
      { type: "relation", id: 101, tags: { enforcement: "average_speed" }, members: [] },
    ],
  })
  assert.deepEqual(result, [])
})

let failed = 0
for (const [name, run] of tests) {
  try { run(); console.log("ok  ", name) }
  catch (error) { failed++; console.error("FAIL", name, (error as Error).message) }
}
console.log(`${tests.length - failed}/${tests.length}`)
process.exit(failed ? 1 : 0)
