-- Remove unnecessary unauthenticated access to SECURITY DEFINER RPCs.
-- Authenticated app flows remain available. Trigger execution is owned by Postgres.
-- Apply only to the isolated map-profile-app-copychatGPT test project.

revoke execute on function public.create_road_event(
  text, double precision, double precision, text, double precision,
  double precision, double precision, double precision
) from public, anon;
grant execute on function public.create_road_event(
  text, double precision, double precision, text, double precision,
  double precision, double precision, double precision
) to authenticated;

revoke execute on function public.become_admin(text) from public, anon;
grant execute on function public.become_admin(text) to authenticated;

revoke execute on function public.leave_admin() from public, anon;
grant execute on function public.leave_admin() to authenticated;

revoke execute on function public.handle_new_user() from public, anon, authenticated;
