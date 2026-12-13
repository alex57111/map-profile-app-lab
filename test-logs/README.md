# Staging test logs

The staging app sends safe diagnostic batches to a dedicated Cloudflare Worker. Each event is sent immediately to the Cloudflare Worker. After accepting an event, the Worker triggers GitHub Actions to publish the latest report as an Actions artifact named `staging-test-logs`; brief bursts are coalesced. The report is also printed in the workflow job log.

- Source: Cloudflare Worker `map-profile-test-logs`, backed by Workers KV binding `TEST_LOGS`.
- Browser buffer: last 100 entries; pending uploads retry automatically.
- Worker retention: 7 days; report contains at most the latest 100 entries.
- GitHub Actions artifact retention: 7 days.
- Collection avoids form values, button text, precise GPS coordinates, passwords, and tokens.
- The browser sends no API token. The Worker accepts writes only from the GitHub Pages origin, validates the schema and size, and applies a best-effort per-IP request limit. The read endpoint requires a server-side bearer token.

## Cloudflare Worker deployment

The Worker source is `cloudflare/test-logs-worker.mjs`; its Wrangler configuration is `cloudflare/wrangler.toml`. The configuration binds `TEST_LOGS` to the existing namespace ID supplied for `map-profile-test-logs`.

The manual GitHub Actions workflow `deploy-test-logs-worker` deploys only this Worker. It does not publish Pages or touch the main application repository.

Required GitHub Actions repository secrets in `alex57111/map-profile-app-lab`:

- `CLOUDFLARE_API_TOKEN`: Cloudflare API token with Account permissions **Workers Scripts: Edit**, **Workers KV Storage: Edit**, and **Account Settings: Read** for the relevant account.
- `CLOUDFLARE_ACCOUNT_ID`: Cloudflare account ID.

The Worker must also retain these Cloudflare Worker secrets under Settings → Variables and Secrets:

- `REPORT_TOKEN`: bearer token used by the report endpoint. Keep it unchanged; `TEST_LOGS_API_TOKEN` in GitHub Actions must have the same value.
- `GITHUB_DISPATCH_TOKEN`: fine-grained GitHub token restricted to `alex57111/map-profile-app-lab`, with **Actions: Read and write** permission. The Worker uses it to trigger the report workflow immediately after ingest.

Do not paste any token into chat. Do not create a plain-text variable for either Worker secret.

## Browser / report configuration

Add these repository Actions secrets:

- `TEST_LOGS_API_URL`: `https://map-profile-test-logs.avan77333.workers.dev`.
- `TEST_LOGS_API_TOKEN`: exactly the same random token configured as Cloudflare Worker secret `REPORT_TOKEN`.

Add this repository Actions variable:

- `VITE_TEST_LOG_ENDPOINT`: `https://map-profile-test-logs.avan77333.workers.dev`. This is public endpoint configuration, not a secret.

The `pages-staging` workflow embeds the endpoint in the static build. The Worker dispatches `sync-staging-test-logs` immediately after a successful ingest; the report workflow has no five-minute schedule. Manual dispatch remains available for diagnostics.

## Endpoints

- `GET /health` — public health check.
- `POST /ingest` — browser log ingestion, restricted to origin `https://alex57111.github.io`.
- `GET /report` — latest 100 records; requires `Authorization: Bearer <REPORT_TOKEN>`.

Workflow logs and artifacts are visible according to repository access settings. Do not put personal data, form contents, precise coordinates, or secrets in test-log details.
