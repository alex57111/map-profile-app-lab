import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const read = (path: string) => readFileSync(join(root, path), "utf8")
const migration = read("supabase/migrations/0017_event_evidence_provenance.sql")
const rollback = read("supabase/rollback/0017_event_evidence_provenance_down.sql")

// Static contract checks only; PostgreSQL execution is still required on disposable staging.
const dollarQuoteTokens = (sql: string) => (sql.match(/\$\$/g) ?? []).length
assert.equal(dollarQuoteTokens(migration) % 2, 0, "0017 migration must have balanced $$ function delimiters")
assert.equal(dollarQuoteTokens(migration), 6, "0017 defines three PL/pgSQL functions")
assert.equal(migration.split("$backfill$").length - 1, 2, "0017 backfill block must have paired named delimiters")
assert.equal(dollarQuoteTokens(rollback), 0, "0017 rollback contains no function bodies")

assert.match(migration, /create unique index if not exists event_evidence_source_identity_uidx/i)
assert.match(migration, /on public\.event_evidence \(source_name, source_event_id, source_revision\)/i)
assert.match(migration, /alter table public\.event_evidence enable row level security/i)
assert.match(migration, /revoke all on public\.event_evidence from public, anon, authenticated/i)
assert.match(migration, /create trigger event_evidence_append_only\s+before update or delete on public\.event_evidence/i)
assert.match(migration, /create trigger road_events_capture_evidence\s+after insert on public\.road_events/i)
assert.ok(
  migration.indexOf("create trigger road_events_capture_evidence") < migration.indexOf("do $backfill$"),
  "driver capture trigger must be active before legacy backfill starts",
)
assert.match(migration, /grant execute on function public\.ingest_external_event_evidence[\s\S]*?to service_role/i)

assert.match(rollback, /drop trigger if exists road_events_capture_evidence/i)
assert.match(rollback, /drop trigger if exists event_evidence_append_only/i)
assert.match(rollback, /drop function if exists public\.ingest_external_event_evidence/i)
assert.match(rollback, /drop table if exists public\.event_evidence/i)

console.log("0017 migration contract checks passed (static only; no PostgreSQL execution)")
