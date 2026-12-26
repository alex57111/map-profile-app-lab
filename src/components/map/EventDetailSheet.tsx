import { useEffect, useState } from 'react'
import { COLORS, FONT, SPACING, RADIUS } from '../ui/tokens'
import { EVENT_TYPE_CONFIG, isCameraStale, CAMERA_STALE_DAYS } from '../../types/event'
import type { RoadEvent } from '../../types/event'

interface Props {
  event: RoadEvent | null
  onVote: (eventId: string, vote: 'yes' | 'no') => Promise<boolean>
  // Блок 6: «Подтвердить, что событие всё ещё актуально».
  onConfirmRelevant: (eventId: string) => Promise<boolean>
  onClose: () => void
}

// Блок 6: «Обновлено в ЧЧ:ММ» (сегодня) / «Обновлено ДД.ММ в ЧЧ:ММ» (не сегодня).
function formatUpdatedAt(iso: string): string {
  const d = new Date(iso)
  const now = new Date()
  const time = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
  const isToday = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
  if (isToday) return `Обновлено в ${time}`
  const date = d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' })
  return `Обновлено ${date} в ${time}`
}

export function EventDetailSheet({ event, onVote, onConfirmRelevant, onClose }: Props) {
  // По образцу EventAheadAlert.tsx: блокируем повторный тап по кнопкам
  // после голоса — сервер и так молча игнорирует второй голос того же
  // юзера (одно правило на событие в vote_on_event), но без этого кнопки
  // визуально выглядят активными, будто голос не засчитался.
  const [voted, setVoted] = useState(false)
  const [voteError, setVoteError] = useState<string | null>(null)
  // Блок 6: аналогично блокируем повторный тап по «Ещё актуально» —
  // RPC можно вызывать многократно, но кнопка не должна вести себя как
  // будто ничего не произошло.
  const [confirmed, setConfirmed] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [confirmError, setConfirmError] = useState<string | null>(null)

  // Хуки должны идти до раннего return — сброс по event?.id, аналогично
  // сбросу в EventAheadAlert по alerts[0]?.event.id.
  useEffect(() => {
    setVoted(false)
    setVoteError(null)
    setConfirmed(false)
    setConfirming(false)
    setConfirmError(null)
  }, [event?.id])

  if (!event) return null
  const cfg = EVENT_TYPE_CONFIG[event.type]
  const score = event.positiveVotes - event.negativeVotes
  const stale = isCameraStale(event)
  // Блок 6: expiresAt === null → событие не истекает (camera).
  const expiresIn = event.expiresAt === null
    ? null
    : Math.max(0, Math.round((new Date(event.expiresAt).getTime() - Date.now()) / 60_000))

  const handleVote = async (vote: 'yes' | 'no') => {
    if (voted) return
    const accepted = await onVote(event.id, vote)
    if (accepted) {
      setVoted(true)
      setVoteError(null)
    } else {
      setVoteError('Голос не принят: возможно, он уже учтён или действует ограничение частоты.')
    }
  }

  const handleConfirmRelevant = async () => {
    if (confirmed || confirming) return
    setConfirming(true)
    try {
      const accepted = await onConfirmRelevant(event.id)
      if (accepted) {
        setConfirmed(true)
        setConfirmError(null)
      } else {
        setConfirmError('Подтверждение не принято: возможно, событие уже подтверждено недавно или больше недоступно.')
      }
    } finally {
      setConfirming(false)
    }
  }

  return (
    <div style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.5)', zIndex: 600, display: 'flex', alignItems: 'flex-end' }} onClick={onClose}>
      <div style={{
        width: '100%', backgroundColor: COLORS.bgCard, borderRadius: `${RADIUS.xl}px ${RADIUS.xl}px 0 0`,
        padding: SPACING.md, paddingBottom: `calc(${SPACING.lg}px + env(safe-area-inset-bottom, 0px))`,
      }} onClick={(e) => e.stopPropagation()}>
        <div style={{ width: 40, height: 4, borderRadius: 2, backgroundColor: COLORS.border, margin: '0 auto 16px' }} />
        <div style={{ display: 'flex', alignItems: 'center', gap: SPACING.sm, marginBottom: SPACING.md }}>
          <div style={{
            width: 52, height: 52, borderRadius: '50%', backgroundColor: cfg.color + '22', border: `2px solid ${cfg.color}`,
            display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 26, flexShrink: 0,
          }}>{cfg.icon}</div>
          <div>
            <div style={{ fontSize: FONT.md, fontWeight: 700, color: COLORS.textPrimary }}>{cfg.label}</div>
            {event.description && <div style={{ fontSize: FONT.sm, color: COLORS.textSecond, marginTop: 2 }}>{event.description}</div>}
            <div style={{ fontSize: FONT.xs, color: COLORS.textDisabled, marginTop: 2 }}>
              {expiresIn === null ? 'Не истекает' : `Истекает через ${expiresIn} мин`}
            </div>
            {event.updatedAt && (
              <div style={{ fontSize: FONT.xs, color: COLORS.textDisabled, marginTop: 2 }}>{formatUpdatedAt(event.updatedAt)}</div>
            )}
          </div>
        </div>

        {stale && (
          <div style={{
            backgroundColor: COLORS.error + '18', border: `1px solid ${COLORS.error}`,
            borderRadius: RADIUS.md, padding: SPACING.sm, marginBottom: SPACING.sm,
            fontSize: FONT.sm, color: COLORS.textPrimary,
          }}>
            🔔 Эту камеру никто не подтверждал больше {CAMERA_STALE_DAYS} дней. Она всё ещё здесь?
          </div>
        )}

        <div style={{
          backgroundColor: COLORS.bgElevated, borderRadius: RADIUS.md, padding: SPACING.sm, marginBottom: SPACING.md,
          display: 'flex', justifyContent: 'space-between', alignItems: 'center',
        }}>
          <span style={{ fontSize: FONT.sm, color: COLORS.textSecond }}>Рейтинг события</span>
          <span style={{ fontSize: FONT.md, fontWeight: 700, color: score > 0 ? COLORS.success : score < 0 ? COLORS.error : COLORS.textSecond }}>
            {score > 0 ? `+${score}` : score}
          </span>
        </div>

        {event.authorId === 'osm' ? (
          <div style={{
            backgroundColor: COLORS.bgElevated, borderRadius: RADIUS.md,
            padding: SPACING.sm, marginBottom: SPACING.sm,
            color: COLORS.textSecond, fontSize: FONT.xs,
          }}>
            Данные OpenStreetMap. Голосование и подтверждение доступны только для событий водителей.
          </div>
        ) : (
          <>
            <div style={{ display: 'flex', gap: SPACING.sm, marginBottom: SPACING.sm }}>
              <button onClick={() => void handleVote('yes')} disabled={voted} style={{
                flex: 1, padding: '12px',
                backgroundColor: voted ? COLORS.bgElevated : COLORS.success + '22',
                border: `1px solid ${voted ? COLORS.border : COLORS.success}`,
                borderRadius: RADIUS.md, color: voted ? COLORS.textDisabled : COLORS.success,
                fontSize: FONT.base, fontWeight: 600, cursor: voted ? 'default' : 'pointer',
              }}>👍 Да ({event.positiveVotes})</button>
              <button onClick={() => void handleVote('no')} disabled={voted} style={{
                flex: 1, padding: '12px',
                backgroundColor: voted ? COLORS.bgElevated : COLORS.error + '22',
                border: `1px solid ${voted ? COLORS.border : COLORS.error}`,
                borderRadius: RADIUS.md, color: voted ? COLORS.textDisabled : COLORS.error,
                fontSize: FONT.base, fontWeight: 600, cursor: voted ? 'default' : 'pointer',
              }}>👎 Нет ({event.negativeVotes})</button>
            </div>
            {voteError && (
              <div role="alert" style={{ color: COLORS.error, fontSize: FONT.xs, marginBottom: SPACING.sm }}>{voteError}</div>
            )}
            {voted && (
              <div style={{ color: COLORS.textDisabled, fontSize: FONT.xs, marginBottom: SPACING.sm }}>
                Голос учтён. Повторный голос по событию доступен через 30 секунд.
              </div>
            )}

            {confirmError && (
              <div role="alert" style={{ color: COLORS.error, fontSize: FONT.xs, marginBottom: SPACING.sm }}>{confirmError}</div>
            )}
            {confirmed && (
              <div role="status" style={{ color: COLORS.textDisabled, fontSize: FONT.xs, marginBottom: SPACING.sm }}>
                Актуальность события подтверждена.
              </div>
            )}
            <button onClick={() => void handleConfirmRelevant()} disabled={confirmed || confirming} style={{
              width: '100%', padding: '12px', marginBottom: SPACING.sm,
              backgroundColor: confirmed ? COLORS.bgElevated : (stale ? COLORS.error + '18' : COLORS.bgElevated),
              border: `1px solid ${confirmed ? COLORS.border : (stale ? COLORS.error : COLORS.border)}`,
              borderRadius: RADIUS.md,
              color: confirmed ? COLORS.textDisabled : COLORS.textPrimary,
              fontSize: FONT.sm, fontWeight: 600, cursor: confirmed ? 'default' : 'pointer',
            }}>{confirmed ? '✅ Подтверждено' : '🔄 Ещё актуально'}</button>
          </>
        )}

        <button onClick={onClose} style={{ width: '100%', padding: '12px', backgroundColor: 'transparent', color: COLORS.textSecond, border: 'none', fontSize: FONT.sm, cursor: 'pointer' }}>Закрыть</button>
      </div>
    </div>
  )
}
