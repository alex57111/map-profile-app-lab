#!/usr/bin/env bash
set -euo pipefail

database="full_history_test"
tmp_dir="$(mktemp -d)"
cleanup() {
  dropdb --if-exists --maintenance-db=postgres "$database" >/dev/null 2>&1 || true
  rm -rf "$tmp_dir"
}
trap cleanup EXIT

dropdb --if-exists --maintenance-db=postgres "$database"
createdb --maintenance-db=postgres "$database"
export PGDATABASE="$database"

echo "Preparing isolated PostgreSQL compatibility environment"
psql -X -v ON_ERROR_STOP=1 -f tests/postgres/full-history-bootstrap.sql

echo "Applying canonical historical baseline"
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
    # pg_net/pg_cron are Supabase-managed extensions. The isolated test uses
    # non-executing cron/vault/net shims and omits only CREATE EXTENSION lines.
    sed -E '/^[[:space:]]*create extension if not exists pg_(net|cron);[[:space:]]*$/Id' \
      "$migration" > "$tmp_dir/0010_tg_sync_cron.sql"
    psql -X -v ON_ERROR_STOP=1 -f "$tmp_dir/0010_tg_sync_cron.sql"
  else
    psql -X -v ON_ERROR_STOP=1 -f "$migration"
  fi

  if [[ "$migration" == "supabase/migrations/0017_event_evidence_provenance.sql" ]]; then
    echo "Seeding orphan actor evidence before privacy migration"
    psql -X -v ON_ERROR_STOP=1 -f tests/postgres/seed-evidence-privacy.sql
  fi

  if [[ "$migration" == "supabase/migrations/0013_telegram_only_limits.sql" ]]; then
    echo "Seeding pre-existing driver/admin confirmations before 0016 backfill"
    psql -X -v ON_ERROR_STOP=1 -f tests/postgres/full-history-seed-confirmations.sql
  fi
done

psql -X -v ON_ERROR_STOP=1 -f tests/postgres/full-history-acceptance.sql
echo "Full schema and migration history test passed."
