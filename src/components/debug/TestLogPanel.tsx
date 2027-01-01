import { useEffect, useState } from 'react'
import {
  clearTestLog,
  flushTestLog,
  getPendingTestLogCount,
  getTestLog,
  getTestLogTransportStatus,
  isTestLogTransportConfigured,
  TEST_LOG_LIMIT,
} from '../../lib/testLog'

const stateLabels = {
  idle: 'Ожидание отправки',
  sending: 'Отправка',
  retrying: 'Ошибка — повторная отправка',
  ok: 'Последняя отправка подтверждена сервером',
  unconfigured: 'Транспорт не настроен',
} as const

function formatTime(value?: string): string {
  if (!value) return '—'
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return '—'
  return date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

export function TestLogPanel() {
  const [open, setOpen] = useState(false)
  const [count, setCount] = useState(() => getTestLog().length)
  const [pending, setPending] = useState(() => getPendingTestLogCount())
  const [configured] = useState(() => isTestLogTransportConfigured())
  const [transport, setTransport] = useState(() => getTestLogTransportStatus())
  const usesConfiguredWorker = Boolean(import.meta.env.VITE_TEST_LOG_ENDPOINT?.trim())
  const isPagesPreview = typeof window !== 'undefined'
    && window.location.hostname.endsWith('.map-profile-app-lab-preview.pages.dev')

  useEffect(() => {
    const refresh = () => {
      setCount(getTestLog().length)
      setPending(getPendingTestLogCount())
      setTransport(getTestLogTransportStatus())
    }
    window.addEventListener('map-profile-test-log-updated', refresh)
    window.addEventListener('map-profile-test-log-transport-updated', refresh)
    return () => {
      window.removeEventListener('map-profile-test-log-updated', refresh)
      window.removeEventListener('map-profile-test-log-transport-updated', refresh)
    }
  }, [])

  if (import.meta.env.VITE_STAGING !== 'true') return null

  const statusColor = transport.state === 'ok' ? '#86efac'
    : transport.state === 'sending' ? '#93c5fd'
    : transport.state === 'retrying' || transport.state === 'unconfigured' ? '#fca5a5'
    : '#d4d4d4'

  return (
    <div style={{ position: 'fixed', right: 12, top: 12, zIndex: 1200, fontFamily: 'sans-serif' }}>
      <button
        type="button"
        data-test-log-ignore
        onClick={() => setOpen((value) => !value)}
        style={{
          border: '1px solid rgba(255,255,255,.25)', borderRadius: 18,
          background: 'rgba(20,20,20,.92)', color: '#fff', padding: '7px 11px',
          fontSize: 11, fontWeight: 700, cursor: 'pointer', boxShadow: '0 2px 8px #0005',
        }}
      >
        LOG {count}/{TEST_LOG_LIMIT}
      </button>
      {open && (
        <div data-test-log-ignore style={{
          width: 260, marginTop: 8, padding: 12, borderRadius: 12,
          background: 'rgba(20,20,20,.97)', color: '#fff',
          border: '1px solid rgba(255,255,255,.18)', boxShadow: '0 4px 18px #0008',
        }}>
          <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 8 }}>Журнал тестирования</div>
          <div style={{ fontSize: 11, color: '#bbb', marginBottom: 8 }}>
            Записано {count} из {TEST_LOG_LIMIT}. Последние записи сохраняются автоматически.
          </div>
          <div style={{ fontSize: 11, color: '#bbb', marginBottom: 5 }}>
            Канал: {usesConfiguredWorker ? 'Cloudflare Worker → KV' : isPagesPreview ? 'Pages Function → Analytics Engine (резерв)' : 'Worker endpoint'}
          </div>
          <div style={{ fontSize: 11, color: statusColor, marginBottom: 5 }}>
            Состояние: {stateLabels[transport.state]}
          </div>
          <div style={{ fontSize: 11, color: '#bbb', marginBottom: 5 }}>
            В очереди: {pending}
          </div>
          <div style={{ fontSize: 10, color: '#999', marginBottom: 5 }}>
            Последняя попытка: {formatTime(transport.lastAttemptAt)}
          </div>
          <div style={{ fontSize: 10, color: '#999', marginBottom: 8 }}>
            Последнее подтверждение: {formatTime(transport.lastSuccessAt)}
          </div>
          {transport.lastError && (
            <div role="alert" style={{ fontSize: 10, color: '#fca5a5', marginBottom: 8 }}>
              Ошибка: {transport.lastError}
            </div>
          )}
          {!configured && (
            <div style={{ fontSize: 11, color: '#fca5a5', marginBottom: 8 }}>
              Адрес передачи не настроен.
            </div>
          )}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            <button type="button" data-test-log-ignore onClick={() => void flushTestLog()} style={buttonStyle}>Отправить сейчас</button>
            <button type="button" data-test-log-ignore onClick={() => { clearTestLog(); setCount(0); setPending(0); setTransport(getTestLogTransportStatus()) }} style={{ ...buttonStyle, color: '#fca5a5' }}>Очистить</button>
          </div>
        </div>
      )}
    </div>
  )
}

const buttonStyle = {
  border: '1px solid #555', borderRadius: 7, background: '#303030',
  color: '#fff', padding: '7px 9px', fontSize: 11, cursor: 'pointer',
}
