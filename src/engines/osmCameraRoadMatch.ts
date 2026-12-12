import { bearingDeg, haversineMetres } from "./haversine.ts"

export interface OsmRoadWay {
  id: string
  geometry: Array<{ lat: number; lng: number }>
  highway: string
  name?: string
  ref?: string
  oneway?: string
}

export interface OsmRoadMatch {
  wayId: string
  highway: string
  name?: string
  ref?: string
  distanceM: number
  /** Effective travel bearing only when OSM explicitly marks the way one-way. */
  oneWayBearingDeg?: number
}

export interface OsmCameraMatchPoint {
  lat: number
  lng: number
  direction?: number
}

export interface OsmRoadMatchOptions {
  maxDistanceM?: number
  ambiguityGapM?: number
  directionToleranceDeg?: number
}

const DEFAULT_MAX_DISTANCE_M = 25
const DEFAULT_AMBIGUITY_GAP_M = 8
const DEFAULT_DIRECTION_TOLERANCE_DEG = 45

const DRIVABLE_HIGHWAYS = new Set([
  "motorway", "motorway_link", "trunk", "trunk_link",
  "primary", "primary_link", "secondary", "secondary_link",
  "tertiary", "tertiary_link", "unclassified", "residential",
  "living_street", "service", "road",
])

export function isDrivableOsmHighway(value: unknown): value is string {
  return typeof value === "string" && DRIVABLE_HIGHWAYS.has(value)
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" ? value as Record<string, unknown> : null
}

function finiteCoordinate(value: unknown): { lat: number; lng: number } | null {
  const point = asRecord(value)
  if (
    !point ||
    typeof point.lat !== "number" || !Number.isFinite(point.lat) ||
    typeof point.lon !== "number" || !Number.isFinite(point.lon)
  ) return null
  return { lat: point.lat, lng: point.lon }
}

/** Extract only drivable highway ways with a usable geometry from an Overpass response. */
export function parseOsmRoadWays(elements: unknown[]): OsmRoadWay[] {
  const roads: OsmRoadWay[] = []
  for (const raw of elements) {
    const element = asRecord(raw)
    if (
      !element ||
      element.type !== "way" ||
      (typeof element.id !== "number" && typeof element.id !== "string")
    ) continue

    const tags = asRecord(element.tags) ?? {}
    if (!isDrivableOsmHighway(tags.highway)) continue
    if (!Array.isArray(element.geometry)) continue

    const geometry = element.geometry
      .map(finiteCoordinate)
      .filter((point): point is { lat: number; lng: number } => point !== null)
    if (geometry.length < 2) continue

    const road: OsmRoadWay = {
      id: String(element.id),
      geometry,
      highway: tags.highway,
    }
    if (typeof tags.name === "string" && tags.name.trim()) road.name = tags.name.trim()
    if (typeof tags.ref === "string" && tags.ref.trim()) road.ref = tags.ref.trim()
    if (typeof tags.oneway === "string") road.oneway = tags.oneway
    roads.push(road)
  }
  return roads
}

function distanceToSegmentM(
  point: { lat: number; lng: number },
  start: { lat: number; lng: number },
  end: { lat: number; lng: number },
): number {
  // Local equirectangular projection around the camera; accurate enough for
  // a conservative 25 m candidate radius and avoids expensive geodesic loops.
  const cosLat = Math.cos(point.lat * Math.PI / 180)
  const toXY = (p: { lat: number; lng: number }) => ({
    x: (p.lng - point.lng) * 111_320 * cosLat,
    y: (p.lat - point.lat) * 110_540,
  })
  const a = toXY(start)
  const b = toXY(end)
  const dx = b.x - a.x
  const dy = b.y - a.y
  const lengthSquared = dx * dx + dy * dy
  const t = lengthSquared === 0
    ? 0
    : Math.max(0, Math.min(1, -(a.x * dx + a.y * dy) / lengthSquared))
  const nearestX = a.x + t * dx
  const nearestY = a.y + t * dy
  return Math.hypot(nearestX, nearestY)
}

function angularDifference(a: number, b: number): number {
  const delta = Math.abs(((a - b) % 360 + 360) % 360)
  return Math.min(delta, 360 - delta)
}

function roadIdentity(road: OsmRoadWay): string {
  if (road.ref) return `ref:${road.ref}`
  if (road.name) return `name:${road.name.toLowerCase()}:${road.highway}`
  return `way:${road.id}`
}

function sameContinuousRoad(a: OsmRoadWay, b: OsmRoadWay): boolean {
  if (roadIdentity(a) !== roadIdentity(b)) return false
  const aEnds = [
    { point: a.geometry[0], adjacent: a.geometry[1] },
    { point: a.geometry[a.geometry.length - 1], adjacent: a.geometry[a.geometry.length - 2] },
  ]
  const bEnds = [
    { point: b.geometry[0], adjacent: b.geometry[1] },
    { point: b.geometry[b.geometry.length - 1], adjacent: b.geometry[b.geometry.length - 2] },
  ]
  return aEnds.some((aEnd) => bEnds.some((bEnd) => {
    if (haversineMetres(aEnd.point.lat, aEnd.point.lng, bEnd.point.lat, bEnd.point.lng) > 3) return false
    const aBearing = bearingDeg(aEnd.point.lat, aEnd.point.lng, aEnd.adjacent.lat, aEnd.adjacent.lng)
    const bBearing = bearingDeg(bEnd.point.lat, bEnd.point.lng, bEnd.adjacent.lat, bEnd.adjacent.lng)
    const lineDifference = Math.min(
      angularDifference(aBearing, bBearing),
      angularDifference(aBearing, (bBearing + 180) % 360),
    )
    return lineDifference <= 30
  }))
}

interface Candidate {
  road: OsmRoadWay
  distanceM: number
  oneWayBearingDeg?: number
}

function candidateFor(
  point: OsmCameraMatchPoint,
  road: OsmRoadWay,
): Candidate | null {
  let distanceM = Number.POSITIVE_INFINITY
  let nearestBearing: number | undefined
  for (let i = 1; i < road.geometry.length; i++) {
    const start = road.geometry[i - 1]
    const end = road.geometry[i]
    const distance = distanceToSegmentM(point, start, end)
    if (distance < distanceM) {
      distanceM = distance
      nearestBearing = bearingDeg(start.lat, start.lng, end.lat, end.lng)
    }
  }
  if (!Number.isFinite(distanceM) || nearestBearing === undefined) return null

  let oneWayBearingDeg: number | undefined
  if (road.oneway === "yes" || road.oneway === "1" || road.oneway === "true") {
    oneWayBearingDeg = nearestBearing
  } else if (road.oneway === "-1") {
    oneWayBearingDeg = (nearestBearing + 180) % 360
  }
  return { road, distanceM, oneWayBearingDeg }
}

/**
 * Bind a camera only when a nearby road is unambiguous. Parallel roads and
 * junction ties remain unbound rather than being guessed.
 */
export function matchOsmCameraToRoad(
  camera: OsmCameraMatchPoint,
  roads: OsmRoadWay[],
  options: OsmRoadMatchOptions = {},
): OsmRoadMatch | null {
  const maxDistanceM = options.maxDistanceM ?? DEFAULT_MAX_DISTANCE_M
  const ambiguityGapM = options.ambiguityGapM ?? DEFAULT_AMBIGUITY_GAP_M
  const directionToleranceDeg = options.directionToleranceDeg ?? DEFAULT_DIRECTION_TOLERANCE_DEG

  if (
    !Number.isFinite(camera.lat) || !Number.isFinite(camera.lng) ||
    Math.abs(camera.lat) > 90 || Math.abs(camera.lng) > 180 ||
    !Number.isFinite(maxDistanceM) || maxDistanceM <= 0 ||
    !Number.isFinite(ambiguityGapM) || ambiguityGapM < 0
  ) return null

  const candidates: Candidate[] = []
  for (const road of roads) {
    const candidate = candidateFor(camera, road)
    if (!candidate || candidate.distanceM > maxDistanceM) continue
    const continuousIndex = candidates.findIndex((previous) => sameContinuousRoad(previous.road, road))
    if (continuousIndex < 0) {
      candidates.push(candidate)
    } else if (candidate.distanceM < candidates[continuousIndex].distanceM) {
      candidates[continuousIndex] = candidate
    }
  }
  candidates.sort((a, b) => a.distanceM - b.distanceM)
  const best = candidates[0]
  if (!best) return null

  const second = candidates[1]
  if (second && second.distanceM - best.distanceM < ambiguityGapM) {
    // Direction can resolve a close tie only when OSM explicitly marks a
    // one-way direction. Do not infer traffic flow from way node order alone.
    if (typeof camera.direction !== "number" || !Number.isFinite(camera.direction)) return null
    if (candidates.some((candidate) => candidate.oneWayBearingDeg === undefined)) return null
    const ranked = candidates.map((candidate) => ({
        candidate,
        delta: angularDifference(camera.direction as number, candidate.oneWayBearingDeg as number),
      }))
      .sort((a, b) => a.delta - b.delta)
    if (
      !ranked[0] ||
      ranked[0].delta > directionToleranceDeg ||
      (ranked[1] && ranked[1].delta - ranked[0].delta < directionToleranceDeg)
    ) return null

    return toMatch(ranked[0].candidate)
  }

  return toMatch(best)
}

function toMatch(candidate: Candidate): OsmRoadMatch {
  const match: OsmRoadMatch = {
    wayId: candidate.road.id,
    highway: candidate.road.highway,
    distanceM: Math.round(candidate.distanceM * 10) / 10,
  }
  if (candidate.road.name) match.name = candidate.road.name
  if (candidate.road.ref) match.ref = candidate.road.ref
  if (candidate.oneWayBearingDeg !== undefined) match.oneWayBearingDeg = Math.round(candidate.oneWayBearingDeg * 10) / 10
  return match
}
