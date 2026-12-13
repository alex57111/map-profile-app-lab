import { db } from './supabase'
import type { OnlineUser } from '../types/user'

// Real and simulated presence use separate tables/RPCs. GPS Simulator writes
// only to test_user_presence and can never overwrite a real driver position.
export const PRESENCE_ENABLED = import.meta.env.VITE_USE_SUPABASE === 'true'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const rpc = (name: string, args?: Record<string, unknown>) => (db as any).rpc(name, args)

async function report(name: 'report_presence' | 'report_test_presence', lat: number, lng: number, heading: number, speed: number): Promise<void> {
  if (!PRESENCE_ENABLED) return
  const { error } = await rpc(name, {
    p_lat: lat,
    p_lng: lng,
    p_heading: Number.isFinite(heading) ? heading : 0,
    p_speed: Number.isFinite(speed) ? speed : 0,
  })
  if (error) throw new Error(error.message)
}

export async function reportPresence(lat: number, lng: number, heading: number, speed: number): Promise<void> {
  return report('report_presence', lat, lng, heading, speed)
}

export async function reportTestPresence(lat: number, lng: number, heading: number, speed: number): Promise<void> {
  return report('report_test_presence', lat, lng, heading, speed)
}

async function remove(name: 'remove_presence' | 'remove_test_presence'): Promise<void> {
  if (!PRESENCE_ENABLED) return
  const { error } = await rpc(name)
  if (error) throw new Error(error.message)
}

export async function removePresenceRemote(): Promise<void> {
  return remove('remove_presence')
}

export async function removeTestPresenceRemote(): Promise<void> {
  return remove('remove_test_presence')
}

interface OnlineRow {
  user_id: string; display_name: string | null
  lat: number; lng: number; heading: number; speed: number
  updated_at: string; is_self: boolean
}

function mapOnlineRows(data: unknown): { user: OnlineUser; isSelf: boolean }[] {
  return ((data ?? []) as OnlineRow[]).map((r) => ({
    isSelf: r.is_self,
    user: {
      userId: r.user_id,
      displayName: r.display_name || 'Пользователь',
      lat: r.lat, lng: r.lng,
      heading: r.heading ?? 0, speed: r.speed ?? 0,
      status: (r.speed ?? 0) > 1 ? 'driving' : 'idle',
      updatedAt: Date.parse(r.updated_at) || Date.now(),
    },
  }))
}

/** Real online users; server returns rows only to admins. */
export async function fetchOnlineUsers(): Promise<{ user: OnlineUser; isSelf: boolean }[]> {
  if (!PRESENCE_ENABLED) return []
  const { data, error } = await rpc('get_online_users')
  if (error) throw new Error(error.message)
  return mapOnlineRows(data)
}

/** GPS Simulator participants; kept separate from real driver presence. */
export async function fetchTestOnlineUsers(): Promise<{ user: OnlineUser; isSelf: boolean }[]> {
  if (!PRESENCE_ENABLED) return []
  const { data, error } = await rpc('get_test_online_users')
  if (error) throw new Error(error.message)
  return mapOnlineRows(data)
}
