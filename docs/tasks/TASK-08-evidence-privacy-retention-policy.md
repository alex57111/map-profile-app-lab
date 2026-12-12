# TASK-08 — Evidence privacy, pseudonymous actors, and payload retention

**Status:** B+C architecture approved; implementation in a separate migration/PR.  
**Parent:** TASK-06 / Lab PR #4.  
**Scope:** Lab only. No hosted Supabase, production, merge, or deploy.

## Verified current behavior

1. `profiles.id` and `road_events.author_id` reference `auth.users(id) ON DELETE CASCADE`.
2. `event_confirmation_history` is cascaded by account/event deletion; migration 0016 recalculates the surviving independent-confirmation count and latest timestamp.
3. `event_evidence.actor_id` and `road_event_id` have no foreign keys; evidence survives account and canonical-event deletion.
4. `event_evidence` rejects UPDATE/DELETE through a database trigger.
5. Existing `data_retention()` removes expired `road_events` after the 3-day grace period, plus old vote-rate and Telegram-post rows. It does not purge evidence.
6. External ingestion RPC rejects `raw_payload` larger than 32 KiB, but the table has no matching CHECK constraint. Evidence and payload have no retention deadline.

## Approved decision: B+C

- Keep the evidence ledger and source identity keys so duplicate ingestion remains idempotent.
- Replace long-lived auth UUIDs in evidence with random opaque actor keys.
- Keep the auth-user-to-actor-key mapping in a private table with `ON DELETE CASCADE`.
- Move raw source payloads out of the immutable evidence identity ledger and apply a separate retention period.
- Do not delete the evidence identity row when its payload expires.

## Data model

### 1. Opaque actor identity

Add a private mapping table:

- `auth_user_id uuid primary key references auth.users(id) on delete cascade`
- `actor_key uuid not null unique default gen_random_uuid()`

Replace `event_evidence.actor_id` with nullable `actor_key uuid` **without a foreign key**.

Driver evidence creation resolves the actor key from the mapping table inside the existing SECURITY DEFINER trigger function. Mapping creation must be concurrency-safe (`INSERT ... ON CONFLICT ... RETURNING` or equivalent). The auth UUID must never be copied into the evidence row or raw payload.

Account deletion removes the mapping row through FK cascade. Existing evidence keeps only the opaque actor key, which can no longer be resolved to the deleted account. Do not cascade-delete evidence.

#### Existing evidence migration

- Create mappings only for actor UUIDs that still exist in `auth.users`.
- Backfill their evidence rows with the corresponding opaque actor key.
- For orphaned historical UUIDs (account already deleted), set `actor_key = NULL`; do not recreate or retain the orphan UUID in another table.
- Drop `actor_id` after backfill.
- New external/legacy evidence may have a NULL actor key unless a trusted authenticated actor is explicitly known.

### 2. Separate raw payload storage

Move `event_evidence.raw_payload` into a separate private table keyed by `evidence_id`:

- `evidence_id uuid primary key references event_evidence(id) on delete cascade`
- `raw_payload jsonb not null`
- `expires_at timestamptz not null`

Add a table-level payload-size constraint (32 KiB serialized JSON) so privileged direct inserts cannot bypass the ingestion RPC limit. Revoke all client-role access. The evidence identity row must not contain raw payload after migration.

The retention worker deletes expired rows from the payload table only. It must not delete or update the evidence ledger. This keeps immutable source identity and deduplication guarantees after payload expiry.

### 3. Retention period

Initial engineering default: **90 days from `received_at`** for raw payloads.

This is a configurable policy constant in the migration/function and documentation, not a claim that 90 days is legally required or universally sufficient. It must be reviewed before production rollout. Do not shorten or extend the period implicitly in later code changes.

The following minimal metadata remains indefinitely in this phase:

- evidence UUID;
- source kind/name/event ID/revision and unique deduplication identity;
- canonical event reference (which may outlive the canonical row);
- event type, coordinates, bounded description, observed/received timestamps;
- opaque actor key where available.

No raw auth UUID, raw payload, or payload-derived secret/token should be copied into the retained identity ledger. The existing external RPC must continue to reject payloads over 32 KiB.

## Retention execution and security

- Add a narrowly scoped SECURITY DEFINER retention function that deletes only payload rows whose `expires_at <= now()`.
- Revoke execute from `public`, `anon`, and `authenticated`; grant only to the intended scheduled database role/owner path.
- Integrate with the existing retention schedule without changing event TTL, vote-rate cleanup, Telegram cleanup, or job cadence.
- Never grant clients direct SELECT/INSERT/UPDATE/DELETE on either private table.
- Keep the evidence ledger append-only. Payload expiry is a separate child-table lifecycle, not an UPDATE/DELETE exception on `event_evidence`.

## Idempotency and ingestion behavior

- Keep the unique key `(source_name, source_event_id, source_revision)` unchanged and indefinitely.
- Re-delivery of an expired payload's source identity returns the original evidence ID and `inserted=false`; it must not recreate or overwrite the expired payload.
- A genuinely new source revision remains a new evidence row and gets its own payload-retention deadline.
- Existing RPC signature and caller contract should remain unchanged unless tests prove a narrow compatibility adjustment is required.

## Migration and rollback

Use a new migration after 0017; do not rewrite 0017.

Forward migration order:
1. Create actor mapping and payload tables.
2. Backfill active actor mappings and opaque keys.
3. Move existing raw payloads into the payload table with a 90-day deadline based on original `received_at`.
4. Replace the driver evidence trigger function to write actor keys and payload child rows.
5. Update the retention function/schedule integration.
6. Remove `event_evidence.actor_id` and `event_evidence.raw_payload`.
7. Add constraints, grants, revokes, and indexes.

Rollback is necessarily **lossy** after privacy erasure or payload expiry:
- restore the old columns as nullable;
- restore `actor_id` only where an active mapping still exists; otherwise NULL;
- restore raw payload only for payload rows that still exist; expired payloads cannot be reconstructed;
- remove new functions/tables only after a pre-rollback export is taken.

Do not claim rollback restores erased identifiers or expired payload bytes. The rollback script must state this limitation prominently and fail safely if the operator has not explicitly acknowledged the export requirement (where the migration framework permits such a guard).

## Required acceptance tests

1. Migration applies after 0017 on both PostgreSQL full-history and disposable Supabase local-stack jobs.
2. Existing evidence from an active account receives an opaque key; the raw auth UUID is absent from evidence and mapping is the only resolver.
3. Existing evidence for an already-deleted/orphan account receives NULL actor key; the orphan UUID is not copied.
4. New driver event creates exactly one evidence row and one payload row with an opaque actor key.
5. Deleting an auth user deletes only the mapping; evidence survives and retains an unresolvable opaque key.
6. External evidence has no actor key unless explicitly supplied by a trusted path.
7. Payloads larger than 32 KiB are rejected by both RPC and table constraint.
8. Expiry deletes payload only; evidence identity and unique dedup key remain.
9. Re-delivery after payload expiry returns the original evidence ID with `inserted=false` and does not recreate payload.
10. A new source revision creates a new evidence row and payload.
11. Client roles cannot access either private table or invoke the retention function.
12. Existing event TTL, vote-rate cleanup, Telegram cleanup, cron cadence, and event confirmation behavior remain unchanged.
13. Rollback is exercised on disposable databases and explicitly demonstrates its lossy behavior.

## Boundaries

- Do not change canonical event TTL or event-confirmation logic.
- Do not add external providers or automatic event matching.
- Do not change OSM ingestion or map/UI behavior.
- Do not apply SQL to hosted Supabase.
- No merge or deploy.
- The 90-day raw-payload period is an initial engineering default pending product/privacy review; production rollout remains blocked until that review is completed.


## Implementation notes and residual privacy review

- Existing privileged legacy payloads whose serialized JSON exceeds 32 KiB are replaced during backfill with a small explicit redaction marker; the migration does not copy an oversized value into the new payload table.
- Payload cleanup is a separate pg_cron job at the existing daily 03:27 UTC cadence. The existing `data_retention()` body and its event/vote-rate/Telegram cleanup semantics are not changed.
- The bounded `description` field remains in the evidence identity ledger in this phase. It is not raw JSON payload, but it is free text and could contain personal information; privacy review should decide whether it needs its own redaction/retention rule before production rollout.
- The opaque actor key remains linkable across evidence rows for the same account while the account exists; after account deletion the mapping is removed, but the opaque key remains as historical pseudonymous metadata.
