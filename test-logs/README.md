# Staging test logs

The staging app sends safe diagnostic batches to a dedicated Cloudflare Worker. Each event is sent immediately to the Cloudflare Worker. After accepting an event, the Worker triggers GitHub Actions to publish the latest report as an Actions artifact named `staging-test-logs`; brief bursts are coalesced. The report is also printed in the workflow job log.

- Source: Cloudflare Worker `map-profile-test-logs`, backed by Workers KV binding `TEST_LOGS`.
- Browser buffer: last 100 entries; pending uploads retry automatically.
- Worker retention: 7 days; report contains at most the latest 100 entries.
- GitHub Actions artifact retention: 7 days.
- Collection avoids form values, button text, precise GPS coordinates, passwords, and tokens.
- The browser sends no API token. The Worker accepts writes only from the GitHub Pages origin, validates the schema and size, and applies a best-effort per-IP request limit. The read endpoint requires a server-side bearer token.

## Cloudflare Worker setup

1. Deploy the source in `cloudflare/test-logs-worker.mjs` as Worker `map-profile-test-logs`.
2. Keep the existing KV binding: variable `TEST_LOGS`, namespace `map-profile-test-logs`.
3. In Worker Settings → Variables and Secrets, add secret `REPORT_TOKEN`.
4. Add secret `GITHUB_DISPATCH_TOKEN`: a fine-grained GitHub token restricted to `alex57111/map-profile-app-lab` with **Actions: Read and write** permission. The Worker uses it only to dispatch the report workflow immediately after receiving logs.
5. The Worker exposes:
   - `GET /health` — public health check.
   - `POST /ingest` — browser log ingestion, restricted to origin `https://alex57111.github.io`.
   - `GET /report` — latest 100 records; requires `Authorization: Bearer <REPORT_TOKEN>`.

## GitHub Actions configuration

Add these repository Actions secrets in `alex57111/map-profile-app-lab`:

- `TEST_LOGS_API_URL`: Worker base URL, e.g. `https://map-profile-test-logs.<account-subdomain>.workers.dev` (no trailing slash required).
- `TEST_LOGS_API_TOKEN`: exactly the same random token configured as Cloudflare Worker secret `REPORT_TOKEN`.

Add this repository Actions variable:

- `VITE_TEST_LOG_ENDPOINT`: same Worker base URL. It is public endpoint configuration, not a secret.

After setting the variable, rerun `pages-staging` to embed the endpoint in the static build. The Worker now dispatches `sync-staging-test-logs` immediately after a successful ingest; the workflow no longer runs on a five-minute schedule. Manual dispatch remains available for diagnostics.

Workflow logs and artifacts are visible according to repository access settings. Do not put personal data, form contents, precise coordinates, or secrets in test-log details.
