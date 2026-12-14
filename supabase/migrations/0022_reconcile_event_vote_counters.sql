-- Reconcile denormalized vote counters with the authoritative per-user vote rows.
-- Safe for the isolated Lab database: one row per (event_id, user_id).

update public.road_events as e
set positive_votes = coalesce(v.positive_votes, 0),
    negative_votes = coalesce(v.negative_votes, 0)
from (
  select
    e2.id as event_id,
    count(ev.event_id) filter (where ev.vote is true)::integer as positive_votes,
    count(ev.event_id) filter (where ev.vote is false)::integer as negative_votes
  from public.road_events as e2
  left join public.event_votes as ev on ev.event_id = e2.id
  group by e2.id
) as v
where e.id = v.event_id
  and (
    e.positive_votes is distinct from coalesce(v.positive_votes, 0)
    or e.negative_votes is distinct from coalesce(v.negative_votes, 0)
  );
