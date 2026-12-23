# Staging test logs

The staging app sends safe diagnostic batches to a dedicated Cloudflare Worker. Events are buffered for at most 1 second during normal operation and sent in batches of up to 10. Failed uploads remain in local storage and retry with bounded backoff.

- Source: Cloudflare Worker `map-profile-test-logs`, backed by Workers KV binding `TEST_LOGS`.
- Browser buffer: last 100 entries; pending uploads retry automatically.
- Worker retention: 7 days; report contains at most the latest 100 entries.
- Collection avoids form values, button text, precise GPS coordinates, passwords, and tokens.
- The browser sends no API token. The Worker validates the schema and size, restricts allowed origins, and applies a best-effort per-IP request limit. The read endpoint requires a server-side bearer token.

## Cloudflare Worker deployment

The Worker source is `cloudflare/test-logs-worker.mjs`; its Wrangler configuration is `cloudflare/wrangler.toml`. The configuration binds `TEST_LOGS` to the existing namespace ID supplied for `map-profile-test-logs`.

The manual GitHub Actions workflow `deploy-test-logs-worker` deploys only this Worker. It does not publish Pages or touch the main application repository.

Required GitHub Actions repository secret in `alex57111/map-profile-app-lab`:

- `CLOUDFLARE_API_TOKEN`: Cloudflare API token with Account permissions **Workers Scripts: Edit**, **Workers KV Storage: Edit**, and **Account Settings: Read** for the relevant account.

The Worker must also retain these Cloudflare Worker secrets under Settings → Variables and Secrets:

- `REPORT_TOKEN`: bearer token used by the report endpoint.
- `GITHUB_DISPATCH_TOKEN`: fine-grained GitHub token restricted to `alex57111/map-profile-app-lab`, with **Actions: Read and write** permission, if GitHub artifact dispatch is enabled.

Do not paste any token into chat. Do not commit Worker secrets.

## Browser / report configuration

The `pages-staging` workflow embeds the public Worker URL directly during the static build. No GitHub Actions variable is required for `VITE_TEST_LOG_ENDPOINT`.

The report workflow may still be dispatched by the Worker after successful ingestion. It is not required for ChatGPT to read logs directly from the protected Cloudflare KV namespace.

## Endpoints

- `GET /health` — public health check.
- `POST /ingest` — browser log ingestion, restricted to the staging GitHub Pages origin.
- `GET /report` — latest 100 records; requires `Authorization: Bearer <REPORT_TOKEN>`.

Do not put personal data, form contents, precise coordinates, or secrets in test-log details.
