import { matchOsmCameraToRoad, parseOsmRoadWays, type OsmRoadMatch } from "./osmCameraRoadMatch.ts"

export interface OsmCamera {
  id: string
  lat: number
  lng: number
  type: "speed_camera" | "traffic_signals" | "average_speed"
  maxspeed?: number
  direction?: number
  name?: string
  roadMatch?: OsmRoadMatch
}

export const OSM_GEO_FETCH_STAGES_KM = [1, 5, 9, 19, 29, 39, 49, 50] as const
export const OSM_GEO_RELOAD_DISTANCE_M = 5_000
export const OSM_GEO_MAX_RADIUS_M = 50_000

// Backwards-compatible names for the camera-specific callers.
export const OSM_CAMERA_FETCH_STAGES_KM = OSM_GEO_FETCH_STAGES_KM
export const OSM_CAMERA_RELOAD_DISTANCE_M = OSM_GEO_RELOAD_DISTANCE_M
export const OSM_CAMERA_MAX_RADIUS_M = OSM_GEO_MAX_RADIUS_M
export const OSM_CAMERA_ROAD_MATCH_RADIUS_M = 25

const CAMERA_SELECTORS = [
  'node["highway"="speed_camera"]',
  'node["enforcement"="maxspeed"]',
  'node["highway"="traffic_signals"]["camera"="yes"]',
] as const

function selectorsAtRadius(radiusM: number, lat: number, lng: number): string {
  return CAMERA_SELECTORS
    .map((selector) => `  ${selector}(around:${radiusM},${lat},${lng});`)
    .join("\n")
}

/**
 * Builds one non-overlapping Overpass ring. The first stage loads the inner
 * circle; later stages subtract the already requested inner circle.
 */
export function buildOsmCameraStageQuery(
  lat: number,
  lng: number,
  outerRadiusKm: number,
  innerRadiusKm = 0,
): string {
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    throw new RangeError("Invalid OSM camera query center")
  }
  if (
    !Number.isInteger(outerRadiusKm) ||
    !Number.isInteger(innerRadiusKm) ||
    innerRadiusKm < 0 ||
    outerRadiusKm <= innerRadiusKm ||
    outerRadiusKm > OSM_CAMERA_MAX_RADIUS_M / 1_000
  ) {
    throw new RangeError("Invalid OSM camera stage radii")
  }

  const outerM = outerRadiusKm * 1_000
  const outer = selectorsAtRadius(outerM, lat, lng)
  const roads = `way(around.cameras:${OSM_CAMERA_ROAD_MATCH_RADIUS_M})[\"highway\"~\"^(motorway|motorway_link|trunk|trunk_link|primary|primary_link|secondary|secondary_link|tertiary|tertiary_link|unclassified|residential|living_street|service|road)$\"]->.roads;`
  if (innerRadiusKm === 0) {
    return `[out:json][timeout:15];\n(\n${outer}\n)->.cameras;\n${roads}\n(.cameras; .roads;);\nout body geom;`
  }

  const inner = selectorsAtRadius(innerRadiusKm * 1_000, lat, lng)
  return `[out:json][timeout:15];\n(\n${outer}\n)->.outer;\n(\n${inner}\n)->.inner;\n(.outer; - .inner;)->.cameras;\n${roads}\n(.cameras; .roads;);\nout body geom;`
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" ? value as Record<string, unknown> : null
}

function parseSpeedLimit(value: unknown): number | undefined {
  if (typeof value !== "string" && typeof value !== "number") return undefined
  const raw = String(value)
  const parsed = Number.parseInt(raw, 10)
  if (!Number.isFinite(parsed)) return undefined
  return raw.includes("mph") ? Math.round(parsed * 1.60934) : parsed
}

export function parseOsmCameraResponse(value: unknown): OsmCamera[] {
  const response = asRecord(value)
  if (!response || !Array.isArray(response.elements)) {
    throw new Error("Invalid Overpass response: expected an elements array")
  }

  const roads = parseOsmRoadWays(response.elements)
  const cameras: OsmCamera[] = []
  for (const rawElement of response.elements) {
    const element = asRecord(rawElement)
    if (
      !element ||
      (typeof element.id !== "number" && typeof element.id !== "string") ||
      typeof element.lat !== "number" ||
      !Number.isFinite(element.lat) ||
      typeof element.lon !== "number" ||
      !Number.isFinite(element.lon)
    ) continue

    const tags = asRecord(element.tags) ?? {}
    let type: OsmCamera["type"] = "speed_camera"
    if (tags["enforcement"] === "average_speed" || tags["camera:type"] === "average_speed") {
      type = "average_speed"
    }

    const maxspeed = parseSpeedLimit(tags["maxspeed"] ?? tags["maxspeed:enforcement"])
    const rawDirection = tags["direction"] ?? tags["camera:direction"]
    const directionValue = typeof rawDirection === "number" || typeof rawDirection === "string"
      ? Number.parseFloat(String(rawDirection))
      : Number.NaN

    const camera: OsmCamera = {
      id: `osm-${element.id}`,
      lat: element.lat,
      lng: element.lon,
      type,
    }
    if (maxspeed !== undefined) camera.maxspeed = maxspeed
    if (Number.isFinite(directionValue)) camera.direction = directionValue
    const name = tags["name"] ?? tags["ref"]
    if (typeof name === "string") camera.name = name
    const roadMatch = matchOsmCameraToRoad(camera, roads)
    if (roadMatch) camera.roadMatch = roadMatch
    cameras.push(camera)
  }
  return cameras
}
