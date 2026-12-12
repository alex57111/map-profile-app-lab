\set ON_ERROR_STOP on
-- Seed one legacy evidence row whose actor account has already disappeared.
-- Migration 0017 intentionally permits this historical reference (no FK).
insert into public.event_evidence (
  road_event_id, source_kind, source_name, source_event_id, source_revision,
  actor_id, action, event_type, lat, lng, description, observed_at, received_at, raw_payload
) values (
  null, 'legacy', 'legacy_orphan_test', 'orphan-actor', 'initial',
  'ffffffff-ffff-ffff-ffff-ffffffffffff', 'reported', 'camera',
  51.45, 0.11, 'orphan actor migration fixture', now(), now(),
  '{"fixture":"orphan-actor"}'::jsonb
)
on conflict (source_name, source_event_id, source_revision) do nothing;
