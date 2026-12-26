# Lab Telegram allowlist

This isolated change is based on the v3.5 checkpoint and is intended for Lab only.

## Access policy
- The sole allowed Telegram account is @SVzer09, resolved from the existing verified Supabase account to immutable Telegram user ID 6860457401.
- Only that Supabase auth user is inserted into the private access allowlist with role super_admin.
- The allowlist is stored in a non-exposed private schema. Public and authenticated roles have no table privileges.
- The app's profile reads/updates and privileged event/presence RPCs check the allowlist. Existing sessions for other users remain JWT-valid until expiry but are denied access by RLS/RPC checks.
- Other Telegram accounts receive HTTP 403 from telegram-auth. If TELEGRAM_ALLOWED_USER_ID is missing or malformed, the function fails closed with HTTP 503.
- The username is not used as the authorization key because Telegram usernames can change.

## Signature verification
- HMAC-SHA256 with TELEGRAM_BOT_TOKEN remains supported.
- If HMAC fails and TELEGRAM_BOT_ID is configured, Telegram's official third-party Ed25519 validation is attempted.
- Ed25519 requires the raw initData signature field and numeric bot ID. No unsigned fallback exists.

## Required Lab Edge Function environment
- TELEGRAM_ALLOWED_USER_ID: 6860457401.
- TELEGRAM_BOT_ID: numeric ID of @MapProfileLabBot, required for Ed25519 fallback.
- TELEGRAM_BOT_TOKEN: existing HMAC path; retain if configured.

Do not put bot tokens in the repository or chat. Do not deploy the Edge Function or apply migration 0024 until the bot ID is confirmed and the Lab-only deployment/database change is explicitly approved.

No production resource, Main branch, or v3.5 checkpoint is changed by this PR.
