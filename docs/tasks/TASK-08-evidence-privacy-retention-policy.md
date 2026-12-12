# TASK-08 — Privacy and retention policy for event evidence

**Status:** read-only audit complete; implementation is intentionally blocked pending a product/data-retention decision. No SQL or application code changed.

## Verified current behavior

1. `profiles.id` references `auth.users(id) ON DELETE CASCADE`.
2. `road_events.author_id` references `auth.users(id) ON DELETE CASCADE`.
3. `event_confirmation_history.event_id` references `road_events(id) ON DELETE CASCADE`; `user_id` references `auth.users(id) ON DELETE CASCADE`.
4. Migration 0016 has an AFTER DELETE trigger that recalculates the surviving event's independent-confirmation count and latest confirmation time. The history table is append-only during normal application use, but account/event deletion can remove rows through FK cascades.
5. `event_evidence.actor_id` and `road_event_id` have no foreign keys. This deliberately preserves evidence after an account or canonical event is deleted.
6. `event_evidence` rejects UPDATE/DELETE through a database trigger.
7. `data_retention()` removes expired `road_events` after the 3-day grace period, plus old vote-rate and Telegram-post rows. It does not purge `event_evidence`.
8. The external-ingestion RPC rejects `raw_payload` larger than 32 KiB, but the table has no matching CHECK constraint; privileged direct inserts could bypass the RPC limit. There is no redaction policy or retention deadline. The unique source identity index also retains deduplication keys indefinitely.

## Consequences

- Deleting an account cascades its profile, authored canonical events and confirmation-history rows.
- Evidence rows survive that deletion and may retain the deleted account's raw UUID in `actor_id`.
- Evidence may outlive its canonical event, leaving `road_event_id` as a historical reference with no matching `road_events` row.
- Evidence and raw payload can grow indefinitely. The 32 KiB limit applies to the external-ingestion RPC, not every possible privileged write, and does not limit total storage.
- The current design prioritizes provenance and deduplication over complete erasure. This is a product/privacy policy choice, not a migration defect by itself.

## Options requiring a product decision

### A — Preserve provenance indefinitely

Keep the current raw `actor_id`, evidence and payload indefinitely. Strongest traceability and simplest deduplication; greatest privacy and storage-retention burden.

### B — Preserve evidence, pseudonymize account identity on deletion

Replace the raw auth UUID in evidence with an opaque actor key. Keep the mapping from auth user to actor key in a separate table with an FK cascade to `auth.users`. Account deletion removes the mapping while immutable evidence retains an unresolvable key. Requires a carefully scoped migration and an explicit policy for existing evidence.

### C — Time-bound evidence retention

Keep a defined evidence period, then purge or archive old evidence and payload. To preserve duplicate-ingestion safety after payload deletion, retain a minimal source-identity tombstone or a separate deduplication ledger.

## Recommended direction

Use a B + C hybrid:
- do not persist raw auth UUIDs in long-lived evidence;
- keep immutable source/event metadata and an opaque actor key;
- remove the actor-key mapping on account deletion;
- define a retention period for raw payload separately from minimal deduplication metadata;
- preserve the existing event-evidence append-only guarantee except for a narrowly defined privacy-erasure mechanism, with its own audit trail.

No retention duration is assumed here. A legal/privacy review may be needed before adopting the policy; this audit is not legal advice.

## Implementation boundary

Do not change migration 0017, the append-only trigger, FK behavior, or `data_retention()` until the policy is approved. Any implementation should be a separate migration/PR with forward and rollback tests.
