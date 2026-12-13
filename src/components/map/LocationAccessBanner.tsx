import { COLORS, FONT, RADIUS, SAFE_TOP } from '../ui/tokens'
import { useTelegramLocationAccess } from '../../hooks/useTelegramLocationAccess'
import { getTelegramWebApp, openTelegramLocationSettings } from '../../lib/telegram'

/**
 * Заход 56: баннер, если Telegram не даёт приложению геолокацию.
 * Причина «GPS не работает, плашка красная» — отказ в системном запросе Telegram
 * (getLocation → null навсегда). Кнопка вызывает openSettings() (только по тапу).
 * Вне Telegram и при нормальном доступе — ничего не рисует.
 */
export function LocationAccessBanner() {
  const a = useTelegramLocationAccess()
  const platform = getTelegramWebApp()?.platform ?? 'unknown'
  const onMobile = platform === 'android' || platform === 'ios'
  if (!a || !a.inited) return null

  let text: string | null = null
  let canOpen = false
  if (!a.available) {
    // Telegram Desktop does not provide device location. Mobile location services
    // must be enabled at the OS level before the bot permission can work.
    text = onMobile
      ? 'Службы геолокации на устройстве недоступны. Включите геолокацию в настройках телефона.'
      : 'Telegram на компьютере не передаёт геолокацию. Для GPS откройте приложение с телефона; здесь события можно смотреть и ставить вручную, нажимая на карту.'
  } else if (!a.granted) {
    // Show the permission action even before the first request. LocationManager
    // does not grant access just because the app's own "Allow" screen was accepted.
    text = a.requested
      ? 'Telegram ещё не разрешил этому приложению геолокацию. Откройте настройки доступа и разрешите местоположение.'
      : 'Нужно отдельно разрешить геолокацию для этого бота в Telegram.'
    canOpen = true
  }
  if (!text) return null

  return (
    <div style={{
      position: 'fixed', left: 12, right: 12, top: `calc(${SAFE_TOP} + 12px)`, zIndex: 3200,
      backgroundColor: COLORS.mapOverlayHd, border: `1px solid ${COLORS.error}`, maxWidth: 520, margin: '0 auto',
      borderRadius: RADIUS.md, padding: '10px 12px', color: COLORS.textPrimary,
      fontSize: FONT.sm, display: 'flex', flexDirection: 'column', gap: 8,
    }}>
      <div>{text}</div>
      {canOpen && (
        <button
          onClick={openTelegramLocationSettings}
          style={{
            alignSelf: 'flex-start', padding: '8px 14px', borderRadius: RADIUS.md,
            border: 'none', backgroundColor: COLORS.accent, color: '#0F0F0F',
            fontSize: FONT.sm, fontWeight: 700, cursor: 'pointer',
            WebkitTapHighlightColor: 'transparent',
          }}
        >
          Открыть настройки
        </button>
      )}
      <div style={{ color: COLORS.textSecond, fontSize: FONT.xs }}>
        диагностика: платформа={platform} init={String(a.inited)} доступно={String(a.available)} спрашивали={String(a.requested)} разрешено={String(a.granted)}
      </div>
    </div>
  )
}
