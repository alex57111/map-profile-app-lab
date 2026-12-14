# Lab Preview backend contract

## Environment separation

The Cloudflare Pages project `map-profile-app-lab-preview` uses the active Supabase test project `map-profile-app-copychatGPT` in `eu-west-1` for Preview builds only.

Preview build variables:

- `VITE_USE_SUPABASE=true`
- `VITE_STAGING=true`
- `VITE_SUPABASE_URL`: the test project's API URL
- `VITE_SUPABASE_ANON_KEY`: the test project's public publishable key

The publishable key is intended for browser use. Cloudflare stores Preview build variables as encrypted Pages variables so they are available to the Vite build. This does not make them private in the browser bundle: the Supabase publishable key and project URL are public client configuration, never service-role credentials. A Supabase service-role key must never be placed in Vite variables or client bundles.

Production Pages configuration remains unchanged: `VITE_USE_SUPABASE=false`; production deployments remain disabled.

Preview configuration was verified through the Cloudflare Pages project API after setting the build variables. The production environment was re-read separately and remains on Mock Backend; automatic production deployments remain disabled.

## Shared road events

- `public.road_events` is the shared persistent source of truth.
- Initial and recovery snapshots are fetched through PostgREST.
- Realtime subscribes to `public.road_events` through `supabase_realtime`.
- The client performs periodic and foreground resyncs as a recovery path.
- RLS read policy and the table's Realtime publication membership were verified in the test project before enabling this Preview.

## Authentication and test writes

The test project has an active `telegram-auth` Edge Function. Strict Supabase mode requires a verified Telegram Mini App session for write operations; a browser-only anonymous session is not allowed to create or vote on events.

The existing `notify-event-sync` cron job runs against the test project's configured Telegram test destination. Events created in this Preview are persistent test data and may be forwarded to that test destination. Do not use production incidents or personal coordinates as test data.

The Cloudflare Pages build command runs `npm run verify:pages-env` before Vite. It fails the Preview build if the shared test backend variables are missing or point to another project, and fails a production build if Supabase is accidentally enabled there. This prevents a silent Mock Backend fallback in future Lab builds.

## Operational rules

- Do not add service-role credentials to the client.
- Do not disable RLS to make a subscription work.
- Do not silently fall back to Mock Backend if Supabase is selected but unavailable; surface the backend error.
- Do not point Preview at the production project.
- Production configuration is not modified by Lab Preview changes.
