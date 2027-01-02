-- Route road_events Broadcast Changes only to fresh GPS sessions within 500 metres.
-- Real GPS has one presence row per user; GPS Test uses one row per user/page session.
-- Keep the existing Postgres Changes publication for rollback compatibility.

CREATE OR REPLACE FUNCTION public.broadcast_road_events_to_nearby_sessions()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_topic text;
BEGIN
  FOR v_topic IN
    WITH event_points AS (
      SELECT NEW.lat AS lat, NEW.lng AS lng
      WHERE TG_OP IN ('INSERT', 'UPDATE')
      UNION ALL
      SELECT OLD.lat AS lat, OLD.lng AS lng
      WHERE TG_OP IN ('UPDATE', 'DELETE')
    ),
    active_sessions AS (
      SELECT
        'road-events:user:' || p.user_id::text AS topic,
        p.lat,
        p.lng
      FROM public.user_presence AS p
      WHERE p.updated_at > now() - interval '30 seconds'
      UNION ALL
      SELECT
        'road-events:test:' || p.user_id::text || ':' || p.session_id::text AS topic,
        p.lat,
        p.lng
      FROM public.test_user_presence AS p
      WHERE p.updated_at > now() - interval '30 seconds'
    )
    SELECT DISTINCT s.topic
    FROM active_sessions AS s
    CROSS JOIN event_points AS e
    WHERE abs(s.lat - e.lat) <= 500.0 / 111320.0
      AND least(abs(s.lng - e.lng), 360.0 - abs(s.lng - e.lng))
        <= 500.0 / (111320.0 * greatest(abs(cos(radians(e.lat))), 0.01))
      AND 2.0 * 6371000.0 * asin(
        sqrt(least(1.0,
          power(sin(radians(s.lat - e.lat) / 2.0), 2.0)
          + cos(radians(e.lat)) * cos(radians(s.lat))
            * power(sin(radians(s.lng - e.lng) / 2.0), 2.0)
        ))
      ) <= 500.0
  LOOP
    PERFORM realtime.broadcast_changes(
      v_topic,
      TG_OP,
      TG_OP,
      TG_TABLE_NAME,
      TG_TABLE_SCHEMA,
      NEW,
      OLD
    );
  END LOOP;

  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.broadcast_road_events_to_nearby_sessions()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS road_events_broadcast_nearby ON public.road_events;
CREATE TRIGGER road_events_broadcast_nearby
AFTER INSERT OR UPDATE OR DELETE ON public.road_events
FOR EACH ROW
EXECUTE FUNCTION public.broadcast_road_events_to_nearby_sessions();

-- RLS is already enabled on realtime.messages; authorize only the owner namespace.
DROP POLICY IF EXISTS road_events_broadcast_topic_select ON realtime.messages;
CREATE POLICY road_events_broadcast_topic_select
ON realtime.messages
FOR SELECT
TO authenticated
USING (
  topic = 'road-events:user:' || (select auth.uid())::text
  OR topic LIKE 'road-events:test:' || (select auth.uid())::text || ':%'
);
