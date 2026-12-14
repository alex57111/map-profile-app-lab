-- Keep the legacy RPC compatible, but route it through the single authoritative
-- vote policy. This prevents old clients from bypassing TTL renewal, vote
-- counters, per-user idempotency, and the two-distinct-negative-vote rule.

create or replace function public.vote_on_event(p_event_id uuid, p_vote boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result text;
begin
  v_result := public.vote_on_event_result(p_event_id, p_vote);

  if v_result in ('accepted', 'duplicate') then
    return;
  elsif v_result = 'not_found' then
    raise exception 'Event not found';
  elsif v_result = 'too_many' then
    raise exception 'Too many votes, try again later';
  else
    raise exception 'Vote was not accepted';
  end if;
end;
$$;

revoke all on function public.vote_on_event(uuid, boolean) from public, anon;
grant execute on function public.vote_on_event(uuid, boolean) to authenticated;
