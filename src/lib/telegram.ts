// Обёртка над Telegram WebApp JS API (window.Telegram.WebApp).
// Этап 1 (Telegram Mini App) — миграция AGENT_LOG.md заход 23.
//
// Важно: это ДОПОЛНЕНИЕ, не замена. Приложение остаётся рабочим на обычном
// вебе (Cloudflare Pages) и в Capacitor-оболочке (Android) — там
// window.Telegram не существует, все функции здесь — no-op в этом случае.
// Ничего из существующего поведения (auth, carousel экранов и т.д.) не
// меняется этим файлом.

export interface TelegramLocationData {
  latitude: number
  longitude: number
  altitude: number | null
  course: number | null
  speed: number | null
  horizontal_accuracy: number | null
  vertical_accuracy: number | null
  course_accuracy: number | null
  speed_accuracy: number | null
}

export interface TelegramLocationManager {
  isInited: boolean
  isLocationAvailable: boolean
  isAccessRequested: boolean
  isAccessGranted: boolean
  init: (callback?: () => void) => void
  getLocation: (callback: (data: TelegramLocationData | null) => void) => void
  openSettings: () => void
}

export interface TelegramWebApp {
  initData: string
  initDataUnsafe: Record<string, unknown>
  colorScheme: 'light' | 'dark'
  // 'android' | 'ios' | 'tdesktop' | 'macos' | 'weba' | 'webk' | 'unknown' …
  platform?: string
  themeParams: Record<string, string>
  viewportHeight: number
  ready: () => void
  expand: () => void
  close: () => void
  onEvent: (eventType: string, callback: () => void) => void
  offEvent: (eventType: string, callback: () => void) => void
  // Bot API 8.0+ — может отсутствовать в старых клиентах Telegram, поэтому
  // везде, где используется, нужна проверка на undefined.
  LocationManager?: TelegramLocationManager
  // Bot API 7.7+ — запрет сворачивания/закрытия свайпом вниз по контенту.
  disableVerticalSwipes?: () => void
  // Bot API 6.1+ — тактильная отдача.
  HapticFeedback?: { notificationOccurred: (type: 'error' | 'success' | 'warning') => void }
  // Bot API 8.0+ — полноэкранный режим (шапка Telegram становится прозрачной).
  requestFullscreen?: () => void
  // Bot API 8.0+ — ярлык Mini App на главный экран устройства.
  addToHomeScreen?: () => void
  checkHomeScreenStatus?: (callback?: (status: string) => void) => void
  // Открытие t.me-ссылок (группы, каналы) внутри Telegram.
  openTelegramLink?: (url: string) => void
}

declare global {
  interface Window {
    Telegram?: { WebApp?: TelegramWebApp }
  }
}

export function getTelegramWebApp(): TelegramWebApp | null {
  return window.Telegram?.WebApp ?? null
}

/**
 * true только если приложение реально открыто внутри Telegram
 * (скрипт telegram-web-app.js загружен И initData не пуст).
 */
export function isInsideTelegram(): boolean {
  const wa = getTelegramWebApp()
  return !!wa && typeof wa.initData === 'string' && wa.initData.length > 0
}

/**
 * Сырая строка initData. ОБЯЗАТЕЛЬНО валидируется на сервере при
 * использовании для аутентификации (Supabase Edge Function) —
 * initDataUnsafe на клиенте НЕ считается доверенным источником
 * (см. README.md, раздел Telegram Mini App).
 */
export function getInitData(): string {
  return getTelegramWebApp()?.initData ?? ''
}

/** Telegram ID from initDataUnsafe; intentionally used only by the Lab ID-only login. */
export function getTelegramUserId(): number | null {
  const user = getTelegramWebApp()?.initDataUnsafe?.user
  if (!user || typeof user !== 'object') return null
  const id = (user as Record<string, unknown>).id
  return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? id : null
}

/**
 * Инициализация WebApp — вызывать один раз при старте приложения
 * (main.tsx). Вне Telegram — безопасный no-op.
 */
export function initTelegramWebApp(): void {
  const wa = getTelegramWebApp()
  if (!wa) return
  try {
    wa.ready()
    wa.expand()
    // Иначе свайп вниз по карте сворачивает Mini App (Bot API 7.7+).
    wa.disableVerticalSwipes?.()
    // Убирает шапку Telegram (Bot API 8.0+); в старых клиентах — no-op.
    wa.requestFullscreen?.()
    // Подготавливаем LocationManager заранее: openSettings() затем вызывается
    // непосредственно из пользовательского нажатия в LocationPermissionGate.
    initTelegramLocationManager()
  } catch {
    // защитный catch — на случай неполной реализации API в нестандартном клиенте
  }
}

/**
 * true, если в этом клиенте Telegram в принципе есть LocationManager
 * (Bot API 8.0+, апрель 2024). В старых версиях приложения Telegram
 * его нет — тогда используем обычный navigator.geolocation (см. gps.ts).
 */
export function hasTelegramLocationManager(): boolean {
  return !!getTelegramWebApp()?.LocationManager
}

let locationManagerInitPromise: Promise<void> | null = null

function ensureLocationManagerInited(): Promise<void> {
  const lm = getTelegramWebApp()?.LocationManager
  if (!lm) return Promise.resolve()
  if (lm.isInited) return Promise.resolve()
  if (!locationManagerInitPromise) {
    locationManagerInitPromise = new Promise((resolve) => {
      let settled = false
      const finish = () => {
        if (settled) return
        settled = true
        clearTimeout(timeout)
        resolve()
      }
      const timeout = setTimeout(() => {
        settled = true
        // Some Telegram clients never invoke init callback. Permit a later retry.
        locationManagerInitPromise = null
        resolve()
      }, 4_000)
      try {
        lm.init(finish)
      } catch {
        finish()
      }
    })
  }
  return locationManagerInitPromise
}

/** Инициализирует Telegram LocationManager заранее, не запрашивая доступ. */
export function initTelegramLocationManager(): void {
  void ensureLocationManagerInited()
}

/**
 * Запрашивает одну координату через нативный Telegram LocationManager.
 * Возвращает null, если API недоступен, доступ не дан, или пользователь
 * отказал — тогда вызывающий код (gps.ts) сам решает, откатываться ли
 * на navigator.geolocation. ВАЖНО: это one-shot запрос, не watch — для
 * потока координат вызывающий код опрашивает её периодически (см. gps.ts).
 */
export async function getTelegramLocation(): Promise<TelegramLocationData | null> {
  const lm = getTelegramWebApp()?.LocationManager
  if (!lm) return null
  await ensureLocationManagerInited()
  if (!lm.isLocationAvailable) return null
  return new Promise((resolve) => {
    try {
      lm.getLocation((data) => resolve(data))
    } catch {
      resolve(null)
    }
  })
}

// Заход 56: состояние доступа Telegram к геолокации. getLocation() возвращает
// null, пока доступ не выдан; после отказа выдать его можно ТОЛЬКО через
// openSettings() по тапу пользователя (документация Bot API 8.0).
export interface TelegramLocationAccess {
  inited: boolean
  available: boolean  // службы геолокации доступны на устройстве
  requested: boolean  // Telegram уже спрашивал разрешение
  granted: boolean
}

/** null — вне Telegram или в клиенте без LocationManager (< Bot API 8.0). */
export function getTelegramLocationAccess(): TelegramLocationAccess | null {
  const lm = getTelegramWebApp()?.LocationManager
  if (!lm) return null
  return {
    inited: !!lm.isInited,
    available: !!lm.isLocationAvailable,
    requested: !!lm.isAccessRequested,
    granted: !!lm.isAccessGranted,
  }
}

/** Открывает настройки доступа бота к геолокации. Только из обработчика тапа. */
export function openTelegramLocationSettings(): void {
  const manager = getTelegramWebApp()?.LocationManager
  if (!manager) return
  const open = () => {
    try {
      if (manager.isInited) manager.openSettings()
    } catch {
      // нестандартный клиент — игнорируем
    }
  }
  if (manager.isInited) open()
  else {
    // Пользовательский tap уже инициировал действие. Дожидаемся ранее
    // запущенного init вместо молча пропускать настройку при быстром tap.
    void ensureLocationManagerInited().then(open)
  }
}

/**
 * Статус ярлыка на главном экране: 'unsupported' | 'unknown' | 'added' |
 * 'missed'. Вне Telegram или в клиенте без API (< Bot API 8.0) —
 * 'unsupported'.
 */
export function checkHomeScreenStatus(): Promise<string> {
  const wa = getTelegramWebApp()
  if (!wa?.checkHomeScreenStatus) return Promise.resolve('unsupported')
  return new Promise((resolve) => {
    try {
      wa.checkHomeScreenStatus!((status) => resolve(status))
    } catch {
      resolve('unsupported')
    }
  })
}

/** Показывает системный запрос Telegram на добавление ярлыка. */
export function addToHomeScreen(): void {
  try {
    getTelegramWebApp()?.addToHomeScreen?.()
  } catch {
    // нестандартный клиент — игнорируем
  }
}
