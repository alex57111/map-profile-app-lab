# GPS Simulator preview testing

The isolated Cloudflare Pages project is `map-profile-app-lab-preview`.

## Preview backend

- Only the Cloudflare **preview** build is connected to Supabase project `map-profile-app-copychatGPT`.
- Preview build variables: `VITE_USE_SUPABASE=true`, `VITE_STAGING=true`, `VITE_STAGING_CHAT_URL`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`; Cloudflare Pages build runtime is pinned to Node.js 22 by the repository-root `.node-version` file.
- The Pages **production** environment remains `VITE_USE_SUPABASE=false`; production deployments are disabled.
- The Lab GitHub Pages staging workflow remains in Mock mode and cannot synchronize events between devices. Use only the Cloudflare Preview URL for two-device Telegram tests.
- The app uses the existing `road_events` table, `create_road_event` RPC and existing `notify-event` Edge Function. Events created in this preview are persistent in the shared test database and may be posted by the configured Telegram bot to the existing group/topics.
- GPS Simulator mode allows event creation, voting and confirmations using simulated coordinates. Simulated driver presence writes only to the isolated `test_user_presence` table and never to real `user_presence`; the online list is visible to authenticated Telegram users; the caller's own session is filtered from the returned markers. To see another simulated device, enable GPS Simulator on both devices.
- The browser only receives the Supabase anon/publishable key. Never put service-role keys or Telegram bot tokens in Vite variables.

## Manual test

1. Set the test bot Menu Button URL to `https://feat-gps-simulator.map-profile-app-lab-preview.pages.dev`.
2. Open the Mini App through that test bot on two devices and confirm Telegram authentication succeeds.
3. Create a deliberate test event on device A. Real GPS or GPS Simulator may be used.
4. Confirm the event appears on device B without refreshing.
5. Confirm the Telegram post appears in the configured group/topic.
6. Vote or confirm from device B and verify the change appears on device A.
7. A user can vote only once per event direction; repeated attempts are rejected. A 30-second per-user rate limit also applies across events. The UI reports if a vote was not applied.
8. To test event removal, submit accepted negative votes from two different authenticated Telegram users. One user cannot cast the same event vote twice. An admin negative vote expires the event immediately. Verify the event disappears from both maps and its Telegram post is removed.
9. Enable GPS Simulator and verify its screen-fixed arrow, simulated position, quality, speed, heading and proximity alerts.
10. Turn GPS Simulator off and verify the real GPS source resumes.

## Isolation boundary

- Preview-only migrations `0015_event_action_acceptance.sql` and `0016_isolated_test_presence.sql` add explicit action-result RPCs and an isolated test-presence table. They do not alter existing tables, policies, publications, cron jobs or Edge Functions.
- No production project or primary bot configuration was changed.
- This is a shared test backend, not a separate database: event writes are persistent in `map-profile-app-copychatGPT`. Simulated presence is separated into `test_user_presence`; real drivers remain in `user_presence`. The user explicitly accepted use of its existing events and Telegram group for coordinated testing.
- The old GitHub Pages URL (`/map-profile-app-lab/`) builds in Mock mode and is not suitable for shared event testing.
