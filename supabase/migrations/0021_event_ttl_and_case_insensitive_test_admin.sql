-- Test-only event lifecycle and admin bootstrap.
-- Applies only to map-profile-app-copychatGPT (isolated Lab backend).
-- Positive vote renews the event's full default TTL; two distinct negative
-- votes expire it, while one server-authorized admin negative vote expires it.

create or replace function public.vote_on_event_result(p_event_id uuid, p_vote boolean)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_is_admin boolean;
  v_recent_votes integer;
  v_prev boolean;
  v_has_prev boolean := false;
  v_event_type text;
  v_ttl_mins integer;
begin
  perform public.assert_real_user();

  select e.type into v_event_type
  from public.road_events as e
  where e.id = p_event_id
  for update;

  if v_event_type is null then
    return 'not_found';
  end if;

  select coalesce(p.is_admin, false) into v_is_admin
  from public.profiles as p
  where p.id = auth.uid();

  if not coalesce(v_is_admin, false) then
    select count(*) into v_recent_votes
    from public.vote_rate_log as v
    where v.user_id = auth.uid()
      and v.created_at > now() - interval '10 minutes';

    if v_recent_votes >= 20 then
      return 'too_many';
    end if;
  end if;

  select ev.vote into v_prev
  from public.event_votes as ev
  where ev.event_id = p_event_id
    and ev.user_id = auth.uid();

  v_has_prev := found;
  if v_has_prev and v_prev = p_vote then
    return 'duplicate';
  end if;

  if not coalesce(v_is_admin, false) then
    insert into public.vote_rate_log (user_id) values (auth.uid());
  end if;

  if v_has_prev then
    if v_prev then
      update public.road_events as e
      set positive_votes = greatest(0, e.positive_votes - 1)
      where e.id = p_event_id;
    else
      update public.road_events as e
      set negative_votes = greatest(0, e.negative_votes - 1)
      where e.id = p_event_id;
    end if;
  end if;

  insert into public.event_votes (event_id, user_id, vote, created_at)
  values (p_event_id, auth.uid(), p_vote, now())
  on conflict (event_id, user_id) do update
    set vote = excluded.vote, created_at = excluded.created_at;

  v_ttl_mins := case v_event_type
    when 'camera' then null
    when 'police' then 120
    when 'accident' then 180
    when 'repair' then 1440
    when 'danger' then 360
    when 'speed_zone' then 360
    else null
  end;

  if p_vote then
    update public.road_events as e
    set positive_votes = e.positive_votes + 1,
        expires_at = case
          when v_ttl_mins is null then null
          else now() + make_interval(mins => v_ttl_mins)
        end,
        updated_at = now(),
        negative_streak = 0
    where e.id = p_event_id;
  else
    update public.road_events as e
    set negative_votes = e.negative_votes + 1,
        negative_streak = e.negative_streak + 1,
        expires_at = case
          when coalesce(v_is_admin, false) or e.negative_votes + 1 >= 2
            then now() - interval '1 minute'
          else e.expires_at
        end,
        updated_at = now()
    where e.id = p_event_id;
  end if;

  return 'accepted';
end;
$$;

revoke all on function public.vote_on_event_result(uuid, boolean) from public, anon;
grant execute on function public.vote_on_event_result(uuid, boolean) to authenticated;

-- Case-insensitive ADMIN/Admin/admin entry for this isolated test project only.
-- Store only a bcrypt hash; never expose a service-role key to the browser.
insert into public.admin_config (id, password_hash, updated_at)
values (1, extensions.crypt('admin', extensions.gen_salt('bf')), now())
on conflict (id) do update
set password_hash = excluded.password_hash,
    updated_at = excluded.updated_at;

create or replace function public.become_admin(p_password text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_hash text;
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;

  if coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then
    raise exception 'Telegram login required';
  end if;

  select c.password_hash into v_hash
  from public.admin_config as c
  where c.id = 1;

  if v_hash is null
     or p_password is null
     or extensions.crypt(lower(btrim(p_password)), v_hash) is distinct from v_hash then
    raise exception 'Invalid request';
  end if;

  update public.profiles as p
  set is_admin = true
  where p.id = auth.uid();
end;
$$;

revoke all on function public.become_admin(text) from public, anon;
grant execute on function public.become_admin(text) to authenticated;
