# Staging test logs

The staging app sends safe diagnostic batches to a dedicated Cloudflare Worker. A scheduled GitHub Actions workflow reads the latest report every 5 minutes and publishes it as an Actions artifact named `staging-test-logs`. The report is also printed in the workflow job log for inspection without manual downloads.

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
4. The Worker exposes:
   - `GET /health` — public health check.
   - `POST /ingest` — browser log ingestion, restricted to origin `https://alex57111.github.io`.
   - `GET /report` — latest 100 records; requires `Authorization: Bearer <REPORT_TOKEN>`.

## GitHub Actions configuration

Add these repository Actions secrets in `alex57111/map-profile-app-lab`:

- `TEST_LOGS_API_URL`: Worker base URL, e.g. `https://map-profile-test-logs.<account-subdomain>.workers.dev` (no trailing slash required).
- `TEST_LOGS_API_TOKEN`: exactly the same random token configured as Cloudflare Worker secret `REPORT_TOKEN`.

Add this repository Actions variable:

- `VITE_TEST_LOG_ENDPOINT`: same Worker base URL. It is public endpoint configuration, not a secret.

After setting the variable, rerun `pages-staging` to embed the endpoint in the static build. Then run `sync-staging-test-logs` manually once to verify retrieval; subsequent runs occur every 5 minutes.

Workflow logs and artifacts are visible according to repository access settings. Do not put personal data, form contents, precise coordinates, or secrets in test-log details.
