import { useEffect, useState } from 'react'
import { COLORS, FONT, SPACING, RADIUS } from '../ui/tokens'
import { EVENT_TYPE_CONFIG } from '../../types/event'
import type { ProximityAlert } from '../../hooks/useProximityAlerts'

interface Props {
  alerts: ProximityAlert[]
  onVote: (eventId: string, vote: 'yes' | 'no') => Promise<boolean>
  onDismiss: (eventId?: string) => void
}

export function ProximityToast({ alerts, onVote, onDismiss }: Props) {
  const [voted, setVoted] = useState(false)
  const [voteError, setVoteError] = useState(false)
  const first = alerts[0]
  const firstId = first?.event.id

  useEffect(() => { setVoted(false); setVoteError(false) }, [firstId])
  if (!first) return null

  const cfg = EVENT_TYPE_CONFIG[first.event.type]
  const distance = first.distanceM
  const dist = distance < 50 ? `${Math.round(distance)} м`
    : distance < 1000 ? `${Math.round(distance / 10) * 10} м`
    : `${(distance / 1000).toFixed(1)} км`

  const vote = async (value: 'yes' | 'no') => {
    if (voted) return
    setVoted(true)
    const accepted = await onVote(first.event.id, value)
    if (!accepted) { setVoted(false); setVoteError(true); return }
    setVoteError(false)
    onDismiss(first.event.id)
  }

  return (
    <div role="alertdialog" aria-modal="true" aria-live="assertive" style={{
      position: 'absolute', inset: 0, zIndex: 600, display: 'flex',
      alignItems: 'center', justifyContent: 'center', padding: SPACING.md,
      background: 'rgba(0,0,0,0.48)',
    }}>
      <section style={{
        width: '100%', maxWidth: 460, padding: SPACING.lg,
        background: COLORS.bgCard, border: `2px solid ${cfg.color}`,
        borderRadius: RADIUS.xl, boxShadow: '0 16px 48px rgba(0,0,0,0.7)',
        textAlign: 'center',
      }}>
        <div style={{ fontSize: 56, lineHeight: 1.1, marginBottom: SPACING.sm }}>{cfg.icon}</div>
        <div style={{ color: cfg.color, fontSize: FONT.xs, fontWeight: 800, letterSpacing: 2 }}>
          {first.dir === 'ahead' ? 'ВПЕРЕДИ' : 'РЯДОМ'}
        </div>
        <div style={{ color: COLORS.textPrimary, fontSize: FONT.xl, fontWeight: 800, marginTop: 6 }}>{cfg.label}</div>
        <div style={{ color: distance < 100 ? COLORS.error : COLORS.textPrimary, fontSize: 34, fontWeight: 800, fontVariantNumeric: 'tabular-nums', margin: '8px 0' }}>{dist}</div>
        {first.event.description && <div style={{ color: COLORS.textSecond, fontSize: FONT.sm, marginBottom: SPACING.sm }}>{first.event.description}</div>}
        <div style={{ color: COLORS.textSecond, fontSize: FONT.xs, marginBottom: SPACING.md }}>
          👍 {first.event.positiveVotes} · 👎 {first.event.negativeVotes}
          {alerts.length > 1 ? ` · В очереди ещё ${alerts.length - 1}` : ''}
        </div>
        <div style={{ display: 'flex', gap: SPACING.sm }}>
          <button onClick={() => void vote('yes')} disabled={voted} style={{ ...voteButton, flex: 1, color: COLORS.success, borderColor: COLORS.success, background: 'rgba(22,163,74,0.14)', opacity: voted ? 0.55 : 1 }}>👍 Есть</button>
          <button onClick={() => void vote('no')} disabled={voted} style={{ ...voteButton, flex: 1, color: COLORS.error, borderColor: COLORS.error, background: 'rgba(220,38,38,0.14)', opacity: voted ? 0.55 : 1 }}>👎 Нет</button>
        </div>
        {voteError && <div role="alert" style={{ color: COLORS.error, fontSize: FONT.xs, marginTop: SPACING.sm }}>Голос не принят сервером. Алерт остаётся до успешного подтверждения.</div>}
      </section>
    </div>
  )
}

const voteButton = {
  minHeight: 54, padding: '12px 16px', border: '2px solid',
  borderRadius: RADIUS.lg, fontSize: FONT.base, fontWeight: 800,
  cursor: 'pointer', WebkitTapHighlightColor: 'transparent',
} as const
