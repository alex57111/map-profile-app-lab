-- Exit admin mode without revoking the allowlisted user's Lab application access.
-- private.has_app_access() remains based on the private super_admin allowlist.
create or replace function public.leave_admin()
returns void
language plpgsql
security definer
set search_path to ''
as $function$
begin
  perform public.assert_real_user();
  update public.profiles
  set is_admin = false
  where id = auth.uid();
end;
$function$;

revoke all on function public.leave_admin() from public, anon;
grant execute on function public.leave_admin() to authenticated;
