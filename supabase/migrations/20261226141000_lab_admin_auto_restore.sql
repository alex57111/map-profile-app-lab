-- Lab-only automatic admin restoration for the single Telegram owner.
-- The caller cannot supply an identity: authorization is bound to auth.uid()
-- and the private allowlist row provisioned for Telegram ID 6860457401.
create or replace function public.restore_lab_super_admin()
returns void
language plpgsql
security definer
set search_path = ''
as $function$
begin
  perform public.assert_real_user();

  if not exists (
    select 1
    from private.telegram_access_allowlist as allowlist
    where allowlist.supabase_user_id = auth.uid()
      and allowlist.telegram_user_id = 6860457401
      and allowlist.role = 'super_admin'
      and allowlist.enabled = true
  ) then
    raise exception 'Not authorized for Lab admin restoration';
  end if;

  update public.profiles
  set is_admin = true
  where id = auth.uid();

  if not found then
    raise exception 'Profile not found';
  end if;
end;
$function$;

revoke all on function public.restore_lab_super_admin() from public, anon;
grant execute on function public.restore_lab_super_admin() to authenticated;
