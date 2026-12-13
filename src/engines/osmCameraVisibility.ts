import { haversineMetres } from "./haversine.ts"

export interface OsmCameraPoint {
  id: string
  lat: number
  lng: number
}

export interface OsmCameraVisibilityState {
  approached: ReadonlySet<string>
  passed: ReadonlySet<string>
}

export interface OsmCameraVisibilityResult<T extends OsmCameraPoint> {
  visible: T[]
  state: OsmCameraVisibilityState
}

export const OSM_CAMERA_DISPLAY_RADIUS_M = 50_000
export const OSM_CAMERA_PASSED_DISTANCE_M = 50

export function updateOsmCameraVisibility<T extends OsmCameraPoint>(
  cameras: T[],
  position: { lat: number; lng: number },
  previous: OsmCameraVisibilityState = { approached: new Set(), passed: new Set() },
): OsmCameraVisibilityResult<T> {
  const approached = new Set(previous.approached)
  const passed = new Set(previous.passed)
  const visible: T[] = []

  for (const camera of cameras) {
    if (passed.has(camera.id)) continue

    const distance = haversineMetres(position.lat, position.lng, camera.lat, camera.lng)
    if (distance <= OSM_CAMERA_PASSED_DISTANCE_M) {
      approached.add(camera.id)
    } else if (approached.has(camera.id)) {
      // После приближения к камере она скрывается при удалении более чем на 50 м.
      // Состояние passed сохраняется в рамках жизни экрана и не мигает от GPS-шума.
      passed.add(camera.id)
      continue
    }

    if (distance <= OSM_CAMERA_DISPLAY_RADIUS_M) visible.push(camera)
  }

  return { visible, state: { approached, passed } }
}
