
import { useEffect, useCallback, useState, useRef } from "react"
import type { CSSProperties } from "react"
import L from "leaflet"
import { LeafletMap, RecenterButton, MAP_MIN_ZOOM, MAP_MAX_ZOOM, clampZoom } from "../components/map/LeafletMap"
import { AddEventSheet } from "../components/map/AddEventSheet"
import { snapToRoad } from "../lib/roadSnap"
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
import { NoGpsHint } from "../components/map/NoGpsHint"
import { fetchIpLocation } from "../lib/ipLocation"
import { useIdleTimer } from "../hooks/useIdleTimer"
import { COLORS, TAB_HEIGHT } from "../components/ui/tokens"
import { useGPS } from "../hooks/useGPS"
import { useMapEvents } from "../hooks/useMapEvents"
import { usePresence } from "../hooks/usePresence"
import { useNearbyEventCounts } from "../hooks/useNearbyEventCounts"
import { loadLastFix } from "../lib/lastFix"
import { useEventsAhead } from "../hooks/useEventsAhead"
import { useProximityAlerts } from "../hooks/useProximityAlerts"
import { ProximityToast } from "../components/map/ProximityToast"
import { useSpeedLimit } from "../hooks/useSpeedLimit"
import { useRoute, type Route } from "../hooks/useRoute"
import { useAverageSpeedZone } from "../hooks/useAverageSpeedZone"
import { useWakeLock } from "../hooks/useWakeLock"
import { getTrackLocation, getKeepScreenOn, getZoomOffset } from "../lib/settings"
import { autoZoom } from "../engines/autoZoom"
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
  const mapRef = useRef<L.Map | null>(null)

  useEffect(() => {
    recordTestLog({ category: 'gps', action: 'gps_status_changed', screen: 'map', details: { gpsStatus: gps.status } })
  }, [gps.status])

  const lastGpsLogRef = useRef<{ lat: number; lng: number; at: number } | null>(null)
  useEffect(() => {
    const position = gps.position
    if (!position) return
    const previous = lastGpsLogRef.current
    if (!previous) {
      lastGpsLogRef.current = { lat: position.lat, lng: position.lng, at: position.timestamp }
      recordTestLog({ category: 'gps', action: 'gps_first_fix', screen: 'map', details: { result: 'received' } })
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
    () => sessionLocationGate ?? (isInsideTelegram() ? 'pending' : 'granted')
  )

  // Запрос "Добавить на главный экран?" (заход 34) — после гейта геолокации,
  // только в Telegram и только если ярлык ещё не добавлен / API поддерживается.
  // "Нет" — закрывает окно до следующего запуска, дальше всё как раньше.
  const [homePromptOpen, setHomePromptOpen] = useState(false)
  useEffect(() => {
    if (gateState !== 'granted' || !isInsideTelegram() || sessionHomePromptChecked) return
    sessionHomePromptChecked = true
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

  const handleAllowLocation = useCallback(() => {
    // Нативный Telegram permission должен запрашиваться непосредственно из tap-handler.
    // Это отдельное разрешение бота, не системный GPS-тумблер телефона.
    const access = getTelegramLocationAccess()
    if (access && !access.granted && access.available) openTelegramLocationSettings()
    // Запускаем GPS в том же пользовательском жесте — важно для WebView permission prompts.
    gps.start()
    sessionLocationGate = 'granted'
    setGateState('granted')
  }, [gps.start])
  const handleDenyLocation = useCallback(() => {
    setGateState('denied')
    try {
      getTelegramWebApp()?.close()
    } catch {
      // нет-op — если закрыть не удалось, пользователь остаётся на
      // блокирующем экране "денай" ниже, карту всё равно не увидит
    }
  }, [])

  // Стартовый центр — последняя известная позиция (заход 46), иначе Москва.
  const [startCenter] = useState<Coords>(() => loadLastFix() ?? DEFAULT_CENTER)
  const mapCenterRef = useRef<Coords>(startCenter)
  const [mapCenter, setMapCenter] = useState<Coords>(startCenter)
  const [zoom, setZoom] = useState(14)

  const { events, createEvent, voteOnEvent, confirmEventRelevant, creating } = useMapEvents(null)
  const { onlineUsers, onlineCount } = usePresence(gps.position, gps.simulated)
  const osmZones = useOsmSpeedZones(mapCenter)
  const combinedEvents = [...events, ...osmZones]
  // Оповещения о событиях (заход 37). Основной — новый модуль
  // useProximityAlerts (срабатывание по пересечению радиуса). Старый
  // useEventsAhead остаётся подключённым, но получает пустой список событий,
  // пока новый здоров — иначе дублировались бы звук/вибро. Если новый упал
  // (proximity.failed), старому возвращаются события, и он работает как раньше.
  const proximity = useProximityAlerts(gps.position, combinedEvents)
  const legacy = useEventsAhead(gps.position, proximity.failed ? combinedEvents : NO_EVENTS)
  const alerts = proximity.failed ? legacy.alerts : proximity.alerts
  const dismiss = proximity.failed ? legacy.dismiss : proximity.dismiss
  const speedLimit = useSpeedLimit(gps.position)
  const osmCameras = useOsmCameras(mapCenter)
  // Счётчики событий по типам в радиусе 50 км от позиции (плашка MapHUD, заход 45).
  const eventCounts = useNearbyEventCounts(gps.position, events, osmCameras)
  const {
    routes, activeRoute, loading: routeLoading, selecting,
    buildRoute, selectRoute, clearRoute, checkDeviation, updateProgress,
  } = useRoute()

  useAverageSpeedZone(gps.position, combinedEvents)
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

  // Подсказка «нажмите на карту» — когда GPS не определился (>8 с без позиции).
  const [noGpsHint, setNoGpsHint] = useState(false)
  useEffect(() => {
    if (gateState !== 'granted' || gps.position || gps.simulated) { setNoGpsHint(false); return }
    const id = setTimeout(() => setNoGpsHint(true), 8_000)
    return () => clearTimeout(id)
  }, [gateState, gps.position, gps.simulated])

  const handleMapClick = useCallback((lat: number, lng: number) => {
    if (selectedEvent || selecting) return
    if (authStatus !== 'authenticated') return // идёт анонимный вход — пока нельзя
    setPendingCoords({ lat, lng })
    setAddSheetOpen(true)
    setAutoCenter(false)
  }, [selectedEvent, selecting, authStatus])

  const handleMapMove = useCallback((center: Coords) => {
    mapCenterRef.current = center
    setMapCenter(center)
    setAutoCenter(false)
    if (gps.simulated) gps.setSimulationPosition(center)
  }, [gps.simulated, gps.setSimulationPosition])

  const handleGpsSimulationToggle = useCallback(() => {
    if (gps.simulated) {
      gps.disableSimulation()
      setAutoCenter(true)
      return
    }
    gps.enableSimulation(mapCenterRef.current)
    setAutoCenter(false)
    setAddSheetOpen(false)
    setPendingCoords(null)
    setSelectedEventId(null)
  }, [gps.simulated, gps.disableSimulation, gps.enableSimulation])

  const handleEventClick = useCallback((ev: RoadEvent) => {
    if (selecting) return
    setSelectedEventId(ev.id); setAddSheetOpen(false)
  }, [selecting])

  const handleCreateEvent = useCallback(async (
    type: EventType,
    coords: Coords,
    options?: { description?: string; heading?: number; endLat?: number; endLng?: number; zoneLimitKmh?: number }
  ) => {
    recordTestLog({ category: 'business', action: 'event_create_started', screen: 'map', details: { eventType: type } })
    try {
      // Привязка к дороге (≤40 м, таймаут 2.5 с); при неудаче — точка как есть.
      const snapped = await snapToRoad(coords)
      const at = snapped ?? coords
      await createEvent({
        type, lat: at.lat, lng: at.lng,
        description: options?.description,
        heading: options?.heading,
        endLat: options?.endLat,
        endLng: options?.endLng,
        zoneLimitKmh: options?.zoneLimitKmh,
      })
    } catch (e) {
      // useMapEvents.createEvent уже отправляет ошибку в Sentry и ре-бросает её —
      // здесь просто не даём sheet закрыться, чтобы пользователь видел, что
      // создание не удалось, и мог повторить попытку.
      recordTestLog({ category: 'business', action: 'event_create_failed', screen: 'map', details: { eventType: type, result: 'error' } })
      return
    }
    recordTestLog({ category: 'business', action: 'event_create_succeeded', screen: 'map', details: { eventType: type, result: 'success' } })
    setAddSheetOpen(false); setPendingCoords(null)
  }, [createEvent])

  const handleVote = useCallback(async (eventId: string, vote: "yes" | "no") => {
    recordTestLog({ category: "business", action: "event_vote_started", screen: "map", details: { target: vote } })
    try {
      await voteOnEvent(eventId, vote)
      recordTestLog({ category: "business", action: "event_vote_succeeded", screen: "map", details: { target: vote, result: "success" } })
      // Раньше здесь вручную инкрементился счётчик в selectedEvent — больше
      // не нужно: selectedEvent теперь деривация от combinedEvents, и как
      // только useMapEvents перефетчит events по postgres_changes, актуальный
      // счётчик (или отсутствие события, если оно удалено) подтянется сам.
    } catch (e) {
      // useMapEvents.voteOnEvent уже отправляет ошибку в Sentry — здесь только
      // не даём необработанному rejection всплыть выше молча.
      recordTestLog({ category: 'business', action: 'event_vote_failed', screen: 'map', details: { target: vote, result: 'error' } })
      Sentry.captureException(e, { tags: { op: 'handleVote' }, extra: { eventId, vote } })
    }
  }, [voteOnEvent])

  const handleConfirmRelevant = useCallback(async (eventId: string) => {
    try {
      await confirmEventRelevant(eventId)
    } catch (e) {
      // useMapEvents.confirmEventRelevant уже отправляет ошибку в Sentry —
      // здесь только не даём необработанному rejection всплыть выше молча.
      Sentry.captureException(e, { tags: { op: 'handleConfirmRelevant' }, extra: { eventId } })
    }
  }, [confirmEventRelevant])

  const handleFABPress = useCallback(() => {
    if (selecting) return
    if (authStatus !== 'authenticated') return // идёт анонимный вход — пока нельзя
    const center = gps.position
      ? { lat: gps.position.lat, lng: gps.position.lng }
      : mapCenterRef.current
    setPendingCoords(center); setAddSheetOpen(true)
  }, [gps.position, selecting, authStatus])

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

  const speedKmh = gps.position ? gps.position.speed * 3.6 : 0
  const alertVisible = alerts.length > 0 && !addSheetOpen && !selectedEvent && !selecting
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
    // Telegram.WebApp.close() обычно срабатывает мгновенно — этот экран
    // видно только в короткую долю секунды до закрытия, либо если close()
    // по какой-то причине не сработал (например, тестирование в обычном
    // браузере с вручную подставленным initData).
    return (
      <div style={{ ...wrapStyle, display: "flex", alignItems: "center", justifyContent: "center" }}>
        <div style={{ color: COLORS.textSecond, fontSize: 15 }}>Закрываем…</div>
      </div>
    )
  }

  return (
    <div style={wrapStyle}>
      <LeafletMap
        position={gps.position}
        simulationMode={gps.simulated}
        simulationFollow={gps.simulated && gps.simulationSpeedKmh > 0}
        events={combinedEvents}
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
      {noGpsHint && authStatus === 'authenticated' && !addSheetOpen && <NoGpsHint />}

      {homePromptOpen && <HomeScreenGate onAllow={handleHomeAllow} onDeny={handleHomeDeny} />}

      {citySelectOpen && (
        <CitySelectAlert onConfirm={applyCitySelection} onClose={closeCitySelect} />
      )}

      {alertVisible && (proximity.failed
        ? <EventAheadAlert alerts={alerts} onVote={handleVote} onDismiss={dismiss} />
        : <ProximityToast alerts={proximity.alerts} onVote={handleVote} onDismiss={dismiss} />
      )}

      {!alertVisible && !activeRoute && !selecting && (
        <MapHUD gps={gps} counts={eventCounts} onlineCount={onlineCount} />
      )}

      {speedKmh > 2 && !alertVisible && (
        <Speedometer speedKmh={speedKmh} limitKmh={speedLimit} />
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
      {!gps.simulated && (!gps.position || gps.status !== "active") && (
        <div style={{
          position: "fixed", left: 12, right: 12,
          top: "calc(env(safe-area-inset-top, 0px) + 132px)",
          zIndex: 2400, display: "flex", alignItems: "center", gap: 10,
          padding: "10px 12px", borderRadius: 12,
          background: "rgba(15,15,15,0.94)", color: "#fff",
          border: "1px solid rgba(234,179,8,0.65)",
          boxShadow: "0 3px 12px rgba(0,0,0,0.35)", fontSize: 12,
        }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontWeight: 800, color: "#FACC15", marginBottom: 3 }}>
              GPS: {gps.status.toUpperCase()}
            </div>
            <div style={{ color: "#D4D4D4", lineHeight: 1.35 }}>
              {!trackLocation
                ? "Автотрекинг выключен в настройках. Можно запустить GPS вручную."
                : gps.error || "Ожидаем координаты. Проверьте разрешение геолокации на устройстве."}
            </div>
          </div>
          <button
            type="button"
            onClick={() => { gps.stop(); gps.start() }}
            style={{
              flexShrink: 0, minHeight: 38, padding: "0 12px", borderRadius: 9,
              border: 0, background: "#F97316", color: "#111",
              fontSize: 12, fontWeight: 800,
            }}
          >ПОВТОРИТЬ GPS</button>
        </div>
      )}

      <LocationAccessBanner />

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

      {gps.simulated && (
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
          <div style={{ fontWeight: 800, color: "#FCA5A5", marginBottom: 8 }}>
            GPS TEST · {gps.simulationQuality.toUpperCase()}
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
          <div style={{ marginTop: 8, color: "#FCA5A5", lineHeight: 1.35 }}>
            Перемещайте карту: GPS следует за центром. Presence приостановлен. События, созданные в этом режиме, сохраняются в общей БД и могут попасть в Telegram-группу.
          </div>
        </div>
      )}

      <button
        type="button"
        onClick={handleGpsSimulationToggle}
        aria-label={gps.simulated ? "Выключить GPS Simulator" : "Включить GPS Simulator"}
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
      >{gps.simulated ? "GPS OFF" : "GPS TEST"}</button>

      {import.meta.env.VITE_USE_SUPABASE !== "true" && (
        <div style={{
          position: "fixed", top: "calc(env(safe-area-inset-top, 0px) + 12px)",
          right: 12, zIndex: 2300, padding: "6px 9px",
          borderRadius: 8, background: "rgba(120,53,15,0.94)",
          color: "#FFEDD5", border: "1px solid rgba(251,146,60,0.65)",
          fontSize: 10, fontWeight: 800, pointerEvents: "none",
        }}>EVENTS: LOCAL MOCK · БЕЗ СИНХРОНИЗАЦИИ</div>
      )}

      <div style={{ opacity: idle ? 0.25 : 1, transition: "opacity 0.5s ease" }}>
        <RecenterButton active={autoCenter} onRecenter={handleRecenter} />
      </div>
      <ZoomPercentBadge minZoom={MAP_MIN_ZOOM} maxZoom={MAP_MAX_ZOOM} />
      {!selecting && authStatus === 'authenticated' && <AddEventFAB onPress={handleFABPress} />}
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
