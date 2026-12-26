# Lab Telegram allowlist

This isolated change is based on the v3.5 checkpoint and is intended for the private Lab only.

## Access policy
- The sole permitted Telegram account is @SVzer09, Telegram user ID `6860457401`.
- The app reads `Telegram.WebApp.initDataUnsafe.user.id` and sends that numeric ID to the Lab `telegram-auth` Edge Function.
- The Edge Function checks the ID against the private database allowlist. Only ID `6860457401` is enabled with role `super_admin`.
- The existing Supabase auth user/session flow is retained; the allowlist and existing profile/data access gates remain in place.
- Other IDs are denied with HTTP 403. Malformed IDs are denied with HTTP 400.
- Username is not used as the authorization key.

## Explicit Lab-only limitation
- This MVP intentionally does not verify Telegram initData signatures.
- A client can forge the submitted numeric ID and impersonate the allowlisted account. This is a known and accepted limitation for private Lab testing only.
- Do not use this flow in Production or expose the Lab to the public internet.
- Re-enable server-side Telegram initData verification before any public release.

## Deployment boundaries
- Dedicated test Supabase project: `rozkposfqotsgkoqqabm`.
- No Production resources, Main branch, or v3.5 checkpoint are changed.
- PR remains Draft and is not merged.
