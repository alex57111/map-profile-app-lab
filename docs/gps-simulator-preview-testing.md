# GPS Simulator preview testing

The isolated Cloudflare Pages project is `map-profile-app-lab-preview`.

## Preview backend

- Only the Cloudflare **preview** build is connected to Supabase project `map-profile-app-copychatGPT`.
- Preview build variables: `VITE_USE_SUPABASE=true`, `VITE_STAGING=true`, `VITE_STAGING_CHAT_URL`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`; Node build version is pinned to 22.
- The Pages **production** environment remains `VITE_USE_SUPABASE=false`; production deployments are disabled.
- The Lab GitHub Pages staging workflow remains in Mock mode and cannot synchronize events between devices. Use only the Cloudflare Preview URL for two-device Telegram tests.
- The app uses the existing `road_events` table, `create_road_event` RPC and existing `notify-event` Edge Function. Events created in this preview are persistent in the shared test database and may be posted by the configured Telegram bot to the existing group/topics.
- GPS Simulator mode allows event creation, voting and confirmations using simulated coordinates. Remote driver presence remains suspended during simulation.
- The browser only receives the Supabase anon/publishable key. Never put service-role keys or Telegram bot tokens in Vite variables.

## Manual test

1. Set the test bot Menu Button URL to `https://feat-gps-simulator.map-profile-app-lab-preview.pages.dev`.
2. Open the Mini App through that test bot on two devices and confirm Telegram authentication succeeds.
3. Create a deliberate test event on device A. Real GPS or GPS Simulator may be used.
4. Confirm the event appears on device B without refreshing.
5. Confirm the Telegram post appears in the configured group/topic.
6. Vote or confirm from device B and verify the change appears on device A.
7. A repeated vote by the same user is rate-limited for 30 seconds. The UI reports if a vote was not applied.
8. To test event removal, submit two accepted negative votes for the event with at least 30 seconds between votes. Verify the event disappears from both maps and its Telegram post is removed.
9. Enable GPS Simulator and verify its screen-fixed arrow, simulated position, quality, speed, heading and proximity alerts.
10. Turn GPS Simulator off and verify the real GPS source resumes.

## Isolation boundary

- No database schema, RLS policy, publication, RPC, cron job or Edge Function was modified for this preview connection.
- No production project or primary bot configuration was changed.
- This is a shared test backend, not a separate database: event writes are persistent in `map-profile-app-copychatGPT`. The user explicitly accepted use of its existing events and Telegram group for coordinated testing.
- The old GitHub Pages URL (`/map-profile-app-lab/`) builds in Mock mode and is not suitable for shared event testing.
