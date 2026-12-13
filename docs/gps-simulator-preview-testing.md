# GPS Simulator preview testing

The isolated Cloudflare Pages project is `map-profile-app-lab-preview`.

## Preview backend

- Only the Cloudflare **preview** build is connected to Supabase project `map-profile-app-copychatGPT`.
- Preview build variables: `VITE_USE_SUPABASE=true`, `VITE_STAGING=true`, `VITE_STAGING_CHAT_URL`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`; Node build version is pinned to 22.
- The Pages **production** environment remains `VITE_USE_SUPABASE=false`; production deployments are disabled.
- The Lab GitHub Pages staging workflow remains in Mock mode and cannot synchronize events between devices. Use only the Cloudflare Preview URL for two-device Telegram tests.
- The app uses the existing `road_events` table, `create_road_event` RPC and existing `notify-event` Edge Function. Events created in this preview are therefore written to the connected project's normal event table and may be posted by that project's configured Telegram bot to its configured group/topics.
- GPS Simulator mode allows event creation, voting and confirmations using simulated coordinates. These records persist in the shared test database and may be posted to the configured Telegram group. Use deliberate test events only.
- The browser only receives the Supabase anon/publishable key. Never put service-role keys or Telegram bot tokens in Vite variables.

## Manual test

1. Open the Mini App through the **test bot** whose token is configured in this Supabase project.
2. Confirm Telegram authentication succeeds and the map loads.
3. On two devices, open the same Preview through that bot.
4. Create a deliberate test event on device A. Real GPS or GPS Simulator may be used.
5. Confirm the event appears on device B without refreshing.
6. Confirm the Telegram post appears in the configured group/topic.
7. Vote or confirm from device B and verify the change appears on device A.
8. Enable GPS Simulator and verify its screen-fixed arrow, simulated position, quality, speed, heading and proximity alerts. Remote driver presence remains suspended during simulation.
9. Turn GPS Simulator off and verify the real GPS source resumes.

## Isolation boundary

- No database schema, RLS policy, publication, RPC, cron job or Edge Function was modified for this preview connection.
- No production project or primary bot configuration was changed.
- This is a shared test backend, not a separate database: event writes are persistent in `map-profile-app-copychatGPT`. The user explicitly accepted use of its existing events and Telegram group for coordinated testing.
- The Telegram test bot Menu Button must point to `https://feat-gps-simulator.map-profile-app-lab-preview.pages.dev`. The old GitHub Pages URL (`/map-profile-app-lab/`) builds in Mock mode.
