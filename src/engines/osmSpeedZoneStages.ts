import type { RoadEvent } from "../types/event"
import type { Coords } from "../types/geo"

export function buildOsmSpeedZoneStageQuery(
  lat: number,
  lng: number,
  outerRadiusKm: number,
  innerRadiusKm = 0,
): string {
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    throw new RangeError("Invalid OSM speed-zone query center")
  }
  if (
    !Number.isInteger(outerRadiusKm) ||
    !Number.isInteger(innerRadiusKm) ||
    innerRadiusKm < 0 ||
    outerRadiusKm <= innerRadiusKm ||
    outerRadiusKm > 50
  ) {
    throw new RangeError("Invalid OSM speed-zone stage radii")
  }

  const selector = (radiusKm: number) =>
    `  relation["enforcement"="average_speed"](around:${radiusKm * 1_000},${lat},${lng});`
  const outer = selector(outerRadiusKm)
  if (innerRadiusKm === 0) {
    return `[out:json][timeout:20];\n(\n${outer}\n);\nout body;\n>;\nout geom qt;`
  }

  const inner = selector(innerRadiusKm)
  return `[out:json][timeout:20];\n(\n${outer}\n)->.outer;\n(\n${inner}\n)->.inner;\n(.outer; - .inner;);\nout body;\n>;\nout geom qt;`
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" ? value as Record<string, unknown> : null
}

function elementKey(element: Record<string, unknown>): string | null {
  if (
    typeof element.type !== "string" ||
    (typeof element.id !== "number" && typeof element.id !== "string")
  ) return null
  return `${element.type}/${element.id}`
}

function coordinate(value: unknown): { lat: number; lng: number } | null {
  const point = asRecord(value)
  if (
    !point ||
    typeof point.lat !== "number" ||
    !Number.isFinite(point.lat) ||
    typeof point.lon !== "number" ||
    !Number.isFinite(point.lon)
  ) return null
  return { lat: point.lat, lng: point.lon }
}

function firstCoord(element: Record<string, unknown>): { lat: number; lng: number } | null {
  if (element.type === "node") return coordinate(element)
  if (Array.isArray(element.geometry) && element.geometry.length > 0) {
    return coordinate(element.geometry[0])
  }
  return null
}

function lastCoord(element: Record<string, unknown>): { lat: number; lng: number } | null {
  if (element.type === "node") return coordinate(element)
  if (Array.isArray(element.geometry) && element.geometry.length > 0) {
    return coordinate(element.geometry[element.geometry.length - 1])
  }
  return null
}

function parseMaxspeed(value: unknown): number | null {
  if (typeof value !== "string" && typeof value !== "number") return null
  const raw = String(value)
  if (raw === "RU:urban" || raw === "urban") return 60
  if (raw === "RU:rural" || raw === "rural") return 90
  if (raw === "RU:motorway" || raw === "motorway") return 110
  const parsed = Number.parseInt(raw, 10)
  if (!Number.isFinite(parsed)) return null
  return raw.includes("mph") ? Math.round(parsed * 1.60934) : parsed
}

export function parseOsmSpeedZoneResponse(value: unknown): RoadEvent[] {
  const response = asRecord(value)
  if (!response || !Array.isArray(response.elements)) {
    throw new Error("Invalid Overpass response: expected an elements array")
  }

  const elements = response.elements.map(asRecord).filter(
    (element): element is Record<string, unknown> => element !== null,
  )
  const byKey = new Map<string, Record<string, unknown>>()
  for (const element of elements) {
    const key = elementKey(element)
    if (key) byKey.set(key, element)
  }

  const zones: RoadEvent[] = []
  const now = new Date()
  const createdAt = now.toISOString()
  const expiresAt = new Date(now.getTime() + 365 * 24 * 3600_000).toISOString()

  for (const element of elements) {
    if (element.type !== "relation") continue
    const tags = asRecord(element.tags) ?? {}
    if (tags["enforcement"] !== "average_speed") continue

    const limit = parseMaxspeed(tags["maxspeed"])
    if (limit === null) continue

    const members = Array.isArray(element.members)
      ? element.members.map(asRecord).filter(
        (member): member is Record<string, unknown> => member !== null,
      )
      : []
    const fromMember = members.find((member) => member.role === "from")
    const toMember = members.find((member) => member.role === "to")
    const deviceMembers = members.filter((member) => member.role === "device")

    let start: { lat: number; lng: number } | null = null
    let end: { lat: number; lng: number } | null = null

    const resolveMember = (member: Record<string, unknown> | undefined) => {
      if (!member || typeof member.type !== "string" ||
        (typeof member.ref !== "number" && typeof member.ref !== "string")) return null
      return byKey.get(`${member.type}/${member.ref}`) ?? null
    }

    if (fromMember && toMember) {
      const fromElement = resolveMember(fromMember)
      const toElement = resolveMember(toMember)
      start = fromElement ? firstCoord(fromElement) : null
      end = toElement ? lastCoord(toElement) : null
    } else if (deviceMembers.length >= 2) {
      const firstDevice = resolveMember(deviceMembers[0])
      const lastDevice = resolveMember(deviceMembers[deviceMembers.length - 1])
      start = firstDevice ? firstCoord(firstDevice) : null
      end = lastDevice ? firstCoord(lastDevice) : null
    }

    if (!start || !end) continue
    const id = element.id
    if (typeof id !== "number" && typeof id !== "string") continue

    zones.push({
      id: `osm-zone-${id}`,
      authorId: "osm",
      type: "speed_zone",
      lat: start.lat,
      lng: start.lng,
      description: "OSM",
      positiveVotes: 0,
      negativeVotes: 0,
      expiresAt,
      createdAt,
      endLat: end.lat,
      endLng: end.lng,
      zoneLimitKmh: limit,
    })
  }
  return zones
}

/**
 * Keep a speed zone while its from-to segment intersects the current GPS radius.
 * Checking only the endpoints would incorrectly drop long zones crossing the circle.
 */
export function filterOsmSpeedZonesWithinRadius(
  zones: RoadEvent[],
  center: Coords,
  radiusM: number,
): RoadEvent[] {
  if (!Number.isFinite(radiusM) || radiusM < 0) {
    throw new RangeError("Invalid OSM speed-zone radius")
  }

  const metresPerDegree = 111_320
  const longitudeScale = metresPerDegree * Math.max(
    Math.abs(Math.cos(center.lat * Math.PI / 180)),
    1e-6,
  )
  const toLocal = (lat: number, lng: number) => {
    let deltaLng = lng - center.lng
    if (deltaLng > 180) deltaLng -= 360
    if (deltaLng < -180) deltaLng += 360
    return {
      x: deltaLng * longitudeScale,
      y: (lat - center.lat) * metresPerDegree,
    }
  }

  return zones.filter((zone) => {
    if (
      !Number.isFinite(zone.lat) || !Number.isFinite(zone.lng) ||
      Math.abs(zone.lat) > 90 || Math.abs(zone.lng) > 180
    ) return false

    const start = toLocal(zone.lat, zone.lng)
    const endLat = zone.endLat ?? zone.lat
    const endLng = zone.endLng ?? zone.lng
    if (
      !Number.isFinite(endLat) || !Number.isFinite(endLng) ||
      Math.abs(endLat) > 90 || Math.abs(endLng) > 180
    ) return Math.hypot(start.x, start.y) <= radiusM

    const end = toLocal(endLat, endLng)
    const dx = end.x - start.x
    const dy = end.y - start.y
    const lengthSquared = dx * dx + dy * dy
    const t = lengthSquared === 0
      ? 0
      : Math.max(0, Math.min(1, -(start.x * dx + start.y * dy) / lengthSquared))
    return Math.hypot(start.x + t * dx, start.y + t * dy) <= radiusM
  })
}

/**
 * Merge independently loaded OSM rings by stable relation ID.
 * Do not filter by the "from" endpoint: a long average-speed zone can start
 * outside the circle while its geometry still intersects the requested area.
 */
export function mergeOsmSpeedZones(
  existing: RoadEvent[],
  incoming: RoadEvent[],
): RoadEvent[] {
  const byId = new Map<string, RoadEvent>()
  for (const zone of [...existing, ...incoming]) byId.set(zone.id, zone)
  return Array.from(byId.values())
}
