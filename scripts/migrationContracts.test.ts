import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const read = (path: string) => readFileSync(join(root, path), "utf8")
const migration = read("supabase/migrations/0016_independent_event_confirmations.sql")
const rollback = read("supabase/rollback/0016_independent_event_confirmations_down.sql")

// This is a lightweight guard, not a PostgreSQL parser or database integration test.
const dollarQuoteTokens = (sql: string) => (sql.match(/\$\$/g) ?? []).length
assert.equal(dollarQuoteTokens(migration) % 2, 0, "0016 migration must have balanced $$ function delimiters")
assert.ok(dollarQuoteTokens(migration) >= 6, "0016 must contain the trigger and both RPC function bodies")
assert.equal(dollarQuoteTokens(rollback) % 2, 0, "0016 rollback must have balanced $$ function delimiters")

assert.match(migration, /create trigger event_confirmation_history_refresh_count\s+after delete on public\.event_confirmation_history/i)
assert.match(migration, /create or replace function public\.refresh_independent_confirmations_after_delete\(\)/i)
assert.match(migration, /count\(distinct h\.user_id\)::integer/i)
assert.match(migration, /and not h\.is_admin/i)
assert.match(migration, /insert into public\.event_confirmation_history[\s\S]*?coalesce\(v_is_admin, false\)/i)

assert.match(rollback, /drop trigger if exists event_confirmation_history_refresh_count/i)
assert.match(rollback, /drop function if exists public\.refresh_independent_confirmations_after_delete\(\)/i)
assert.ok(
  rollback.indexOf("drop trigger if exists event_confirmation_history_refresh_count") <
  rollback.indexOf("drop table if exists public.event_confirmation_history"),
  "rollback must remove the dependent trigger before dropping its table",
)

console.log("0016 migration contract checks passed (static only; no PostgreSQL execution)")
