# Staging test logs

The latest bounded report is written to `latest.json` by the scheduled GitHub Action.

- Source: Sentry staging environment only.
- Retention: at most 100 unique log entries in the latest report.
- Synchronization: every 5 minutes; also supports manual workflow dispatch.
- The browser stores a rolling 100-entry buffer and retries pending batches.
- No form values, button text, precise GPS coordinates, passwords, or tokens are intentionally collected.

Required GitHub Actions secrets:

- `VITE_SENTRY_DSN`: the Sentry project DSN used by the Lab Pages build.
- `SENTRY_API_TOKEN`: Sentry token with `event:read` scope.
- `SENTRY_ORG`: Sentry organization slug.
- `SENTRY_PROJECT`: Sentry project slug.

The API token is server-side only and is never embedded in the web application.
