// Заход 57: вход через Telegram Mini App.
// Клиент шлёт сырую строку initData; функция проверяет подпись (HMAC с токеном бота),
// находит/создаёт аккаунт по Telegram-ID и возвращает обычную сессию Supabase.
// Один человек = один аккаунт (email tg<ID>@telegram-miniapp.local, пароль выводится
// из секрета проекта). Анонимный вход остаётся запасным путём на клиенте.
//
// Секрет, который нужно задать вручную: TELEGRAM_BOT_TOKEN
// (Dashboard → Edge Functions → Secrets). SUPABASE_URL / SUPABASE_ANON_KEY /
// SUPABASE_SERVICE_ROLE_KEY Supabase подставляет автоматически.
import { createClient } from 'npm:@supabase/supabase-js@2'
import { derivePassword, displayNameOf, tgEmail, verifyInitDataDetailed } from './verify.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  })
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

  const botToken = Deno.env.get('TELEGRAM_BOT_TOKEN')
  const url = Deno.env.get('SUPABASE_URL')
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY')
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!botToken || !url || !anonKey || !serviceKey) {
    console.error('telegram-auth: не настроено (нет TELEGRAM_BOT_TOKEN или ключей проекта)')
    return json({ error: 'not_configured' }, 503)
  }

  let initData = ''
  try { initData = String((await req.json())?.initData ?? '') } catch { return json({ error: 'bad_request' }, 400) }

  const verification = await verifyInitDataDetailed(initData, botToken)
  if (!verification.user) {
    // Log only a fixed reason code and input length; never log initData, hash, token, or Telegram ID.
    console.warn('telegram-auth: initData rejected', { reason: verification.reason, initDataLength: initData.length })
    return json({ error: 'invalid_init_data' }, 401)
  }
  const tgUser = verification.user

  const email = tgEmail(tgUser.id)
  const password = await derivePassword(serviceKey, tgUser.id)
  const opts = { auth: { persistSession: false, autoRefreshToken: false } }
  const admin = createClient(url, serviceKey, opts)
  const anon = createClient(url, anonKey, opts)

  const signIn = () => anon.auth.signInWithPassword({ email, password })

  try {
    let { data, error } = await signIn()
    if (error) {
      // Первый вход этого человека — создаём аккаунт.
      const created = await admin.auth.admin.createUser({
        email, password, email_confirm: true,
        user_metadata: { telegram_id: tgUser.id, username: tgUser.username ?? null },
      })
      if (created.error) {
        // Аккаунт уже есть, но пароль не подошёл (например, сменился ключ проекта) — чиним.
        const id = await findUserIdByEmail(admin, email)
        if (!id) { console.error('telegram-auth: createUser:', created.error.message); return json({ error: 'create_failed' }, 500) }
        const upd = await admin.auth.admin.updateUserById(id, { password })
        if (upd.error) { console.error('telegram-auth: updateUser:', upd.error.message); return json({ error: 'update_failed' }, 500) }
      } else {
        // Профиль создан триггером с именем «Водитель» — подставляем имя из Telegram.
        await admin.from('profiles').update({ display_name: displayNameOf(tgUser) }).eq('id', created.data.user.id)
      }
      ;({ data, error } = await signIn())
    }
    if (error || !data.session) {
      console.error('telegram-auth: signIn:', error?.message ?? 'нет сессии')
      return json({ error: 'sign_in_failed' }, 500)
    }
    const s = data.session
    return json({
      access_token: s.access_token,
      refresh_token: s.refresh_token,
      expires_in: s.expires_in,
      token_type: s.token_type,
    })
  } catch (e) {
    console.error('telegram-auth: исключение:', e instanceof Error ? e.message : String(e))
    return json({ error: 'internal' }, 500)
  }
})
