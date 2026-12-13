# GPS Simulator preview testing

The isolated Cloudflare Pages project is `map-profile-app-lab-preview`.

## Preview backend

- Only the Cloudflare **preview** build is connected to Supabase project `map-profile-app-copychatGPT`.
- Preview build variables: `VITE_USE_SUPABASE=true`, `VITE_STAGING=true`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`.
- The Pages **production** environment remains `VITE_USE_SUPABASE=false`; production deployments are disabled.
- The Lab GitHub Pages staging workflow remains in Mock mode.
- The app uses the existing `road_events` table, `create_road_event` RPC and existing `notify-event` Edge Function. Events created in this preview are therefore written to the connected project's normal event table and may be posted by that project's configured Telegram bot to its configured group/topics.
- Do not use this preview for fake/test events if you do not want them persisted or posted. GPS Simulator mode blocks event creation and voting; turn it off before testing real-GPS event creation.
- The browser only receives the Supabase anon/publishable key. Never put service-role keys or Telegram bot tokens in Vite variables.

## Manual test

1. Open the Mini App through the **test bot** whose token is configured in this Supabase project.
2. Confirm Telegram authentication succeeds and the map loads.
3. On two devices, open the same Preview through that bot.
4. Create an event on device A with GPS Simulator **off** and real GPS available.
5. Confirm the event appears on device B without refreshing.
6. Confirm the Telegram post appears in the configured group/topic.
7. Vote or confirm from device B and verify the change appears on device A.
8. Enable GPS Simulator and verify its screen-fixed arrow, simulated position, quality, speed, heading and proximity alerts. Create/vote on a deliberate test event; remote presence must remain blocked during simulation.
9. Turn GPS Simulator off and verify the real GPS source resumes.

## Isolation boundary

- No database schema, RLS policy, publication, RPC, cron job or Edge Function was modified for this preview connection.
- No production project or primary bot configuration was changed.
- This is a shared test backend, not a separate database: event writes are persistent in `map-profile-app-copychatGPT`. The user explicitly accepted use of its existing events and Telegram group for coordinated testing.
