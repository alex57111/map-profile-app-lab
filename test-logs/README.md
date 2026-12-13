# Staging test logs

The scheduled GitHub Actions workflow reads staging batches from Sentry every 5 minutes and publishes the latest bounded report as an Actions artifact named `staging-test-logs`. The JSON report is also printed in the workflow job log so it can be inspected through the GitHub connection without downloading anything.

- Source: Sentry staging environment only.
- Retention: at most 100 unique log entries in each latest report.
- Artifact retention: 7 days.
- Browser queue: rolling 100-entry buffer; failed batches remain queued and retry.
- Collection avoids form values, button text, precise GPS coordinates, passwords, and tokens.

Required GitHub Actions secrets:

- `VITE_SENTRY_DSN`: the Sentry project DSN used by the Lab Pages build.
- `SENTRY_API_TOKEN`: Sentry token with `event:read` scope.
- `SENTRY_ORG`: Sentry organization slug.
- `SENTRY_PROJECT`: Sentry project slug.

The API token is server-side only and is never embedded in the web application. Workflow logs and artifacts are visible according to the GitHub repository's access settings.
