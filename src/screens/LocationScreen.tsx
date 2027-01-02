
import { useEffect, useCallback, useState, useRef, useMemo } from "react"
import type { CSSProperties } from "react"
import L from "leaflet"
import { LeafletMap, RecenterButton, MAP_MIN_ZOOM, MAP_MAX_ZOOM, clampZoom } from "../components/map/LeafletMap"
import { AddEventSheet } from "../components/map/AddEventSheet"
import { snapToRoad, type SnapResult } from "../lib/roadSnap"
import { EventDetailSheet } from "../components/map/EventDetailSheet"
import { EventAheadAlert } from "../components/map/EventAheadAlert"
import { MapHUD, AddEventFAB, ZoomControls } from "../components/map/MapHUD"
import { ZoomPercentBadge } from "../components/map/ZoomPercentBadge"
import { Speedometer } from "../components/map/Speedometer"
// Поиск адреса временно скрыт с фронтенда (заход 27, AGENT_LOG.md) — пока
// нет голосовой навигации по маршруту, он не нужен. Компонент и его логика
// не удалены, импорт закомментирован, чтобы легко вернуть одной строкой.
// import { MapSearch } from "../components/map/MapSearch"
import { NavigationPanel } from "../components/map/NavigationPanel"
import { CitySelectAlert } from "../components/map/CitySelectAlert"
import { HomeScreenGate } from "../components/map/HomeScreenGate"
import { LocationAccessBanner } from "../components/map/LocationAccessBanner"
import { fetchIpLocation } from "../lib/ipLocation"
import { useIdleTimer } from "../hooks/useIdleTimer"
import { COLORS, TAB_HEIGHT } from "../components/ui/tokens"
import { useGPS } from "../hooks/useGPS"
import { isNativeLocationRuntime, requestNativeLocationPermission } from "../engines/nativeLocationSource"
import { useMapEvents } from "../hooks/useMapEvents"
import { usePresence } from "../hooks/usePresence"
import { useNearbyEventCounts } from "../hooks/useNearbyEventCounts"
import { loadLastFix } from "../lib/lastFix"
import { useEventsAhead } from "../hooks/useEventsAhead"
import { useProximityAlerts } from "../hooks/useProximityAlerts"
import { useRoadSnappedPosition } from "../hooks/useRoadSnappedPosition"
import { haversineMetres } from "../engines/haversine"
import { ProximityToast } from "../components/map/ProximityToast"
import { useSpeedLimit } from "../hooks/useSpeedLimit"
import { useRoute, type Route } from "../hooks/useRoute"
import { useAverageSpeedZone } from "../hooks/useAverageSpeedZone"
import { useWakeLock } from "../hooks/useWakeLock"
import { getTrackLocation, getKeepScreenOn, getZoomOffset } from "../lib/settings"
import { autoZoom } from "../engines/autoZoom"
import { canCreateManualEvent, gpsQuality } from "../engines/gpsQuality"
import { getMapDisplayPosition } from "../engines/gpsDisplayPosition"
import { useOsmCameras } from "../hooks/useOsmCameras"
import { useOsmSpeedZones } from "../hooks/useOsmSpeedZones"
import { LocationPermissionGate } from "../components/map/LocationPermissionGate"
import type { RoadEvent, EventType } from "../types/event"
import type { Coords } from "../types/geo"
import type { AuthState } from "../types/user"
import { Sentry } from "../lib/sentry"
import { recordTestLog } from "../lib/testLog"
import { isInsideTelegram, getTelegramWebApp, checkHomeScreenStatus, addToHomeScreen, getTelegramLocationAccess, openTelegramLocationSettings } from "../lib/telegram"

const DEFAULT_CENTER: Coords = { lat: 55.7558, lng: 37.6176 }
const NO_EVENTS: RoadEvent[] = []
const EVENT_VISIBILITY_RADIUS_M = 500

// Состояние гейтов живёт на уровне модуля — на время сессии (до перезагрузки
// Mini App), НЕ в localStorage (заход 36). Карта размонтируется при смене
// вкладки, и без этого гейты показывались бы заново при каждом возврате.
let sessionLocationGate: 'granted' | null = null
let sessionHomePromptChecked = false

interface LocationScreenProps {
  // Статус анонимного входа из корневого AuthProvider (см. App.tsx) — пока
  // не 'authenticated', создание событий заблокировано на уровне UI, чтобы
  // не ловить "Not authenticated" от RPC в короткое окно до входа.
  authStatus: AuthState['status']
}

export function LocationScreen({ authStatus }: LocationScreenProps) {
  const gps = useGPS()
  // Render the live GPS fix immediately. Road matching refines the marker
  // asynchronously, but remains a separate gate for road events and alerts.
  const roadMatch = useRoadSnappedPosition(gps.position, gps.simulated)
  const mapDisplayPosition = getMapDisplayPosition(
    gps.position, roadMatch.position, roadMatch.status, gps.simulated,
  )
  const roadConfirmed = gps.simulated || roadMatch.status === 'on-road'
  const gpsRef = useRef(gps)
  gpsRef.current = gps
  const authStatusRef = useRef(authStatus)
  authStatusRef.current = authStatus
  const currentGpsQuality = gpsQuality(gps, Date.now())
  const canCreateEvent = authStatus === 'authenticated' && canCreateManualEvent(gps, Date.now(), gps.simulated)
  const [simulatorPanel, setSimulatorPanel] = useState<'open' | 'minimized' | 'closed'>('open')
  const mapRef = useRef<L.Map | null>(null)

  useEffect(() => {
    recordTestLog({ category: 'gps', action: 'gps_status_changed', screen: 'map', details: { gpsStatus: gps.status } })
  }, [gps.status])

  useEffect(() => {
    const position = gps.position
    const source = position?.source
    if (!position || !source) return
    recordTestLog({
      category: 'gps',
      action: 'gps_source_selected',
      screen: 'map',
      details: {
        source,
        timestampOrigin: position.timestampOrigin ?? 'unknown',
        accuracyM: Math.round(position.accuracy),
        speedMps: Number(position.speed.toFixed(2)),
      },
    })
  }, [gps.position?.source, gps.position?.accuracy, gps.position?.timestampOrigin])

  useEffect(() => {
    recordTestLog({ category: 'gps', action: 'gps_quality_changed', screen: 'map', details: {
      gpsQuality: currentGpsQuality,
      gpsStatus: gps.status,
      accuracyM: Math.round(gps.lastAccuracy ?? gps.position?.accuracy ?? 0),
    } })
  }, [currentGpsQuality, gps.status, gps.lastAccuracy])

  const lastGpsLogRef = useRef<{ lat: number; lng: number; at: number } | null>(null)
  useEffect(() => {
    const position = gps.position
    if (!position) return
    const previous = lastGpsLogRef.current
    if (!previous) {
      lastGpsLogRef.current = { lat: position.lat, lng: position.lng, at: position.timestamp }
      recordTestLog({ category: 'gps', action: 'gps_first_fix', screen: 'map', details: { result: 'received', source: position.source ?? 'unknown', accuracyM: Math.round(position.accuracy), durationMs: gps.startedAt ? Math.max(0, position.timestamp - gps.startedAt) : null } })
      return
    }
    const toRad = (value: number) => value * Math.PI / 180
    const dLat = toRad(position.lat - previous.lat)
    const dLng = toRad(position.lng - previous.lng)
    const a = Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(previous.lat)) * Math.cos(toRad(position.lat)) * Math.sin(dLng / 2) ** 2
    const distanceM = 6_371_000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
    const elapsedMs = position.timestamp - previous.at
    if (distanceM < 100 && elapsedMs < 30_000) return
    recordTestLog({
      category: 'gps',
      action: 'gps_position_progress',
      screen: 'map',
      details: {
        distanceBand: distanceM < 100 ? 'under_100m' : distanceM < 500 ? '100_500m' : 'over_500m',
        durationMs: Math.max(0, Math.min(elapsedMs, 120_000)),
      },
    })
    lastGpsLogRef.current = { lat: position.lat, lng: position.lng, at: position.timestamp }
  }, [gps.position?.lat, gps.position?.lng, gps.position?.timestamp])

  // Гейт Да/Нет — только внутри Telegram Mini App (см. AGENT_LOG.md заход 25).
  // Вне Telegram (веб на Cloudflare Pages, Capacitor Android) поведение не
  // меняется: геолокация запускается автоматически, как было раньше.
  const [gateState, setGateState] = useState<'pending' | 'granted' | 'denied'>(
    () => sessionLocationGate ?? (isInsideTelegram() || isNativeLocationRuntime() ? 'pending' : 'granted')
  )

  // Запрос "Добавить на главный экран?" (заход 34) — после гейта геолокации,
  // только в Telegram и только если ярлык ещё не добавлен / API поддерживается.
  // "Нет" — закрывает окно до следующего запуска, дальше всё как раньше.
  const [homePromptOpen, setHomePromptOpen] = useState(false)
  useEffect(() => {
    if (gateState !== 'granted' || !isInsideTelegram() || sessionHomePromptChecked) return
    sessionHomePromptChecked = true
    const platform = getTelegramWebApp()?.platform
    // Temporary mobile UX stub: do not interrupt the map with an
    // "Add to home screen?" modal on iOS/Android Telegram clients.
    if (platform === 'ios' || platform === 'android') {
      setHomePromptOpen(false)
      return
    }
    let alive = true
    checkHomeScreenStatus().then((status) => {
      if (alive && (status === 'missed' || status === 'unknown')) setHomePromptOpen(true)
    })
    return () => { alive = false }
  }, [gateState])
  const handleHomeAllow = useCallback(() => { setHomePromptOpen(false); addToHomeScreen() }, [])
  const handleHomeDeny = useCallback(() => setHomePromptOpen(false), [])

  // Переключатели из Профиля (заход 35). Вкладки Карта/Профиль взаимоисключающие
  // (App.tsx), поэтому значения читаются при открытии Карты.
  const [trackLocation] = useState(getTrackLocation)
  const [keepScreenOn] = useState(getKeepScreenOn)

  useEffect(() => {
    if (gateState !== 'granted' || !trackLocation) return
    gps.start()
    return () => gps.stop()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gateState, trackLocation])

  const handleAllowLocation = useCallback(async () => {
    // Native Android permission запрашивается только из явного tap пользователя.
    if (isNativeLocationRuntime() && !(await requestNativeLocationPermission())) {
      // Keep the permission gate visible so the user can retry after enabling
      // location services or changing the Android app permission.
      return
    }
    // Telegram permission — отдельное разрешение бота; браузерный запрос запускаем
    // в том же пользовательском жесте, чтобы WebView показал системный prompt.
    const access = getTelegramLocationAccess()
    if (isInsideTelegram() && (!access || !access.granted)) openTelegramLocationSettings()
    gps.start()
    sessionLocationGate = 'granted'
    setGateState('granted')
  }, [gps.start])
  const handleGpsRetry = useCallback(async () => {
    if (isNativeLocationRuntime() && !(await requestNativeLocationPermission())) return
    const access = getTelegramLocationAccess()
    if (isInsideTelegram() && (!access || !access.granted)) openTelegramLocationSettings()
    gps.stop()
    gps.start()
  }, [gps.stop, gps.start])

  const handleDenyLocation = useCallback(() => {
    setGateState('denied')
    if (!isInsideTelegram()) return
    try {
      getTelegramWebApp()?.close()
    } catch {
      // Если закрыть Mini App не удалось, остаёмся на блокирующем экране.
    }
  }, [])

  // Стартовый центр — последняя известная позиция (заход 46), иначе Москва.
  const [startCenter] = useState<Coords>(() => loadLastFix() ?? DEFAULT_CENTER)
  const mapCenterRef = useRef<Coords>(startCenter)
  const [mapCenter, setMapCenter] = useState<Coords>(startCenter)
  const [zoom, setZoom] = useState(14)

  const { events, eventsLoaded, createEvent, voteOnEvent, confirmEventRelevant, creating } = useMapEvents(null, gps.simulated ? 'test' : 'real')
  const { onlineUsers, onlineCount } = usePresence(gps.position, gps.simulated, currentGpsQuality)
  const osmZones = useOsmSpeedZones(mapCenter)
  const combinedEvents = useMemo(() => [...events, ...osmZones], [events, osmZones])
  // Road-event markers, camera markers, counters and new alert candidates use a 500 m radius.
  // Already queued alerts remain governed by the authoritative event snapshot.
  // GPS TEST bypasses road matching but keeps the same radius.
  const eventsWithin500m = useMemo(() => {
    if (!roadConfirmed || !gps.position) return NO_EVENTS
    return combinedEvents.filter((event) =>
      haversineMetres(gps.position!.lat, gps.position!.lng, event.lat, event.lng) <= EVENT_VISIBILITY_RADIUS_M)
  }, [roadConfirmed, gps.position?.lat, gps.position?.lng, combinedEvents])
  const proximityPosition = roadConfirmed ? gps.position : null
  const proximity = useProximityAlerts(proximityPosition, eventsWithin500m, gps.simulated, eventsLoaded && roadConfirmed)
  const ahead = useEventsAhead(
    proximityPosition,
    eventsWithin500m,
    eventsLoaded && roadConfirmed && !!gps.position,
    events,
  )
  const dismiss = useCallback((eventId?: string) => {
    ahead.dismiss(eventId)
    proximity.dismiss(eventId)
  }, [ahead.dismiss, proximity.dismiss])
  const speedLimit = useSpeedLimit(gps.position)
  const allOsmCameras = useOsmCameras(mapCenter)
  const osmCameras = useMemo(() => {
    if (!roadConfirmed || !gps.position) return []
    return allOsmCameras.filter((camera) =>
      haversineMetres(gps.position!.lat, gps.position!.lng, camera.lat, camera.lng) <= EVENT_VISIBILITY_RADIUS_M)
  }, [roadConfirmed, gps.position?.lat, gps.position?.lng, allOsmCameras])
  const eventCounts = useNearbyEventCounts(
    roadConfirmed ? gps.position : null,
    events,
    osmCameras,
    EVENT_VISIBILITY_RADIUS_M,
  )
  const {
    routes, activeRoute, loading: routeLoading, selecting,
    buildRoute, selectRoute, clearRoute, checkDeviation, updateProgress,
  } = useRoute()

  useAverageSpeedZone(roadConfirmed ? gps.position : null, eventsWithin500m)
  // Не гасить экран, пока открыта Карта (заход 35) — управляется переключателем
  // "Не выключать экран" в Профиле (по умолчанию вкл). Раньше держался только
  // при построенном маршруте.
  useWakeLock(keepScreenOn)

  // Затемнение второстепенных кнопок (зум/GPS) без тапа по экрану 7 сек (заход 35; было 30) —
  // карта остаётся чистой на весь экран (заход 27, AGENT_LOG.md).
  const idle = useIdleTimer(7_000)

  // Алерт выбора города (заход 28, исправление по правке Alex — заход 27
  // делал лишнее: кнопку на экране и перенос камеры на город, этого не
  // просили). Теперь строго по ТЗ: появляется один раз сам, через 5 сек
  // после открытия карты, сам закрывается через 5 сек, если нет ответа.
  // Камера НИКОГДА не переключается на город — всегда следует GPS, как и
  // раньше. Выбор только запоминает, какие города отмечены (на будущее —
  // под какие города "грузить" данные), саму карту не трогает.
  const [citySelectOpen, setCitySelectOpen] = useState(false)
  useEffect(() => {
    if (gateState !== 'granted') return
    if (localStorage.getItem('citySelection_v1') !== null) return
    const openTimer = setTimeout(() => setCitySelectOpen(true), 5_000)
    return () => clearTimeout(openTimer)
  }, [gateState])

  useEffect(() => {
    if (!citySelectOpen) return
    const closeTimer = setTimeout(() => setCitySelectOpen(false), 5_000)
    return () => clearTimeout(closeTimer)
  }, [citySelectOpen])

  const applyCitySelection = useCallback((cityIds: string[]) => {
    localStorage.setItem('citySelection_v1', JSON.stringify(cityIds))
    setCitySelectOpen(false)
  }, [])

  const closeCitySelect = useCallback(() => {
    setCitySelectOpen(false)
  }, [])

  const [autoCenter, setAutoCenter] = useState(true)
  const [pendingCoords, setPendingCoords] = useState<Coords | null>(null)
  // Раньше selectedEvent был "замороженным" снимком RoadEvent на момент
  // клика по маркеру — не связан с realtime-обновлениями events, поэтому
  // ни удаление события на сервере, ни чужие голоса сюда не долетали.
  // Теперь храним только id, сам объект — деривация из combinedEvents
  // (того же списка, что уже рисует маркеры и обновляется через
  // useMapEvents/postgres_changes), поэтому обе проблемы чинятся сами.
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null)
  const selectedEvent = selectedEventId
    ? combinedEvents.find((e) => e.id === selectedEventId) ?? null
    : null
  const [addSheetOpen, setAddSheetOpen] = useState(false)
  const [destination, setDestination] = useState<Coords | null>(null)

  // Навигация — checkDeviation + updateProgress
  useEffect(() => {
    if (!gps.position || !activeRoute) return
    void checkDeviation(gps.position.lat, gps.position.lng)
    void updateProgress(gps.position.lat, gps.position.lng)
  }, [gps.position?.lat, gps.position?.lng]) // eslint-disable-line react-hooks/exhaustive-deps

  // Заход 57: нет GPS и нет последней позиции → через 4 с приблизительный центр карты по IP
  // (город), чтобы не открывалась Москва для всех. Только если пользователь карту не двигал
  // и фикс GPS так и не пришёл. autoCenter возвращаем в true — иначе первый фикс GPS
  // не центрировал бы карту (LeafletMap центрирует только при autoCenter).
  const hadLastFix = useRef(loadLastFix() !== null)
  const gpsPosRef = useRef(gps.position)
  gpsPosRef.current = gps.position
  const ipTriedRef = useRef(false)
  useEffect(() => {
    if (gateState !== 'granted' || hadLastFix.current || ipTriedRef.current) return
    const id = setTimeout(async () => {
      if (ipTriedRef.current || gpsPosRef.current) return
      ipTriedRef.current = true
      const c = await fetchIpLocation()
      const map = mapRef.current
      if (!c || !map || gpsPosRef.current) return
      const cur = mapCenterRef.current
      if (cur.lat !== startCenter.lat || cur.lng !== startCenter.lng) return // карту уже двигали
      map.setView([c.lat, c.lng], 11, { animate: false })
      setAutoCenter(true)
    }, 4_000)
    return () => clearTimeout(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gateState])

  const handleMapClick = useCallback((lat: number, lng: number) => {
    if (selectedEvent || selecting) return
    if (authStatus !== 'authenticated') return // идёт анонимный вход — пока нельзя
    setPendingCoords({ lat, lng })
    setAddSheetOpen(true)
    setAutoCenter(false)
  }, [selectedEvent, selecting, authStatus])

  const handleMapMove = useCallback((center: Coords, userInitiated = true) => {
    mapCenterRef.current = center
    setMapCenter(center)
    // Programmatic GPS-follow movement updates the visible map area, but must
    // never disable GPS follow. Only a deliberate user pan suspends it.
    if (!userInitiated) return
    setAutoCenter(false)
    if (gps.simulated) gps.setSimulationPosition(center)
  }, [gps.simulated, gps.setSimulationPosition])

  const handleGpsSimulationToggle = useCallback(() => {
    if (gps.simulated) {
      setSimulatorPanel('open')
      return
    }
    gps.enableSimulation(mapCenterRef.current)
    setSimulatorPanel('open')
    setAutoCenter(false)
    setAddSheetOpen(false)
    setPendingCoords(null)
    setSelectedEventId(null)
  }, [gps.simulated, gps.enableSimulation])

  const handleGpsSimulationStop = useCallback(() => {
    gps.disableSimulation()
    setSimulatorPanel('closed')
    setAutoCenter(true)
  }, [gps.disableSimulation])

  const handleEventClick = useCallback((ev: RoadEvent) => {
    if (selecting) return
    setSelectedEventId(ev.id); setAddSheetOpen(false)
  }, [selecting])

  const handleCreateEvent = useCallback(async (
    type: EventType,
    coords: Coords,
    options?: { description?: string; heading?: number; endLat?: number; endLng?: number; zoneLimitKmh?: number }
  ): Promise<boolean> => {
    const hasValidFix = () => authStatusRef.current === 'authenticated' &&
      canCreateManualEvent(gpsRef.current, Date.now(), gpsRef.current.simulated)
    if (!hasValidFix()) {
      recordTestLog({ category: 'business', action: 'event_create_blocked', screen: 'map', details: { result: 'gps_or_telegram_auth_not_ready' } })
      return false
    }
    recordTestLog({ category: 'business', action: 'event_create_started', screen: 'map', details: { eventType: type, source: gpsRef.current.simulated ? 'simulator' : 'gps' } })
    try {
      // Every event coordinate must resolve to a mapped road, including GPS TEST.
      // Keep the same bounded 200m policy in both modes: never persist an
      // unsnapped point in a yard, forest, building or water.
      const snappedStart = await snapToRoad(coords, 200)
      if (!snappedStart) {
        recordTestLog({
          category: 'business',
          action: 'event_create_failed',
          screen: 'map',
          details: { eventType: type, source: gpsRef.current.simulated ? 'simulator' : 'gps', result: 'road_not_found_or_snap_unavailable' },
        })
        return false
      }

      let snappedEnd: SnapResult | undefined
      if (type === 'speed_zone') {
        if (!Number.isFinite(options?.endLat) || !Number.isFinite(options?.endLng)) {
          recordTestLog({ category: 'business', action: 'event_create_failed', screen: 'map', details: { eventType: type, result: 'speed_zone_end_missing' } })
          return false
        }
        const result = await snapToRoad({ lat: options!.endLat!, lng: options!.endLng! }, 200)
        if (!result) {
          recordTestLog({ category: 'business', action: 'event_create_failed', screen: 'map', details: { eventType: type, result: 'speed_zone_end_road_not_found' } })
          return false
        }
        snappedEnd = result
      }

      if (!hasValidFix()) {
        recordTestLog({ category: 'business', action: 'event_create_blocked', screen: 'map', details: { result: 'gps_lost_before_commit' } })
        return false
      }
      recordTestLog({
        category: 'business',
        action: 'event_road_snap_succeeded',
        screen: 'map',
        details: {
          eventType: type,
          source: gpsRef.current.simulated ? 'simulator' : 'gps',
          startOffsetM: Math.round(snappedStart.distanceM),
          startRoad: snappedStart.roadName,
          endOffsetM: snappedEnd ? Math.round(snappedEnd.distanceM) : null,
        },
      })
      await createEvent({
        type, lat: snappedStart.lat, lng: snappedStart.lng,
        description: options?.description,
        heading: options?.heading,
        endLat: snappedEnd?.lat,
        endLng: snappedEnd?.lng,
        zoneLimitKmh: options?.zoneLimitKmh,
      })
    } catch (e) {
      recordTestLog({ category: 'business', action: 'event_create_failed', screen: 'map', details: { eventType: type, result: 'error' } })
      Sentry.captureException(e, { tags: { op: 'LocationScreen.handleCreateEvent' } })
      return false
    }
    recordTestLog({ category: 'business', action: 'event_create_succeeded', screen: 'map', details: { eventType: type, result: 'success' } })
    setAddSheetOpen(false); setPendingCoords(null)
    return true
  }, [createEvent])

  const handleVote = useCallback(async (eventId: string, vote: "yes" | "no"): Promise<boolean> => {
    recordTestLog({ category: "business", action: "event_vote_started", screen: "map", details: { target: vote } })
    const accepted = await voteOnEvent(eventId, vote)
    recordTestLog({
      category: 'business',
      action: accepted ? 'event_vote_succeeded' : 'event_vote_failed',
      screen: 'map',
      details: { target: vote, result: accepted ? 'success' : 'rate_limited_or_unverified' },
    })
    return accepted
  }, [voteOnEvent])

  const handleConfirmRelevant = useCallback(async (eventId: string): Promise<boolean> => {
    const accepted = await confirmEventRelevant(eventId)
    recordTestLog({
      category: 'business',
      action: accepted ? 'event_confirm_succeeded' : 'event_confirm_failed',
      screen: 'map',
      details: { result: accepted ? 'success' : 'cooldown_or_unverified' },
    })
    return accepted
  }, [confirmEventRelevant])

  const handleFABPress = useCallback(() => {
    if (selecting || !canCreateEvent || !gps.position) return
    const center = { lat: gps.position.lat, lng: gps.position.lng }
    setPendingCoords(center); setAddSheetOpen(true)
  }, [canCreateEvent, gps.position, selecting])

  const handleRecenter = useCallback(() => {
    const map = mapRef.current; if (!map) return
    if (gps.position) {
      // Зум как в навигаторе (заход 38): по текущей скорости + смещение пользователя.
      autoZoom.reset(gps.position.speed * 3.6)
      const z = clampZoom(autoZoom.targetZoom(map.getSize().x, gps.position.lat) + getZoomOffset())
      autoZoom.markProgrammatic()
      map.setView([gps.position.lat, gps.position.lng], z, { animate: true, duration: 0.6 })
    }
    setAutoCenter(!gps.simulated)
  }, [gps.position, gps.simulated])

  // Авто-возврат камеры на позицию — как в навигаторе (заход 31,
  // AGENT_LOG.md): если пользователь увёл карту вручную (autoCenter стал
  // false — см. handleMapMove/handleMapClick) и 5 сек не трогает экран,
  // карта сама возвращается на GPS-позицию (handleRecenter). Пока открыта
  // форма создания события или карточка события — не дёргаем карту.
  const idleForRecenter = useIdleTimer(5_000)
  useEffect(() => {
    if (!idleForRecenter || gps.simulated) return
    if (autoCenter) return
    if (addSheetOpen || selectedEventId) return
    handleRecenter()
  }, [idleForRecenter]) // eslint-disable-line react-hooks/exhaustive-deps

  const handleZoomIn = useCallback(() => mapRef.current?.zoomIn(), [])
  const handleZoomOut = useCallback(() => mapRef.current?.zoomOut(), [])

  const handleSearchSelect = useCallback(async (coords: Coords) => {
    setDestination(coords)
    const from = gps.position
      ? { lat: gps.position.lat, lng: gps.position.lng }
      : mapCenterRef.current
    await buildRoute(from, coords)
    setAutoCenter(false)
  }, [gps.position, buildRoute])

  const handleRouteClick = useCallback((route: Route) => {
    selectRoute(route)
  }, [selectRoute])

  const handleClearRoute = useCallback(() => {
    clearRoute(); setDestination(null)
  }, [clearRoute])

  const displaySpeed = gps.position
    ? (currentGpsQuality === 'good' ? gps.position : null)
    : gps.estimatedPosition
  const speedKmh = displaySpeed ? displaySpeed.speed * 3.6 : 0
  // A queued alert is modal and must not be hidden by map sheets or route selection.
  const alertVisible = proximity.alerts.length > 0 || ahead.alerts.length > 0
  const navActive = !!activeRoute && !alertVisible && !selecting
  const showRouteTip = selecting && routes.length > 1

  const wrapStyle: CSSProperties = {
    position: "fixed", top: 0, left: 0, right: 0,
    bottom: TAB_HEIGHT, backgroundColor: COLORS.bg, overflow: "hidden",
  }

  if (gateState === 'pending') {
    return <LocationPermissionGate onAllow={handleAllowLocation} onDeny={handleDenyLocation} />
  }
  if (gateState === 'denied') {
    if (isNativeLocationRuntime()) {
      return (
        <div style={{ ...wrapStyle, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 16, padding: 24 }}>
          <div style={{ color: COLORS.textPrimary, fontSize: 16, textAlign: "center" }}>Для работы карты разреши геолокацию в настройках Android.</div>
          <button onClick={handleAllowLocation} style={{ padding: "12px 20px", borderRadius: 12, border: 0, background: COLORS.accent, color: "#0F0F0F", fontWeight: 700 }}>Проверить разрешение ещё раз</button>
        </div>
      )
    }
    return (
      <div style={{ ...wrapStyle, display: "flex", alignItems: "center", justifyContent: "center" }}>
        <div style={{ color: COLORS.textSecond, fontSize: 15 }}>Закрываем…</div>
      </div>
    )
  }

  return (
    <div style={wrapStyle}>
      <LeafletMap
        position={mapDisplayPosition}
        gpsQuality={currentGpsQuality}
        simulationMode={gps.simulated}
        simulationFollow={gps.simulated && gps.simulationSpeedKmh > 0}
        events={eventsWithin500m}
        onlineUsers={onlineUsers}
        osmCameras={osmCameras}
        autoCenter={autoCenter}
        routes={routes}
        activeRoute={activeRoute}
        destination={destination}
        selecting={selecting}
        onMapClick={handleMapClick}
        onMapMove={handleMapMove}
        onZoomChange={setZoom}
        onEventClick={handleEventClick}
        onRouteClick={handleRouteClick}
        mapRef={mapRef}
      />

      {showRouteTip && (
        <div style={{
          position: "absolute", bottom: 100, left: "50%", transform: "translateX(-50%)",
          backgroundColor: "rgba(15,15,15,0.92)", borderRadius: 24,
          padding: "10px 20px", color: "#fff", fontSize: 14, fontWeight: 600,
          zIndex: 460, whiteSpace: "nowrap",
          backdropFilter: "blur(8px)", boxShadow: "0 4px 16px rgba(0,0,0,0.4)",
          display: "flex", alignItems: "center", gap: 8,
        }}>
          <span>👆</span>
          <span>Нажмите на маршрут для выбора</span>
          <button onClick={handleClearRoute} style={{ marginLeft: 8, background: "none", border: "none", color: "rgba(255,255,255,0.6)", fontSize: 16, cursor: "pointer", lineHeight: 1 }}>✕</button>
        </div>
      )}

      {navActive && (
        <NavigationPanel route={activeRoute} position={gps.position} onClear={handleClearRoute} />
      )}

      {/* Поиск адреса скрыт (заход 27) — см. комментарий у импорта выше.
      {!alertVisible && !navActive && !selecting && (
        <MapSearch onSelect={handleSearchSelect} />
      )}
      */}

      <LocationAccessBanner />

      {!gps.simulated && roadMatch.status === 'off-road' && (
        <div role="status" style={{
          position: "absolute", top: 12, left: "50%", transform: "translateX(-50%)",
          zIndex: 900, maxWidth: "calc(100% - 32px)", padding: "10px 16px",
          borderRadius: 12, background: "rgba(153, 27, 27, 0.96)", color: "#fff",
          fontSize: 13, fontWeight: 700, textAlign: "center",
          boxShadow: "0 3px 12px rgba(0,0,0,0.3)", pointerEvents: "none",
        }}>
          Вы удалились от дороги — показ событий недоступен
        </div>
      )}
      {!gps.simulated && roadMatch.status === 'unavailable' && gps.position && (
        <div role="status" style={{
          position: "absolute", top: 12, left: "50%", transform: "translateX(-50%)",
          zIndex: 900, maxWidth: "calc(100% - 32px)", padding: "10px 16px",
          borderRadius: 12, background: "rgba(120, 53, 15, 0.96)", color: "#fff",
          fontSize: 13, fontWeight: 700, textAlign: "center",
          boxShadow: "0 3px 12px rgba(0,0,0,0.3)", pointerEvents: "none",
        }}>
          Не удалось подтвердить положение на дороге — показ событий временно недоступен
        </div>
      )}

      {homePromptOpen && <HomeScreenGate onAllow={handleHomeAllow} onDeny={handleHomeDeny} />}

      {citySelectOpen && (
        <CitySelectAlert onConfirm={applyCitySelection} onClose={closeCitySelect} />
      )}

      {alertVisible && (proximity.alerts.length > 0
        ? <ProximityToast alerts={proximity.alerts} onVote={handleVote} onDismiss={dismiss} />
        : <EventAheadAlert alerts={ahead.alerts} onVote={handleVote} onDismiss={dismiss} />
      )}

      {!alertVisible && !activeRoute && !selecting && (
        <MapHUD gps={gps} counts={eventCounts} onlineCount={onlineCount} onGpsRetry={!gps.simulated ? handleGpsRetry : undefined} />
      )}

      {speedKmh > 2 && !alertVisible && (
        <Speedometer speedKmh={speedKmh} limitKmh={speedLimit} estimated={!gps.position && !!gps.estimatedPosition} />
      )}

      {routeLoading && (
        <div style={{
          position: "absolute", top: "50%", left: "50%", transform: "translate(-50%,-50%)",
          backgroundColor: "rgba(15,15,15,0.92)", borderRadius: 16,
          padding: "16px 24px", color: "#fff", fontSize: 15, fontWeight: 600,
          zIndex: 600, backdropFilter: "blur(8px)",
          display: "flex", alignItems: "center", gap: 12,
        }}>
          <span style={{ fontSize: 24 }}>🗺️</span>
          <span>Строю маршрут...</span>
        </div>
      )}

      {/* Кнопки зума +/- убраны с экрана (заход 31, AGENT_LOG.md) — по
          просьбе Alex. ZoomControls не удалён — закомментирован, возврат
          одной строкой при необходимости. Пинч-зум на тач-экранах и так
          работает штатно через сам Leaflet, им управлять не требуется. */}
      {/*
      <div style={{ opacity: idle ? 0.25 : 1, transition: "opacity 0.5s ease" }}>
        <ZoomControls zoom={zoom} minZoom={MAP_MIN_ZOOM} maxZoom={MAP_MAX_ZOOM} onZoomIn={handleZoomIn} onZoomOut={handleZoomOut} />
      </div>
      */}
      {/* Кнопка GPS/recenter возвращена (заход 31) — затемняется без тапа
          30 сек, как и раньше (заход 27). */}


      {gps.simulated && (
        <div
          aria-label="Симулируемая позиция"
          style={{
            position: "fixed", left: "50%", top: "calc(50vh - 28px)",
            transform: "translate(-50%, -50%)", width: 80, height: 80,
            zIndex: 2600, pointerEvents: "none",
            filter: "drop-shadow(0 2px 4px rgba(0,0,0,0.65))",
          }}
        >
          <svg width={80} height={80} viewBox="0 0 40 40">
            <g transform={`rotate(${gps.simulationHeading}, 20, 20)`}>
              <polygon points="20,4 28,32 20,26 12,32" fill="#EF4444" stroke="white" strokeWidth="1.5" />
            </g>
            <circle cx="20" cy="20" r="5" fill="#EF4444" stroke="white" strokeWidth="2" />
          </svg>
        </div>
      )}

      {gps.simulated && simulatorPanel === 'open' && (
        <div style={{
          position: "fixed", right: 12,
          bottom: "calc(56px + env(safe-area-inset-bottom, 0px) + 184px)",
          width: 232, maxWidth: "calc(100vw - 24px)",
          padding: 12, borderRadius: 14, zIndex: 2500,
          background: "rgba(15,15,15,0.94)", color: "#fff",
          border: "1px solid rgba(239,68,68,0.65)",
          boxShadow: "0 4px 16px rgba(0,0,0,0.35)",
          backdropFilter: "blur(8px)", fontSize: 12,
        }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 8 }}>
            <div style={{ fontWeight: 800, color: "#FCA5A5" }}>
              GPS TEST · {gps.simulationQuality.toUpperCase()}
            </div>
            <div style={{ display: "flex", gap: 4 }}>
              <button
                type="button"
                aria-label="Свернуть GPS Simulator"
                onClick={() => setSimulatorPanel('minimized')}
                style={{ width: 28, height: 28, padding: 0, border: 0, borderRadius: 7, background: "transparent", color: "#fff", fontSize: 20, lineHeight: 1 }}
              >−</button>
              <button
                type="button"
                aria-label="Закрыть панель GPS Simulator"
                onClick={() => setSimulatorPanel('closed')}
                style={{ width: 28, height: 28, padding: 0, border: 0, borderRadius: 7, background: "transparent", color: "#fff", fontSize: 18, lineHeight: 1 }}
              >×</button>
            </div>
          </div>
          <div style={{ display: "flex", gap: 5, marginBottom: 10 }}>
            {(["good", "poor", "none"] as const).map((quality) => (
              <button
                key={quality}
                onClick={() => gps.setSimulationQuality(quality)}
                style={{
                  flex: 1, padding: "6px 3px", borderRadius: 7,
                  border: "1px solid rgba(255,255,255,0.2)",
                  background: gps.simulationQuality === quality ? "#B91C1C" : "#333",
                  color: "#fff", fontSize: 11, fontWeight: 700,
                }}
              >{quality.toUpperCase()}</button>
            ))}
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
            <span>Скорость</span><strong>{Math.round(gps.simulationSpeedKmh)} км/ч</strong>
          </div>
          <input
            aria-label="Скорость GPS Simulator"
            type="range" min="0" max="160" step="5"
            value={gps.simulationSpeedKmh}
            onChange={(event) => gps.setSimulationSpeed(Number(event.target.value))}
            style={{ width: "100%", margin: "2px 0 8px", accentColor: "#EF4444" }}
          />
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
            <button
              onClick={() => gps.setSimulationSpeed(0)}
              style={{ flex: 1, padding: "6px 8px", borderRadius: 7, border: 0, background: "#444", color: "#fff", fontWeight: 700 }}
            >СТОП</button>
            <button
              onClick={() => gps.setSimulationHeading(gps.simulationHeading - 45)}
              aria-label="Повернуть курс влево"
              style={{ padding: "6px 10px", borderRadius: 7, border: 0, background: "#333", color: "#fff" }}
            >↶</button>
            <span style={{ minWidth: 42, textAlign: "center" }}>{Math.round(gps.simulationHeading)}°</span>
            <button
              onClick={() => gps.setSimulationHeading(gps.simulationHeading + 45)}
              aria-label="Повернуть курс вправо"
              style={{ padding: "6px 10px", borderRadius: 7, border: 0, background: "#333", color: "#fff" }}
            >↷</button>
          </div>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: 8, gap: 8 }}>
            <span style={{ color: "#D4D4D4", fontSize: 11 }}>Перетаскивайте карту для перемещения тестовой позиции.</span>
            <button
              type="button"
              onClick={handleGpsSimulationStop}
              style={{ flexShrink: 0, padding: "6px 9px", borderRadius: 7, border: "1px solid #FCA5A5", background: "#7F1D1D", color: "#fff", fontWeight: 800, fontSize: 10 }}
            >GPS OFF</button>
          </div>
        </div>
      )}

      {gps.simulated && simulatorPanel === 'minimized' && (
        <button
          type="button"
          aria-label="Развернуть GPS Simulator"
          onClick={() => setSimulatorPanel('open')}
          style={{
            position: "fixed", right: 12,
            bottom: "calc(56px + env(safe-area-inset-bottom, 0px) + 184px)",
            width: 28, height: 28, padding: 0, zIndex: 2500,
            border: 0, borderRadius: 7, background: "transparent",
            color: "#fff", fontSize: 20, lineHeight: 1, opacity: 0.45,
          }}
        >−</button>
      )}


      <button
        type="button"
        onClick={handleGpsSimulationToggle}
        aria-label={gps.simulated ? "Открыть панель GPS Simulator" : "Включить GPS Simulator"}
        style={{
          position: "fixed", right: 12,
          bottom: "calc(56px + env(safe-area-inset-bottom, 0px) + 140px)",
          zIndex: 2700,
          minWidth: 104, height: 38, padding: "0 12px",
          borderRadius: 20, border: gps.simulated ? "1px solid #FCA5A5" : "1px solid rgba(255,255,255,0.25)",
          background: gps.simulated ? "rgba(185,28,28,0.95)" : "rgba(26,26,26,0.88)",
          color: "#fff", fontSize: 12, fontWeight: 800, letterSpacing: 0.3,
          boxShadow: "0 2px 8px rgba(0,0,0,0.35)", backdropFilter: "blur(6px)",
        }}
      >{gps.simulated ? "GPS TEST · ON" : "GPS TEST"}</button>

      <div style={{ opacity: idle ? 0.25 : 1, transition: "opacity 0.5s ease" }}>
        <RecenterButton active={autoCenter} onRecenter={handleRecenter} />
      </div>
      <ZoomPercentBadge minZoom={MAP_MIN_ZOOM} maxZoom={MAP_MAX_ZOOM} />
      {!selecting && authStatus === 'authenticated' && <AddEventFAB onPress={handleFABPress} disabled={!canCreateEvent || selecting} />}
      {!selecting && authStatus !== 'authenticated' && (
        // Вход ещё не завершён (или не удался) — показываем некликабельный
        // индикатор вместо активной кнопки создания события.
        <div style={{
          position: "absolute", bottom: 80, left: 16, width: 52, height: 52,
          borderRadius: "50%", backgroundColor: "rgba(120,120,120,0.55)",
          border: "1px solid rgba(120,120,120,0.4)", color: "#fff",
          display: "flex", alignItems: "center", justifyContent: "center",
          fontSize: 20, zIndex: 500, pointerEvents: "none",
        }}>
          {authStatus === 'loading' ? '⏳' : '🔒'}
        </div>
      )}

      {authStatus === 'unauthenticated' && (
        // v2.48: без входа через Telegram приложение только для просмотра.
        <div style={{
          position: "absolute", left: 16, right: 16, bottom: 150, zIndex: 600,
          padding: "10px 14px", borderRadius: 12, textAlign: "center",
          backgroundColor: "rgba(26,26,26,0.92)", color: "#fff", fontSize: 14, fontWeight: 600,
        }}>
          Войдите через Telegram: откройте приложение из бота
        </div>
      )}

      <AddEventSheet
        coords={addSheetOpen ? pendingCoords : null}
        userHeading={gps.position?.heading}
        onCreate={handleCreateEvent}
        onClose={() => { setAddSheetOpen(false); setPendingCoords(null) }}
        creating={creating}
        disabled={!canCreateEvent}
      />
      <EventDetailSheet
        event={selectedEvent}
        onVote={handleVote}
        onConfirmRelevant={handleConfirmRelevant}
        onClose={() => setSelectedEventId(null)}
      />
    </div>
  )
}
