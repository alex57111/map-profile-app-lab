import { useEffect, useRef, useState, useCallback } from 'react'
import { GPSEngine } from '../engines/gps'
import { Sentry } from '../lib/sentry'
import type { GPSState, GPSPosition, Coords } from '../types/geo'
import { saveLastFix } from '../lib/lastFix'

const INITIAL_STATE: GPSState = { position: null, status: 'idle', error: null }
export type SimulationQuality = 'good' | 'poor' | 'none'

function movePosition(position: GPSPosition, speedKmh: number, heading: number, elapsedMs: number): GPSPosition {
  const distance = (speedKmh / 3.6) * (elapsedMs / 1000)
  const angularDistance = distance / 6_371_000
  const bearing = heading * Math.PI / 180
  const lat1 = position.lat * Math.PI / 180
  const lng1 = position.lng * Math.PI / 180
  const lat2 = Math.asin(
    Math.sin(lat1) * Math.cos(angularDistance) +
    Math.cos(lat1) * Math.sin(angularDistance) * Math.cos(bearing)
  )
  const lng2 = lng1 + Math.atan2(
    Math.sin(bearing) * Math.sin(angularDistance) * Math.cos(lat1),
    Math.cos(angularDistance) - Math.sin(lat1) * Math.sin(lat2)
  )
  return {
    ...position,
    lat: lat2 * 180 / Math.PI,
    lng: ((lng2 * 180 / Math.PI + 540) % 360) - 180,
    heading,
    speed: speedKmh / 3.6,
    timestamp: Date.now(),
  }
}

export function useGPS(): GPSState & {
  start: () => void
  stop: () => void
  simulated: boolean
  simulationQuality: SimulationQuality
  simulationSpeedKmh: number
  simulationHeading: number
  enableSimulation: (initialPosition: Coords) => void
  disableSimulation: () => void
  setSimulationPosition: (position: Coords) => void
  setSimulationQuality: (quality: SimulationQuality) => void
  setSimulationSpeed: (speedKmh: number) => void
  setSimulationHeading: (heading: number) => void
} {
  const [state, setState] = useState<GPSState>(INITIAL_STATE)
  const [simulated, setSimulated] = useState(false)
  const [simulationQuality, setSimulationQualityState] = useState<SimulationQuality>('good')
  const [simulationSpeedKmh, setSimulationSpeedKmh] = useState(0)
  const [simulationHeading, setSimulationHeadingState] = useState(0)
  const engineRef = useRef<GPSEngine | null>(null)
  const mountedRef = useRef(true)
  const simulatedRef = useRef(false)
  const simulatedPositionRef = useRef<GPSPosition | null>(null)
  const simulationQualityRef = useRef<SimulationQuality>('good')
  const simulationSpeedRef = useRef(0)
  const simulationHeadingRef = useRef(0)
  const hbStateAt = useRef(0)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false; engineRef.current?.stop() }
  }, [])

  const start = useCallback(() => {
    if (engineRef.current || simulatedRef.current) return
    setState((s) => ({ ...s, status: 'acquiring', error: null, startedAt: Date.now() }))
    engineRef.current = new GPSEngine({
      onPosition: (pos: GPSPosition) => {
        if (!mountedRef.current || simulatedRef.current) return
        saveLastFix(pos.lat, pos.lng)
        setState((s) => ({ ...s, position: pos, status: 'active', error: null, lastFixAt: pos.timestamp, lastAccuracy: pos.accuracy }))
      },
      onHeartbeat: ({ at, accuracy }) => {
        if (!mountedRef.current || simulatedRef.current || at - hbStateAt.current < 3_000) return
        hbStateAt.current = at
        setState((s) => ({ ...s, lastFixAt: at, lastAccuracy: accuracy }))
      },
      onError: (status, msg, code) => {
        if (!mountedRef.current || simulatedRef.current) return
        setState((s) => ({ ...s, status, error: msg }))
        if (status !== 'lost') {
          Sentry.captureMessage(`GPS error: ${msg}`, {
            level: 'warning',
            tags: { op: 'useGPS', gpsStatus: status },
            extra: { geolocationErrorCode: code },
          })
        }
      },
      minDistanceM: 2, minIntervalMs: 1_000,
    })
    engineRef.current.start()
  }, [])

  const stop = useCallback(() => {
    engineRef.current?.stop()
    engineRef.current = null
    simulatedRef.current = false
    simulatedPositionRef.current = null
    setSimulated(false)
    setSimulationSpeedKmh(0)
    simulationSpeedRef.current = 0
    setState(INITIAL_STATE)
  }, [])

  const enableSimulation = useCallback((initialPosition: Coords) => {
    engineRef.current?.stop()
    engineRef.current = null
    const now = Date.now()
    const position: GPSPosition = {
      ...initialPosition,
      heading: 0,
      speed: 0,
      accuracy: 8,
      timestamp: now,
    }
    simulatedRef.current = true
    simulatedPositionRef.current = position
    simulationQualityRef.current = 'good'
    simulationSpeedRef.current = 0
    simulationHeadingRef.current = 0
    setSimulated(true)
    setSimulationQualityState('good')
    setSimulationSpeedKmh(0)
    setSimulationHeadingState(0)
    setState({
      position,
      status: 'active',
      error: null,
      startedAt: now,
      lastFixAt: now,
      lastAccuracy: position.accuracy,
    })
  }, [])

  const disableSimulation = useCallback(() => {
    if (!simulatedRef.current) return
    simulatedRef.current = false
    simulatedPositionRef.current = null
    simulationSpeedRef.current = 0
    setSimulated(false)
    setSimulationSpeedKmh(0)
    setState(INITIAL_STATE)
    start()
  }, [start])

  const setSimulationPosition = useCallback((coords: Coords) => {
    if (!simulatedRef.current) return
    const previous = simulatedPositionRef.current
    const now = Date.now()
    const accuracy = simulationQualityRef.current === 'good' ? 8 : simulationQualityRef.current === 'poor' ? 100 : 1_000
    const next: GPSPosition = {
      lat: coords.lat,
      lng: coords.lng,
      heading: simulationHeadingRef.current,
      speed: simulationSpeedRef.current / 3.6,
      accuracy,
      timestamp: now,
    }
    simulatedPositionRef.current = next
    setState((s) => ({
      ...s,
      position: simulationQualityRef.current === 'none' ? null : next,
      status: simulationQualityRef.current === 'none' ? 'lost' : 'active',
      lastFixAt: now,
      lastAccuracy: accuracy,
    }))
    void previous
  }, [])

  const setSimulationQuality = useCallback((quality: SimulationQuality) => {
    if (!simulatedRef.current) return
    simulationQualityRef.current = quality
    const now = Date.now()
    const previous = simulatedPositionRef.current
    const accuracy = quality === 'good' ? 8 : quality === 'poor' ? 100 : 1_000
    const next = previous ? { ...previous, accuracy, timestamp: now } : null
    simulatedPositionRef.current = next
    setSimulationQualityState(quality)
    setState((s) => ({
      ...s,
      position: quality === 'none' ? null : next,
      status: quality === 'none' ? 'lost' : 'active',
      error: null,
      lastFixAt: now,
      lastAccuracy: accuracy,
    }))
  }, [])

  const setSimulationSpeed = useCallback((speedKmh: number) => {
    if (!simulatedRef.current) return
    const speed = Math.max(0, Math.min(160, Number.isFinite(speedKmh) ? speedKmh : 0))
    simulationSpeedRef.current = speed
    setSimulationSpeedKmh(speed)
    const previous = simulatedPositionRef.current
    if (!previous) return
    const next = { ...previous, speed: speed / 3.6, timestamp: Date.now() }
    simulatedPositionRef.current = next
    if (simulationQualityRef.current !== 'none') {
      setState((s) => ({ ...s, position: next }))
    }
  }, [])

  const setSimulationHeading = useCallback((heading: number) => {
    if (!simulatedRef.current) return
    const normalized = ((heading % 360) + 360) % 360
    simulationHeadingRef.current = normalized
    setSimulationHeadingState(normalized)
    const previous = simulatedPositionRef.current
    if (!previous) return
    const next = { ...previous, heading: normalized, timestamp: Date.now() }
    simulatedPositionRef.current = next
    if (simulationQualityRef.current !== 'none') {
      setState((s) => ({ ...s, position: next }))
    }
  }, [])

  // Движение симулируется внутри GPS-источника, поэтому все потребители
  // получают одинаковые координаты, скорость, курс и timestamp.
  useEffect(() => {
    if (!simulated || simulationSpeedKmh <= 0 || simulationQuality === 'none') return
    const id = window.setInterval(() => {
      const current = simulatedPositionRef.current
      if (!current || !simulatedRef.current) return
      const next = movePosition(current, simulationSpeedRef.current, simulationHeadingRef.current, 1_000)
      simulatedPositionRef.current = next
      setState((s) => ({
        ...s,
        position: next,
        status: 'active',
        lastFixAt: next.timestamp,
        lastAccuracy: next.accuracy,
      }))
    }, 1_000)
    return () => window.clearInterval(id)
  }, [simulated, simulationSpeedKmh, simulationQuality])

  return {
    ...state,
    start,
    stop,
    simulated,
    simulationQuality,
    simulationSpeedKmh,
    simulationHeading,
    enableSimulation,
    disableSimulation,
    setSimulationPosition,
    setSimulationQuality,
    setSimulationSpeed,
    setSimulationHeading,
  }
}
