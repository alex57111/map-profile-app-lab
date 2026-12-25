import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { COLORS, FONT, SPACING, RADIUS, SAFE_TOP } from '../ui/tokens'
import type { GPSState } from '../../types/geo'
import { useDraggable } from '../../hooks/useDraggable'
import { EVENT_TYPE_CONFIG } from '../../types/event'
import { COUNTED_TYPES, type EventCounts } from '../../hooks/useNearbyEventCounts'
import { gpsQuality, type GpsQuality } from '../../engines/gpsQuality'
import { useBrowserNetworkStatus } from '../../hooks/useBrowserNetworkStatus'
import type { OsmStageLoadStatus } from '../../types/osm'
import type { EventsSyncStatus } from '../../lib/adapters/interface'

// Заход 53: onlineCount — число пользователей онлайн; передаётся только админу
// (у остальных undefined/null — счётчик не показывается).
interface Props {
  gps: GPSState
  counts: EventCounts | null
  onlineCount?: number | null
  eventsStatus: EventsSyncStatus
  camerasStatus: OsmStageLoadStatus
  zonesStatus: OsmStageLoadStatus
}

// Заход 46: цвет всей плашки = качество связи GPS (gpsQuality): зелёный —
// уверенная, жёлтый — плохая, красный — нет связи / очень плохая (+ надпись).
const QUALITY_BG: Record<GpsQuality, string> = {
  // v2.45: фон ещё на 20 п.п. прозрачнее (v2.43: 0.53 ≈ как у кнопки «+»; v2.44: 0.33); текст и разделители остаются непрозрачными.
  good: 'rgba(22,163,74,0.13)',
  poor: 'rgba(202,138,4,0.13)',
  none: 'rgba(220,38,38,0.13)',
}

const NETWORK_COLOR = {
  online: '#16a34a',
  offline: '#dc2626',
  unknown: '#6b7280',
} as const

const NETWORK_LABEL = {
  online: 'Сеть браузера: подключена; доступность серверов не проверена',
  offline: 'Сеть браузера: отключена',
  unknown: 'Сеть браузера: состояние неизвестно',
} as const

type DataState = 'idle' | 'loading' | 'ready' | 'error'
const DATA_COLOR: Record<DataState, string> = {
  idle: '#6b7280',
  loading: '#ca8a04',
  ready: '#16a34a',
  error: '#dc2626',
}

const DATA_STATE_LABEL: Record<DataState, string> = {
  idle: 'ожидание',
  loading: 'загрузка',
  ready: 'данные получены',
  error: 'ошибка загрузки',
}

function DataIndicator({ label, shortLabel, state, detail }: { label: string; shortLabel: string; state: DataState; detail?: string }) {
  const title = `${label}: ${DATA_STATE_LABEL[state]}${detail ? `; ${detail}` : ''}`
  return (
    <span role="img" aria-label={title} title={title} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
      <span aria-hidden style={{
        width: 7, height: 7, borderRadius: '50%', backgroundColor: DATA_COLOR[state],
        boxShadow: '0 0 0 1px rgba(0,0,0,0.18)', flexShrink: 0,
      }} />
      <span aria-hidden>{shortLabel}</span>
    </span>
  )
}

function getEventsIndicatorState(status: EventsSyncStatus): DataState {
  if (status.syncState === 'error' || status.channelState === 'error' || status.channelState === 'closed') return 'error'
  if (status.syncState === 'loading' || status.channelState === 'connecting') return 'loading'
  return status.syncState
}

// Заход 45: плашка перетаскивается в любое место; у левого/правого края
// экрана перестраивается в вертикальную колонку. Положение хранится на уровне
// модуля — плашка размонтируется при показе алерта/маршрута, и без этого
// каждый раз возвращалась бы наверх по центру.
const K = 0.95 // масштаб компактности плашки
const EDGE_PX = 48 // палец ближе этого расстояния к краю → край
const MARGIN = 4
type Dock = 'left' | 'right' | null
interface HudPlace { x: number; y: number; dock: Dock }
let hudPlace: HudPlace | null = null // null = стандартное место: вверху по центру

export function MapHUD({ gps, counts, onlineCount, eventsStatus, camerasStatus, zonesStatus }: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const [place, setPlaceState] = useState<HudPlace | null>(hudPlace)
  const setPlace = (p: HudPlace | null) => { hudPlace = p; setPlaceState(p) }
  const drag = useRef<{ dx: number; dy: number } | null>(null)
  const vertical = place?.dock != null
  const networkStatus = useBrowserNetworkStatus()

  // Качество зависит от времени (фикс «стареет»), поэтому раз в секунду пересчитываем.
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1_000)
    return () => clearInterval(id)
  }, [])
  const quality = gpsQuality(gps, now)

  // v2.44: на стандартном месте плашка стоит ниже на собственную высоту (замер до отрисовки — без скачка).
  const [h, setH] = useState(0)
  useLayoutEffect(() => {
    const v = ref.current?.offsetHeight ?? 0
    if (v !== h) setH(v)
  })

  const onPointerDown = (e: React.PointerEvent) => {
    const r = ref.current?.getBoundingClientRect()
    if (!r) return
    drag.current = { dx: e.clientX - r.left, dy: e.clientY - r.top }
    e.currentTarget.setPointerCapture(e.pointerId); e.stopPropagation()
  }
  const onPointerMove = (e: React.PointerEvent) => {
    if (!drag.current) return
    const w = window.innerWidth
    const dock: Dock = e.clientX <= EDGE_PX ? 'left' : e.clientX >= w - EDGE_PX ? 'right' : null
    const h = ref.current?.offsetHeight ?? 0
    const y = Math.max(MARGIN, Math.min(window.innerHeight - h - MARGIN, e.clientY - drag.current.dy))
    setPlace({ x: e.clientX - drag.current.dx, y, dock })
  }
  const onPointerUp = () => { drag.current = null }

  const pos: CSSProperties = !place
    ? { top: `calc(${SAFE_TOP} + 12px + ${h}px)`, left: '50%', transform: 'translateX(calc(-50% + 15px))' }
    : place.dock === 'left' ? { top: place.y, left: MARGIN }
    : place.dock === 'right' ? { top: place.y, right: MARGIN }
    : { top: place.y, left: Math.max(MARGIN, place.x) }

  return (
    <div
      ref={ref}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      style={{
        position: 'absolute',
        ...pos,
        backgroundColor: QUALITY_BG[quality],
        borderRadius: vertical ? RADIUS.lg : RADIUS.xl,
        // v2.44: компактнее на 5 % — шрифт, отступы и зазор ×0.95 (ширина и высота плашки −5 %)
        padding: vertical ? `${8 * K}px ${8 * K}px` : `${6 * K}px ${14 * K}px`,
        display: 'flex', flexDirection: vertical ? 'column' : 'row', alignItems: 'center', gap: SPACING.sm * K,
        // v2.47: цифры и «нет связи» — чёрные (иконки-эмодзи цвет не меняют); светлое свечение вместо тёмной тени — иначе чёрный текст мажется
        fontSize: FONT.xs * K, color: '#000', fontWeight: 600,
        textShadow: '0 0 3px rgba(255,255,255,0.85)',
        zIndex: 400, whiteSpace: 'nowrap',
        // v2.46: размытие (backdrop-filter) убрано — карта под плашкой должна быть чёткой
        boxShadow: '0 2px 8px rgba(0,0,0,0.3)',
        transition: 'background-color 0.4s',
        cursor: 'grab', userSelect: 'none', WebkitUserSelect: 'none',
        touchAction: 'none',
      }}
    >
      <span
        role="status"
        aria-label={NETWORK_LABEL[networkStatus]}
        title={NETWORK_LABEL[networkStatus]}
        style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
      >
        <span aria-hidden style={{
          width: 7, height: 7, borderRadius: '50%',
          backgroundColor: NETWORK_COLOR[networkStatus],
          boxShadow: '0 0 0 1px rgba(0,0,0,0.18)',
          flexShrink: 0,
        }} />
        сеть
      </span>
      <DataIndicator
        label="события" shortLabel="соб"
        state={getEventsIndicatorState(eventsStatus)}
        detail={`realtime: ${eventsStatus.channelState}${eventsStatus.hasData ? '; снимок получен' : '; снимка ещё нет'}`}
      />
      <DataIndicator label="камеры" shortLabel="кам" state={camerasStatus.state} detail={camerasStatus.completedRadiusKm > 0 ? `загружено до ${camerasStatus.completedRadiusKm} км` : 'данных ещё нет'} />
      <DataIndicator label="зоны" shortLabel="зон" state={zonesStatus.state} detail={zonesStatus.completedRadiusKm > 0 ? `загружено до ${zonesStatus.completedRadiusKm} км` : 'данных ещё нет'} />
      {COUNTED_TYPES.map((t, i) => (
        <Fragment key={t}>
          {/* v2.43: разделитель между счётчиками — 2 px КРАСНЫЙ (v2.47) + светлая окантовка (виден и на тёмном фоне), не сжимается */}
          {i > 0 && <span aria-hidden style={{
            ...(vertical ? { height: 2, alignSelf: 'stretch' } : { width: 2, alignSelf: 'stretch', minHeight: 14 }),
            flexShrink: 0, backgroundColor: '#E11D1D', boxShadow: '0 0 0 1px rgba(255,255,255,0.3)',
          }} />}
          <span title="События в радиусе 50 км">{EVENT_TYPE_CONFIG[t].icon} {counts ? counts[t] : '–'}</span>
        </Fragment>
      ))}
      {typeof onlineCount === 'number' && <span title="Пользователи онлайн">👥 {onlineCount}</span>}
      {quality === 'none' && <span style={{ fontWeight: 800 }}>нет связи</span>}
    </div>
  )
}

// FAB — перетаскиваемый, полупрозрачный
interface FABProps { onPress: () => void }

export function AddEventFAB({ onPress }: FABProps) {
  const { pos, onPointerDown, onPointerMove, onPointerUp, wasTap } = useDraggable({ x: 0, y: 0 })

  return (
    <div
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(e) => { onPointerUp(); if (wasTap()) onPress() }}
      style={{
        position: 'absolute',
        bottom: 80 - pos.y,
        left: 16 + pos.x,
        width: 70.2, height: 70.2, borderRadius: '50%', // v2.46: ×1.5 (было 46.8)
        opacity: 0.7,
        backgroundColor: 'rgba(249,115,22,0.75)',
        border: '1px solid rgba(249,115,22,0.5)',
        color: '#fff', fontSize: 35.1, // v2.46: ×1.5 (было 23.4)
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        cursor: 'grab', zIndex: 500,
        boxShadow: '0 4px 12px rgba(0,0,0,0.3)',
        WebkitTapHighlightColor: 'transparent',
        userSelect: 'none', WebkitUserSelect: 'none',
        touchAction: 'none',
        // v2.47: размытие убрано — под кнопкой «+» карта чёткая
      }}
    >
      ➕
    </div>
  )
}

// Зум — перетаскиваемый блок
interface ZoomProps {
  zoom: number; minZoom: number; maxZoom: number
  onZoomIn: () => void; onZoomOut: () => void
}

export function ZoomControls({ zoom, minZoom, maxZoom, onZoomIn, onZoomOut }: ZoomProps) {
  const { pos, onPointerDown, onPointerMove, onPointerUp } = useDraggable({ x: 0, y: 0 })
  const atMax = zoom >= maxZoom
  const atMin = zoom <= minZoom

  const btnStyle = (disabled: boolean): CSSProperties => ({
    width: 40, height: 40,
    backgroundColor: disabled ? 'rgba(30,30,30,0.6)' : 'rgba(26,26,26,0.88)',
    border: `1px solid ${disabled ? '#333' : '#444'}`,
    color: disabled ? COLORS.textDisabled : COLORS.textPrimary,
    fontSize: 22, fontWeight: 300,
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    cursor: disabled ? 'default' : 'pointer',
    opacity: disabled ? 0.4 : 1,
    transition: 'all 0.2s',
    WebkitTapHighlightColor: 'transparent',
    userSelect: 'none',
  })

  return (
    <div
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      style={{
        position: 'absolute',
        top: 80 + pos.y,
        right: 12 - pos.x,
        display: 'flex', flexDirection: 'column', gap: 2,
        zIndex: 450, cursor: 'grab', touchAction: 'none',
        userSelect: 'none',
      }}
    >
      <button
        onClick={atMax ? undefined : onZoomIn}
        style={{ ...btnStyle(atMax), borderRadius: `${RADIUS.md}px ${RADIUS.md}px 0 0` }}
      >+</button>
      <button
        onClick={atMin ? undefined : onZoomOut}
        style={{ ...btnStyle(atMin), borderRadius: `0 0 ${RADIUS.md}px ${RADIUS.md}px` }}
      >−</button>
    </div>
  )
}
