# Lab Telegram allowlist

This isolated change is based on the v3.5 checkpoint and is intended for Lab only.

## Access policy
- Only the configured numeric Telegram user ID may authenticate.
- That account is promoted to profiles.is_admin = true after cryptographic Telegram initData verification.
- Other verified Telegram accounts receive HTTP 403.
- If TELEGRAM_ALLOWED_USER_ID is missing or malformed, the function fails closed with HTTP 503.
- The username is not used as an authorization key because Telegram usernames can change.

## Signature verification
- HMAC-SHA256 with TELEGRAM_BOT_TOKEN remains supported.
- If HMAC fails and TELEGRAM_BOT_ID is configured, Telegram's official third-party Ed25519 validation is attempted.
- Ed25519 requires the raw initData signature field and numeric bot ID. No unsigned fallback exists.

## Required Lab Edge Function environment
- TELEGRAM_ALLOWED_USER_ID: numeric Telegram user ID of the sole permitted owner.
- TELEGRAM_BOT_ID: numeric ID of @MapProfileLabBot, required for Ed25519 fallback.
- TELEGRAM_BOT_TOKEN: existing HMAC path; retain if configured.

Do not put bot tokens in the repository or chat. Configure values only in the Lab Supabase Edge Function environment. Do not deploy this function or change Supabase secrets until numeric IDs are confirmed and Lab deployment is explicitly approved.

No SQL migration, production resource, Main branch, or v3.5 checkpoint is changed by this PR.
