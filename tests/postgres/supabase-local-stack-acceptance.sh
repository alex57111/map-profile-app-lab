#!/usr/bin/env bash
set -euo pipefail

workdir="$(mktemp -d)"
started=0
cleanup() {
  if [[ "$started" == "1" ]]; then
    supabase --workdir "$workdir" stop --no-backup >/dev/null 2>&1 || true
  fi
  rm -rf "$workdir"
}
trap cleanup EXIT

read -r api_port db_port < <(python3 - <<'PY'
import socket
sockets = []
for _ in range(2):
    sock = socket.socket()
    sock.bind(("0.0.0.0", 0))
    sockets.append(sock)
print(*(sock.getsockname()[1] for sock in sockets))
for sock in sockets:
    sock.close()
PY
)

# This project is temporary and deliberately unlinked. No hosted Supabase
# credentials, project refs, or access tokens are used.
supabase --workdir "$workdir" init --force

rm -f "$workdir/supabase/config.json" "$workdir/supabase/config.jsonc"
project_id="map-profile-app-lab-localtest-${GITHUB_RUN_ID:-local}-${GITHUB_RUN_ATTEMPT:-1}"
cat > "$workdir/supabase/config.toml" <<TOML
project_id = "${project_id}"

[api]
enabled = true
port = ${api_port}
schemas = ["public", "graphql_public"]
extra_search_path = ["public", "extensions"]
max_rows = 1000

[db]
port = ${db_port}
major_version = 15

[db.seed]
enabled = false

[auth]
enabled = true
site_url = "http://127.0.0.1:3000"

[auth.email]
enable_signup = false

[realtime]
enabled = true

[storage]
enabled = false

[analytics]
enabled = false

[edge_runtime]
enabled = false

[studio]
enabled = false
TOML

echo "Starting isolated Supabase local stack (no hosted project link)"
started=1
supabase --workdir "$workdir" start \
  -x studio,imgproxy,storage-api,mailpit,edge-runtime,logflare,vector,supavisor,postgres-meta

export PGHOST=127.0.0.1
export PGPORT="$db_port"
export PGUSER=postgres
export PGPASSWORD=postgres
export PGDATABASE=postgres

until pg_isready -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$PGDATABASE"; do
  sleep 2
done

echo "Checking real pg_cron extension; project cron command will be replaced with a local no-op"
psql -X -v ON_ERROR_STOP=1 -c "create extension if not exists pg_cron;"

echo "Applying canonical schema and historical migrations to real local Supabase"
psql -X -v ON_ERROR_STOP=1 -f supabase/schema.sql
psql -X -v ON_ERROR_STOP=1 -f tests/postgres/full-history-seed.sql

migrations=(
  supabase/migrations/0001_block6_ttl_antifraud.sql
  supabase/migrations/0002_block6_admin_password_hash.sql
  supabase/migrations/0003_vote_streak2_change_vote.sql
  supabase/migrations/0004_admin_vote_and_leave.sql
  supabase/migrations/0005_become_admin_hardcoded.sql
  supabase/migrations/0006_become_admin_bcrypt.sql
  supabase/migrations/0007_user_presence.sql
  supabase/migrations/0008_event_tg_posts.sql
  supabase/migrations/0009_event_tg_region.sql
  supabase/migrations/0010_tg_sync_cron.sql
  supabase/migrations/0011_cron_log_cleanup.sql
  supabase/migrations/0012_vote_silent_30s.sql
  supabase/migrations/0013_telegram_only_limits.sql
  supabase/migrations/0014_data_retention.sql
  supabase/migrations/0015_event_create_idempotency.sql
  supabase/migrations/0016_independent_event_confirmations.sql
  supabase/migrations/0017_event_evidence_provenance.sql
  supabase/migrations/0018_evidence_privacy_retention.sql
)

for migration in "${migrations[@]}"; do
  echo "Applying $migration"
  if [[ "$migration" == "supabase/migrations/0010_tg_sync_cron.sql" ]]; then
    # Keep real pg_net/pg_cron/Vault calls, but never schedule an HTTP request
    # to the production Supabase URL from a disposable local test.
    python3 - "$migration" "$workdir/0010_tg_sync_cron.sql" <<'PY'
import pathlib
import re
import sys

source = pathlib.Path(sys.argv[1]).read_text()
pattern = r"select cron\.schedule\('notify-event-sync', '30 seconds', \$job\$.*?\$job\$\);"
replacement = "select cron.schedule('notify-event-sync', '30 seconds', 'select 1;');"
updated, count = re.subn(pattern, replacement, source, count=1, flags=re.DOTALL)
if count != 1:
    raise SystemExit("Expected exactly one notify-event-sync schedule block")
if "rozkposfqotsgkoqqabm.supabase.co" in updated:
    raise SystemExit("Production Supabase URL remains in local migration input")
pathlib.Path(sys.argv[2]).write_text(updated)
PY
    psql -X -v ON_ERROR_STOP=1 -f "$workdir/0010_tg_sync_cron.sql"
  else
    psql -X -v ON_ERROR_STOP=1 -f "$migration"
  fi
  if [[ "$migration" == "supabase/migrations/0017_event_evidence_provenance.sql" ]]; then
    echo "Seeding orphan actor evidence before privacy migration"
    psql -X -v ON_ERROR_STOP=1 -f tests/postgres/seed-evidence-privacy.sql
  fi
  if [[ "$migration" == "supabase/migrations/0013_telegram_only_limits.sql" ]]; then
    psql -X -v ON_ERROR_STOP=1 -f tests/postgres/full-history-seed-confirmations.sql
  fi
done

psql -X -v ON_ERROR_STOP=1 -c "DO \$\$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net') THEN
    RAISE EXCEPTION 'pg_net extension was not installed';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE EXCEPTION 'pg_cron extension was not installed';
  END IF;
  IF to_regnamespace('vault') IS NULL THEN
    RAISE EXCEPTION 'Supabase Vault schema is missing';
  END IF;
END \$\$;"

psql -X -v ON_ERROR_STOP=1 -f tests/postgres/full-history-acceptance.sql
echo "Disposable Supabase local stack acceptance passed."
