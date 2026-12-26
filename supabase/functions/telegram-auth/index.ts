// Telegram Mini App auth: HMAC + official Ed25519 fallback; one allowlisted Lab user.
import { createClient } from 'npm:@supabase/supabase-js@2'
import { derivePassword, displayNameOf, tgEmail, verifyInitDataDetailed, verifyInitDataEd25519 } from './verify.ts'
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })
}
// deno-lint-ignore no-explicit-any
async function findUserIdByEmail(admin: any, email: string): Promise<string | null> {
  for (let page = 1; page <= 20; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 })
    if (error) return null
    // deno-lint-ignore no-explicit-any
    const u = data.users.find((x: any) => x.email?.toLowerCase() === email)
    if (u) return u.id
    if (data.users.length < 1000) return null
  }
  return null
}
Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405)
  const botToken = Deno.env.get('TELEGRAM_BOT_TOKEN') ?? ''
  // Telegram bot tokens start with the numeric bot ID; allow an explicit override.
  const botId = Deno.env.get('TELEGRAM_BOT_ID') ?? (botToken.match(/^(\\d+):/)?.[1] ?? '')
  const url = Deno.env.get('SUPABASE_URL')
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY')
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if ((!botToken && !botId) || !url || !anonKey || !serviceKey) return json({ error: 'not_configured' }, 503)
  let initData = ''
  try { initData = String((await req.json())?.initData ?? '') } catch { return json({ error: 'bad_request' }, 400) }
  let verification = botToken
    ? await verifyInitDataDetailed(initData, botToken)
    : { user: null, reason: 'empty' as const }
  if (!verification.user && botId) {
    const ed25519 = await verifyInitDataEd25519(initData, botId)
    if (ed25519.user) verification = ed25519
    else if (!botToken) verification = ed25519
  }
  if (!verification.user) {
    console.warn('telegram-auth: initData rejected', { reason: verification.reason, initDataLength: initData.length })
    return json({ error: 'invalid_init_data' }, 401)
  }
  const tgUser = verification.user
  const opts = { auth: { persistSession: false, autoRefreshToken: false } }
  const admin = createClient(url, serviceKey, opts)
  const anon = createClient(url, anonKey, opts)
  // The database private allowlist is the source of truth; service_role is the only caller.
  const { data: allowed, error: allowError } = await admin.rpc('is_telegram_user_allowed', {
    p_telegram_user_id: tgUser.id,
  })
  if (allowError) {
    console.error('telegram-auth: allowlist lookup failed', allowError.message)
    return json({ error: 'access_check_failed' }, 503)
  }
  if (allowed !== true) return json({ error: 'access_denied' }, 403)
  const email = tgEmail(tgUser.id)
  const password = await derivePassword(serviceKey, tgUser.id)
  const signIn = () => anon.auth.signInWithPassword({ email, password })
  try {
    let { data, error } = await signIn()
    if (error) {
      const created = await admin.auth.admin.createUser({
        email, password, email_confirm: true,
        user_metadata: { telegram_id: tgUser.id, username: tgUser.username ?? null },
      })
      if (created.error) {
        const id = await findUserIdByEmail(admin, email)
        if (!id) { console.error('telegram-auth: createUser:', created.error.message); return json({ error: 'create_failed' }, 500) }
        const upd = await admin.auth.admin.updateUserById(id, { password })
        if (upd.error) { console.error('telegram-auth: updateUser:', upd.error.message); return json({ error: 'update_failed' }, 500) }
      } else {
        await admin.from('profiles').update({ display_name: displayNameOf(tgUser) }).eq('id', created.data.user.id)
      }
      ;({ data, error } = await signIn())
    }
    if (error || !data.session || !data.user) {
      console.error('telegram-auth: signIn:', error?.message ?? 'no_session')
      return json({ error: 'sign_in_failed' }, 500)
    }
    // Promotion is only reachable after valid Telegram signature and exact allowlist match.
    const { error: roleError } = await admin.from('profiles').update({ is_admin: true }).eq('id', data.user.id)
    if (roleError) { console.error('telegram-auth: admin promotion failed', roleError.message); return json({ error: 'admin_role_failed' }, 500) }
    const s = data.session
    return json({ access_token: s.access_token, refresh_token: s.refresh_token, expires_in: s.expires_in, token_type: s.token_type })
  } catch (e) {
    console.error('telegram-auth: exception:', e instanceof Error ? e.message : String(e))
    return json({ error: 'internal' }, 500)
  }
})
