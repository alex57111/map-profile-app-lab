-- Add explicit result RPCs while preserving the original RPC contracts for old clients.
-- Apply only to the isolated map-profile-app-copychatGPT test project.

-- Keep legacy vote_on_event(uuid, boolean) behavior unchanged.
create or replace function public.vote_on_event(p_event_id uuid, p_vote boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_is_admin boolean;
  v_recent_votes integer;
  v_prev boolean;
begin
  perform public.assert_real_user();

  select coalesce(is_admin, false) into v_is_admin
  from public.profiles where id = auth.uid();

  if v_is_admin then
    insert into public.event_votes (event_id, user_id, vote, created_at)
    values (p_event_id, auth.uid(), p_vote, now())
    on conflict (event_id, user_id) do update set vote = excluded.vote, created_at = now();

    if p_vote then
      update public.road_events set positive_votes = positive_votes + 1, negative_streak = 0
      where id = p_event_id;
    else
      update public.road_events
      set negative_votes = negative_votes + 1, negative_streak = negative_streak + 1,
          expires_at = now() - interval '1 minute'
      where id = p_event_id;
    end if;
    return;
  end if;

  if exists (
    select 1 from public.vote_rate_log
    where user_id = auth.uid() and created_at > now() - interval '30 seconds'
  ) then
    return;
  end if;

  select count(*) into v_recent_votes
  from public.vote_rate_log
  where user_id = auth.uid() and created_at > now() - interval '10 minutes';

  if v_recent_votes >= 20 then
    raise exception 'Too many votes, try again later';
  end if;

  insert into public.vote_rate_log (user_id) values (auth.uid());

  select vote into v_prev from public.event_votes
  where event_id = p_event_id and user_id = auth.uid();

  if found and v_prev = p_vote then
    return;
  end if;

  insert into public.event_votes (event_id, user_id, vote)
  values (p_event_id, auth.uid(), p_vote)
  on conflict (event_id, user_id) do update set vote = excluded.vote, created_at = now();

  if p_vote then
    update public.road_events set positive_votes = positive_votes + 1, negative_streak = 0
    where id = p_event_id;
  else
    update public.road_events
    set negative_votes = negative_votes + 1, negative_streak = negative_streak + 1
    where id = p_event_id;
    update public.road_events set expires_at = now() - interval '1 minute'
    where id = p_event_id and negative_streak >= 2;
  end if;
end;
$$;

revoke execute on function public.vote_on_event(uuid, boolean) from public, anon;
grant execute on function public.vote_on_event(uuid, boolean) to authenticated;

-- New result API: status is committed atomically with the action/rate-log update.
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

  if exists (
    select 1 from public.vote_rate_log
    where user_id = auth.uid() and created_at > now() - interval '30 seconds'
  ) then
    return 'rate_limited';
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
    where id = p_event_id and negative_streak >= 2;
  end if;

  return 'accepted';
end;
$$;

revoke execute on function public.vote_on_event_result(uuid, boolean) from public, anon;
grant execute on function public.vote_on_event_result(uuid, boolean) to authenticated;

-- Keep legacy confirm_event_relevant(uuid) behavior unchanged.
create or replace function public.confirm_event_relevant(p_event_id uuid)
returns public.road_events
language plpgsql
security definer
set search_path = public
as $$
declare
  v_type text;
  v_ttl_mins integer;
  v_row public.road_events;
  v_last timestamptz;
  v_is_admin boolean;
begin
  perform public.assert_real_user();

  select type into v_type from public.road_events where id = p_event_id;
  if v_type is null then raise exception 'Event not found'; end if;

  select coalesce(is_admin, false) into v_is_admin
  from public.profiles where id = auth.uid();

  if not coalesce(v_is_admin, false) then
    select confirmed_at into v_last from public.event_confirms
    where event_id = p_event_id and user_id = auth.uid();
    if v_last is not null and v_last > now() - interval '10 minutes' then
      select * into v_row from public.road_events where id = p_event_id;
      return v_row;
    end if;
  end if;

  insert into public.event_confirms (event_id, user_id, confirmed_at)
  values (p_event_id, auth.uid(), now())
  on conflict (event_id, user_id) do update set confirmed_at = now();

  v_ttl_mins := case v_type
    when 'camera' then null
    when 'police' then 120
    when 'accident' then 180
    when 'repair' then 1440
    when 'danger' then 360
    when 'speed_zone' then 360
  end;

  update public.road_events
  set expires_at = case when v_ttl_mins is null then null else now() + (v_ttl_mins || ' minutes')::interval end,
      updated_at = now(),
      negative_streak = 0
  where id = p_event_id
  returning * into v_row;

  return v_row;
end;
$$;

revoke execute on function public.confirm_event_relevant(uuid) from public, anon;
grant execute on function public.confirm_event_relevant(uuid) to authenticated;

-- New result API: cooldown is a normal result, not a false success or exception.
create or replace function public.confirm_event_relevant_result(p_event_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_type text;
  v_ttl_mins integer;
  v_last timestamptz;
  v_is_admin boolean;
begin
  perform public.assert_real_user();

  select type into v_type
  from public.road_events
  where id = p_event_id
  for update;

  if v_type is null then
    return 'not_found';
  end if;

  select coalesce(is_admin, false) into v_is_admin
  from public.profiles where id = auth.uid();

  if not coalesce(v_is_admin, false) then
    select confirmed_at into v_last
    from public.event_confirms
    where event_id = p_event_id and user_id = auth.uid();

    if v_last is not null and v_last > now() - interval '10 minutes' then
      return 'cooldown';
    end if;
  end if;

  insert into public.event_confirms (event_id, user_id, confirmed_at)
  values (p_event_id, auth.uid(), now())
  on conflict (event_id, user_id) do update
    set confirmed_at = excluded.confirmed_at;

  v_ttl_mins := case v_type
    when 'camera' then null
    when 'police' then 120
    when 'accident' then 180
    when 'repair' then 1440
    when 'danger' then 360
    when 'speed_zone' then 360
  end;

  update public.road_events
  set expires_at = case
        when v_ttl_mins is null then null
        else now() + (v_ttl_mins || ' minutes')::interval
      end,
      updated_at = now(),
      negative_streak = 0
  where id = p_event_id;

  return 'accepted';
end;
$$;

revoke execute on function public.confirm_event_relevant_result(uuid) from public, anon;
grant execute on function public.confirm_event_relevant_result(uuid) to authenticated;


-- The shared auth guard is used by these RPCs; pin its search_path to avoid
-- caller-controlled schema resolution.
alter function public.assert_real_user() set search_path = public;
