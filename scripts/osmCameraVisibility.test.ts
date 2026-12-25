import assert from "node:assert/strict"
import {
  OSM_CAMERA_DISPLAY_RADIUS_M,
  OSM_CAMERA_PASSED_DISTANCE_M,
  updateOsmCameraVisibility,
} from "../src/engines/osmCameraVisibility.ts"

const tests: Array<[string, () => void]> = []
const t = (name: string, run: () => void) => tests.push([name, run])
const origin = { lat: 0, lng: 0 }
const atNorth = (metres: number) => ({ lat: metres / (6_371_000 * Math.PI / 180), lng: 0 })
const camera = (id: string, metres: number) => ({ id, ...atNorth(metres) })

t("радиус: камера внутри 50 км отображается", () => {
  const result = updateOsmCameraVisibility([camera("inside", 49_900)], origin)
  assert.deepEqual(result.visible.map((item) => item.id), ["inside"])
})

t("радиус: камера за пределами 50 км скрыта", () => {
  const result = updateOsmCameraVisibility([camera("outside", 50_100)], origin)
  assert.deepEqual(result.visible, [])
})

t("радиус: граничное значение соответствует 50 000 м", () => {
  const exact = camera("edge", OSM_CAMERA_DISPLAY_RADIUS_M)
  const result = updateOsmCameraVisibility([exact], origin)
  assert.equal(result.visible.length, 1)
})

t("проезд: камера скрывается после приближения и удаления более чем на 50 м", () => {
  const point = camera("passed", 0)
  const near = updateOsmCameraVisibility([point], atNorth(40))
  assert.equal(near.visible.length, 1)
  const away = updateOsmCameraVisibility([point], atNorth(51), near.state)
  assert.equal(away.visible.length, 0)
  assert.ok(away.state.passed.has("passed"))
})

t("проезд: ровно 50 м ещё не считается пройденной камерой", () => {
  const point = camera("edge-50", 0)
  const near = updateOsmCameraVisibility([point], atNorth(40))
  const edge = updateOsmCameraVisibility([point], atNorth(OSM_CAMERA_PASSED_DISTANCE_M), near.state)
  assert.equal(edge.visible.length, 1)
  assert.equal(edge.state.passed.has("edge-50"), false)
})

t("проезд: GPS-шум не возвращает уже скрытую камеру", () => {
  const point = camera("stable", 0)
  const near = updateOsmCameraVisibility([point], atNorth(40))
  const passed = updateOsmCameraVisibility([point], atNorth(51), near.state)
  const jitter = updateOsmCameraVisibility([point], atNorth(45), passed.state)
  assert.equal(jitter.visible.length, 0)
  assert.ok(jitter.state.passed.has("stable"))
})

t("не скрывает камеру как пройденную, если водитель не приближался к ней", () => {
  const point = camera("not-passed", 0)
  const result = updateOsmCameraVisibility([point], atNorth(100))
  assert.equal(result.visible.length, 1)
  assert.equal(result.state.passed.has("not-passed"), false)
})

t("камера появляется, когда автомобиль въезжает в радиус 50 км", () => {
  const point = camera("entering", 50_100)
  const outside = updateOsmCameraVisibility([point], origin)
  assert.equal(outside.visible.length, 0)
  const inside = updateOsmCameraVisibility([point], atNorth(200))
  assert.deepEqual(inside.visible.map((item) => item.id), ["entering"])
})

t("камера исчезает из активного набора при выезде за радиус 50 км", () => {
  const point = camera("leaving", 49_900)
  const inside = updateOsmCameraVisibility([point], origin)
  assert.equal(inside.visible.length, 1)
  const outside = updateOsmCameraVisibility([point], atNorth(-200))
  assert.equal(outside.visible.length, 0)
})

t("не мутирует входное состояние", () => {
  const previous = { approached: new Set(["known"]), passed: new Set<string>() }
  const point = camera("new", 40)
  const result = updateOsmCameraVisibility([point], origin, previous)
  assert.equal(previous.approached.has("new"), false)
  assert.equal(result.state.approached.has("new"), true)
})

let failed = 0
for (const [name, run] of tests) {
  try { run(); console.log("ok  ", name) }
  catch (error) { failed++; console.error("FAIL", name, (error as Error).message) }
}
console.log(`${tests.length - failed}/${tests.length}`)
process.exit(failed ? 1 : 0)
