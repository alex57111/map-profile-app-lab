import assert from "node:assert/strict"
import {
  buildOsmCameraStageQuery,
  OSM_CAMERA_FETCH_STAGES_KM,
  OSM_CAMERA_RELOAD_DISTANCE_M,
  parseOsmCameraResponse,
} from "../src/engines/osmCameraStages.ts"

const tests: Array<[string, () => void]> = []
const t = (name: string, run: () => void) => tests.push([name, run])

t("этапы последовательно покрывают радиусы от 1 до 50 км", () => {
  assert.deepEqual(OSM_CAMERA_FETCH_STAGES_KM, [1, 5, 9, 19, 29, 39, 49, 50])
  assert.equal(OSM_CAMERA_FETCH_STAGES_KM[0], 1)
  assert.equal(OSM_CAMERA_FETCH_STAGES_KM.at(-1), 50)
})

t("первый этап запрашивает полный круг радиусом 1 км", () => {
  const query = buildOsmCameraStageQuery(52.1, 5.1, 1)
  assert.match(query, /around:1000,52\.1,5\.1/)
  assert.doesNotMatch(query, /\.outer|\.inner/)
})

t("следующий этап запрашивает только внешнее кольцо 1–5 км", () => {
  const query = buildOsmCameraStageQuery(52.1, 5.1, 5, 1)
  assert.match(query, /around:5000,52\.1,5\.1/)
  assert.match(query, /around:1000,52\.1,5\.1/)
  assert.match(query, /\.outer; - \.inner;\)->\.cameras;/)
})

t("запрос включает все три существующих типа OSM-камер", () => {
  const query = buildOsmCameraStageQuery(52, 5, 9, 5)
  assert.match(query, /highway.*speed_camera/)
  assert.match(query, /enforcement.*maxspeed/)
  assert.match(query, /traffic_signals.*camera/)
})

t("некорректный центр и радиусы отклоняются до сетевого запроса", () => {
  assert.throws(() => buildOsmCameraStageQuery(91, 5, 1), RangeError)
  assert.throws(() => buildOsmCameraStageQuery(52, 5, 5, 5), RangeError)
  assert.throws(() => buildOsmCameraStageQuery(52, 5, 51, 49), RangeError)
})

t("порог повторной загрузки не реагирует на каждый GPS-такт", () => {
  assert.equal(OSM_CAMERA_RELOAD_DISTANCE_M, 5_000)
})

t("запрос камеры загружает только дорожные сегменты рядом с найденными камерами", () => {
  const first = buildOsmCameraStageQuery(52.1, 5.1, 1)
  assert.match(first, /->\.cameras;/)
  assert.match(first, /way\(around\.cameras:25\)/)
  assert.match(first, /highway/)
  assert.match(first, /\.cameras; \.roads;/)
  assert.match(first, /out body geom;/)

  const outer = buildOsmCameraStageQuery(52.1, 5.1, 5, 1)
  assert.match(outer, /\.outer; - \.inner;\)->\.cameras;/)
  assert.match(outer, /way\(around\.cameras:25\)/)
})

t("корректный пустой ответ является успешным результатом", () => {
  assert.deepEqual(parseOsmCameraResponse({ elements: [] }), [])
})

t("ответ без массива elements считается ошибкой, а не пустым покрытием", () => {
  assert.throws(() => parseOsmCameraResponse({}), /elements array/)
  assert.throws(() => parseOsmCameraResponse(null), /elements array/)
})

t("камеры корректно разбираются и mph переводится в км/ч", () => {
  const result = parseOsmCameraResponse({
    elements: [{
      id: 42,
      lat: 52.1,
      lon: 5.1,
      tags: {
        enforcement: "average_speed",
        maxspeed: "50 mph",
        direction: "180",
        name: "A camera",
      },
    }],
  })
  assert.deepEqual(result, [{
    id: "osm-42",
    lat: 52.1,
    lng: 5.1,
    type: "average_speed",
    maxspeed: 80,
    direction: 180,
    name: "A camera",
  }])
})

let failed = 0
for (const [name, run] of tests) {
  try { run(); console.log("ok  ", name) }
  catch (error) { failed++; console.error("FAIL", name, (error as Error).message) }
}
console.log(`${tests.length - failed}/${tests.length}`)
process.exit(failed ? 1 : 0)
