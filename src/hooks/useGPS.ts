import { useEffect, useRef, useState, useCallback } from 'react'
import { GPSEngine } from '../engines/gps'
import { Sentry } from '../lib/sentry'
import type { GPSState, GPSPosition, Coords } from '../types/geo'
import { saveLastFix } from '../lib/lastFix'
import { advanceSimulatedPosition } from '../engines/gpsSimulation'
import { predictPosition } from '../engines/locationPredictor'
import { GPS_ACCURACY_POOR_M } from '../engines/gpsQuality'
import { recordTestLog } from '../lib/testLog'

const INITIAL_STATE: GPSState = { position: null, status: 'idle', error: null }
export type SimulationQuality = 'good' | 'poor' | 'none'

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
  const engineGenerationRef = useRef(0)
  const mountedRef = useRef(true)
  const simulatedRef = useRef(false)
  const resumeRealGpsRef = useRef(false)
  const simulatedPositionRef = useRef<GPSPosition | null>(null)
  const simulationQualityRef = useRef<SimulationQuality>('good')
  const simulationSpeedRef = useRef(0)
  const simulationHeadingRef = useRef(0)
  const hbStateAt = useRef(0)
  const lastConfirmedPositionRef = useRef<GPSPosition | null>(null)
  const previousConfirmedPositionRef = useRef<GPSPosition | null>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false; engineRef.current?.stop() }
  }, [])

  const start = useCallback(() => {
    if (engineRef.current || simulatedRef.current) return
    const generation = ++engineGenerationRef.current
    setState((s) => ({ ...s, status: 'acquiring', error: null, startedAt: Date.now() }))
    engineRef.current = new GPSEngine({
      onPosition: (pos: GPSPosition) => {
        if (!mountedRef.current || simulatedRef.current || generation !== engineGenerationRef.current) return
        saveLastFix(pos.lat, pos.lng)
        previousConfirmedPositionRef.current = lastConfirmedPositionRef.current
        lastConfirmedPositionRef.current = pos
        setState((s) => ({ ...s, position: pos, estimatedPosition: null, status: pos.accuracy <= GPS_ACCURACY_POOR_M ? 'active' : 'acquiring', error: pos.accuracy <= GPS_ACCURACY_POOR_M ? null : 'Ищем более точную GPS-позицию', lastFixAt: pos.timestamp, lastAccuracy: pos.accuracy }))
      },
      onHeartbeat: ({ at, accuracy }) => {
        if (!mountedRef.current || simulatedRef.current || generation !== engineGenerationRef.current || at - hbStateAt.current < 3_000) return
        hbStateAt.current = at
        setState((s) => ({ ...s, status: accuracy <= GPS_ACCURACY_POOR_M ? 'active' : 'acquiring', error: accuracy <= GPS_ACCURACY_POOR_M ? null : 'Ищем более точную GPS-позицию', lastFixAt: at, lastAccuracy: accuracy }))
      },
      onError: (status, msg, code) => {
        if (!mountedRef.current || simulatedRef.current || generation !== engineGenerationRef.current) return
        setState((s) => ({
          ...s,
          position: status === 'active' ? s.position : null,
          estimatedPosition: status === 'lost' && lastConfirmedPositionRef.current
            ? predictPosition(lastConfirmedPositionRef.current, Date.now(), previousConfirmedPositionRef.current)
            : null,
          status,
          error: msg,
        }))
        if (status !== 'lost') {
          Sentry.captureMessage(`GPS error: ${msg}`, {
            level: 'warning',
            tags: { op: 'useGPS', gpsStatus: status },
            extra: { geolocationErrorCode: code },
          })
        }
      },
      onSourceError: (sourceError) => {
        const errorType = sourceError.message === 'GPS accuracy unavailable'
          ? 'accuracy_unavailable'
          : sourceError.code === 1 ? 'permission_denied'
          : sourceError.code === 2 ? 'position_unavailable'
          : sourceError.code === 3 ? 'timeout'
          : 'provider_error'
        recordTestLog({ category: 'gps', action: 'gps_source_error', details: {
          source: sourceError.source, errorType, errorCode: sourceError.code ?? null, recoverable: sourceError.recoverable,
        } })
      },
      minDistanceM: 2, minIntervalMs: 1_000,
    })
    engineRef.current.start()
  }, [])

  const stop = useCallback(() => {
    engineGenerationRef.current += 1
    engineRef.current?.stop()
    engineRef.current = null
    simulatedRef.current = false
    resumeRealGpsRef.current = false
    simulatedPositionRef.current = null
    setSimulated(false)
    setSimulationSpeedKmh(0)
    simulationSpeedRef.current = 0
    lastConfirmedPositionRef.current = null
    previousConfirmedPositionRef.current = null
    setState(INITIAL_STATE)
  }, [])

  const enableSimulation = useCallback((initialPosition: Coords) => {
    resumeRealGpsRef.current = engineRef.current !== null
    simulatedRef.current = true
    engineGenerationRef.current += 1
    engineRef.current?.stop()
    engineRef.current = null
    const now = Date.now()
    const position: GPSPosition = {
      ...initialPosition,
      heading: 0,
      speed: 0,
      accuracy: 8,
      timestamp: now,
      timestampOrigin: 'simulated',
      source: 'simulator',
    }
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
    lastConfirmedPositionRef.current = null
    previousConfirmedPositionRef.current = null
    simulationSpeedRef.current = 0
    const shouldResumeRealGps = resumeRealGpsRef.current
    resumeRealGpsRef.current = false
    setSimulated(false)
    setSimulationSpeedKmh(0)
    setState(INITIAL_STATE)
    if (shouldResumeRealGps) start()
  }, [start])

  const setSimulationPosition = useCallback((coords: Coords) => {
    if (!simulatedRef.current) return
    const now = Date.now()
    const accuracy = simulationQualityRef.current === 'good' ? 8 : simulationQualityRef.current === 'poor' ? 100 : 1_000
    const next: GPSPosition = {
      lat: coords.lat,
      lng: coords.lng,
      heading: simulationHeadingRef.current,
      speed: simulationSpeedRef.current / 3.6,
      accuracy,
      timestamp: now,
      timestampOrigin: 'simulated',
      source: 'simulator',
    }
    simulatedPositionRef.current = next
    setState((s) => ({
      ...s,
      position: simulationQualityRef.current === 'none' ? null : next,
      status: simulationQualityRef.current === 'none' ? 'lost' : 'active',
      lastFixAt: now,
      lastAccuracy: accuracy,
    }))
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

  // Краткосрочный dead reckoning: только визуальный marker/спидометр.
  // gps.position остаётся null при потере реального фикса, поэтому события,
  // присутствие, голосование и серверные операции не используют прогноз.
  useEffect(() => {
    if (state.status !== 'lost' || !lastConfirmedPositionRef.current || simulated) return
    const updateEstimate = () => {
      const estimate = predictPosition(lastConfirmedPositionRef.current!, Date.now(), previousConfirmedPositionRef.current)
      setState((current) => ({ ...current, position: null, estimatedPosition: estimate }))
    }
    updateEstimate()
    const id = window.setInterval(updateEstimate, 1_000)
    return () => window.clearInterval(id)
  }, [state.status, simulated])

  // Движение симулируется внутри GPS-источника, поэтому все потребители
  // получают одинаковые координаты, скорость, курс и timestamp.
  useEffect(() => {
    if (!simulated || simulationSpeedKmh <= 0 || simulationQuality === 'none') return
    const id = window.setInterval(() => {
      const current = simulatedPositionRef.current
      if (!current || !simulatedRef.current) return
      const next = advanceSimulatedPosition(current, simulationSpeedRef.current, simulationHeadingRef.current, 1_000)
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
