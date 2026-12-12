import { useEffect, useState } from 'react'
import { clearTestLog, downloadTestLog, getTestLog, TEST_LOG_LIMIT } from '../../lib/testLog'

export function TestLogPanel() {
  const [open, setOpen] = useState(false)
  const [count, setCount] = useState(() => getTestLog().length)

  useEffect(() => {
    const refresh = () => setCount(getTestLog().length)
    window.addEventListener('map-profile-test-log-updated', refresh)
    return () => window.removeEventListener('map-profile-test-log-updated', refresh)
  }, [])

  if (import.meta.env.VITE_STAGING !== 'true') return null

  return (
    <div style={{ position: 'fixed', right: 12, top: 12, zIndex: 1200, fontFamily: 'sans-serif' }}>
      <button
        type="button"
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
        <div style={{
          width: 230, marginTop: 8, padding: 12, borderRadius: 12,
          background: 'rgba(20,20,20,.97)', color: '#fff',
          border: '1px solid rgba(255,255,255,.18)', boxShadow: '0 4px 18px #0008',
        }}>
          <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 8 }}>Журнал тестирования</div>
          <div style={{ fontSize: 11, color: '#bbb', marginBottom: 10 }}>
            Последние {count} из {TEST_LOG_LIMIT}. Хранится только в этом браузере.
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            <button type="button" onClick={() => downloadTestLog('json')} style={buttonStyle}>Скачать JSON</button>
            <button type="button" onClick={() => downloadTestLog('md')} style={buttonStyle}>Скачать MD</button>
            <button type="button" onClick={() => { clearTestLog(); setCount(0) }} style={{ ...buttonStyle, color: '#fca5a5' }}>Очистить</button>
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
