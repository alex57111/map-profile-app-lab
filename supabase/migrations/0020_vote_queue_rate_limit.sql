-- Allow a user to vote on multiple queued alerts without a global 30-second
-- cooldown. Duplicate votes remain idempotent and the 20-per-10-minute cap stays.
-- Apply only to the isolated map-profile-app-copychatGPT test project.

-- Event retention policy: two distinct negative votes remove an event;
-- one admin negative vote removes it immediately. Positive votes do not erase
-- another user's negative vote. Apply only to the isolated test project.

create or replace function public.vote_on_event_result(p_event_id uuid, p_vote boolean)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_is_admin boolean;
  v_recent_votes integer;
  v_prev boolean;
  v_event_id uuid;
begin
  perform public.assert_real_user();

  select id into v_event_id
  from public.road_events
  where id = p_event_id
  for update;

  if v_event_id is null then
    return 'not_found';
  end if;

  select coalesce(is_admin, false) into v_is_admin
  from public.profiles where id = auth.uid();

  if v_is_admin then
    select vote into v_prev
    from public.event_votes
    where event_id = p_event_id and user_id = auth.uid();

    if found and v_prev = p_vote then
      return 'duplicate';
    end if;

    if found then
      if v_prev then
        update public.road_events
        set positive_votes = greatest(0, positive_votes - 1)
        where id = p_event_id;
      else
        update public.road_events
        set negative_votes = greatest(0, negative_votes - 1)
        where id = p_event_id;
      end if;
    end if;

    insert into public.event_votes (event_id, user_id, vote, created_at)
    values (p_event_id, auth.uid(), p_vote, now())
    on conflict (event_id, user_id) do update
      set vote = excluded.vote, created_at = now();

    if p_vote then
      update public.road_events
      set positive_votes = positive_votes + 1, negative_streak = 0
      where id = p_event_id;
    else
      update public.road_events
      set negative_votes = negative_votes + 1,
          negative_streak = negative_streak + 1,
          expires_at = now() - interval '1 minute'
      where id = p_event_id;
    end if;

    return 'accepted';
  end if;

  select count(*) into v_recent_votes
  from public.vote_rate_log
  where user_id = auth.uid() and created_at > now() - interval '10 minutes';

  if v_recent_votes >= 20 then
    return 'too_many';
  end if;

  insert into public.vote_rate_log (user_id) values (auth.uid());

  select vote into v_prev
  from public.event_votes
  where event_id = p_event_id and user_id = auth.uid();

  if found and v_prev = p_vote then
    return 'duplicate';
  end if;

  if found then
    if v_prev then
      update public.road_events
      set positive_votes = greatest(0, positive_votes - 1)
      where id = p_event_id;
    else
      update public.road_events
      set negative_votes = greatest(0, negative_votes - 1)
      where id = p_event_id;
    end if;
  end if;

  insert into public.event_votes (event_id, user_id, vote)
  values (p_event_id, auth.uid(), p_vote)
  on conflict (event_id, user_id) do update
    set vote = excluded.vote, created_at = now();

  if p_vote then
    update public.road_events
    set positive_votes = positive_votes + 1, negative_streak = 0
    where id = p_event_id;
  else
    update public.road_events
    set negative_votes = negative_votes + 1,
        negative_streak = negative_streak + 1
    where id = p_event_id;

    update public.road_events
    set expires_at = now() - interval '1 minute'
    where id = p_event_id and negative_votes >= 2;
  end if;

  return 'accepted';
end;
$$;

revoke execute on function public.vote_on_event_result(uuid, boolean) from public, anon;
grant execute on function public.vote_on_event_result(uuid, boolean) to authenticated;
