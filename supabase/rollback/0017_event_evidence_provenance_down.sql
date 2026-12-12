-- Manual rollback for migration 0017.
-- WARNING: dropping event_evidence permanently deletes captured provenance.
-- Export/backup event_evidence before running this file if the records must be retained.

drop trigger if exists road_events_capture_evidence on public.road_events;
drop function if exists public.capture_driver_event_evidence();

drop trigger if exists event_evidence_append_only on public.event_evidence;
drop function if exists public.prevent_event_evidence_mutation();

drop function if exists public.ingest_external_event_evidence(text, text, text, double precision, double precision, text, timestamptz, jsonb, text, uuid);
drop table if exists public.event_evidence;
