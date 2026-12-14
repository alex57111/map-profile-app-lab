import { useEffect, useState } from 'react'
import { COLORS, FONT, SPACING, RADIUS } from '../ui/tokens'
import { EVENT_TYPE_CONFIG } from '../../types/event'
import type { EventAlert } from '../../hooks/useEventsAhead'
import { recordTestLog } from '../../lib/testLog'

interface Props {
  alerts: EventAlert[]
  onVote: (eventId: string, vote: 'yes' | 'no') => Promise<boolean>
  onDismiss: (eventId?: string) => void
}

export function EventAheadAlert({ alerts, onVote, onDismiss }: Props) {
  const [voted, setVoted] = useState(false)
  const [voteError, setVoteError] = useState(false)
  const first = alerts[0]
  const firstId = first?.event.id
  useEffect(() => {
    setVoted(false)
    setVoteError(false)
    if (firstId) recordTestLog({ category: 'gps', action: 'gps_alert_displayed', details: {
      eventId: firstId, queueCount: alerts.length,
    } })
  }, [firstId, alerts.length])
  if (!first) return null

  const cfg = EVENT_TYPE_CONFIG[first.event.type]
  const dist = first.distanceM < 50 ? `${Math.round(first.distanceM)}м`
    : first.distanceM < 1000 ? `${Math.round(first.distanceM / 10) * 10}м`
    : `${(first.distanceM / 1000).toFixed(1)}км`

  const vote = async (value: 'yes' | 'no') => {
    if (voted) return
    setVoted(true)
    recordTestLog({ category: 'business', action: 'event_vote_ui_clicked', details: {
      eventId: first.event.id, vote: value,
    } })
    const accepted = await onVote(first.event.id, value)
    recordTestLog({ category: 'gps', action: 'gps_alert_vote_ack', details: {
      eventId: first.event.id, vote: value, result: accepted ? 'acknowledged' : 'rejected',
    } })
    if (!accepted) { setVoted(false); setVoteError(true); return }
    setVoteError(false)
    onDismiss(first.event.id)
  }

  return (
    <div role="alertdialog" aria-modal="true" aria-live="assertive" style={{
      position: 'absolute', inset: 0, zIndex: 600, display: 'flex',
      alignItems: 'center', justifyContent: 'center', padding: SPACING.md,
      background: 'rgba(0,0,0,0.48)',
    }} onClick={() => recordTestLog({ category: 'ui', action: 'gps_alert_backdrop_tap', details: {
      eventId: first.event.id, result: 'kept_open_until_vote',
    } })}>
      <section onClick={(event) => event.stopPropagation()} style={{ width: '100%', maxWidth: 460, padding: SPACING.lg,
        background: COLORS.bgCard, border: `2px solid ${cfg.color}`,
        borderRadius: RADIUS.xl, boxShadow: '0 16px 48px rgba(0,0,0,0.7)', textAlign: 'center' }}>
        <div style={{ fontSize: 56 }}>{cfg.icon}</div>
        <div style={{ color: cfg.color, fontSize: FONT.xs, fontWeight: 800, letterSpacing: 2 }}>ВПЕРЕДИ</div>
        <div style={{ color: COLORS.textPrimary, fontSize: FONT.xl, fontWeight: 800 }}>{cfg.label}</div>
        <div style={{ color: COLORS.textPrimary, fontSize: 34, fontWeight: 800, margin: '8px 0' }}>{dist}</div>
        {first.event.description && <div style={{ color: COLORS.textSecond, fontSize: FONT.sm }}>{first.event.description}</div>}
        <div style={{ color: COLORS.textSecond, fontSize: FONT.xs, margin: '10px 0 16px' }}>
          👍 {first.event.positiveVotes} · 👎 {first.event.negativeVotes}
          {alerts.length > 1 ? ` · В очереди ещё ${alerts.length - 1}` : ''}
        </div>
        <div style={{ display: 'flex', gap: SPACING.sm }}>
          <button onClick={() => void vote('yes')} disabled={voted} style={{ ...voteButton, flex: 1, color: COLORS.success, borderColor: COLORS.success }}>👍 Есть</button>
          <button onClick={() => void vote('no')} disabled={voted} style={{ ...voteButton, flex: 1, color: COLORS.error, borderColor: COLORS.error }}>👎 Нет</button>
        </div>
        {voteError && <div role="alert" style={{ color: COLORS.error, fontSize: FONT.xs, marginTop: SPACING.sm }}>Голос не принят сервером. Алерт остаётся.</div>}
      </section>
    </div>
  )
}

const voteButton = {
  minHeight: 54, padding: '12px 16px', border: '2px solid',
  borderRadius: RADIUS.lg, fontSize: FONT.base, fontWeight: 800,
  background: COLORS.bgElevated, cursor: 'pointer', WebkitTapHighlightColor: 'transparent',
} as const
