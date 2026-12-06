BEGIN;

CREATE TABLE IF NOT EXISTS public.chanpro_post_cooldowns (
  user_id text PRIMARY KEY,
  last_post_at timestamptz,
  blocked_until timestamptz
);

ALTER TABLE public.chanpro_post_cooldowns ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.chanpro_post_cooldowns FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.chanpro_enforce_post_cooldown()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  actor_id text := NEW.user_id::text;
  state public.chanpro_post_cooldowns%ROWTYPE;
  current_time_utc timestamptz;
BEGIN
  IF actor_id IS NULL THEN
    RETURN NEW;
  END IF;

  INSERT INTO public.chanpro_post_cooldowns (user_id)
    VALUES (actor_id) ON CONFLICT (user_id) DO NOTHING;

  SELECT * INTO state FROM public.chanpro_post_cooldowns
    WHERE user_id = actor_id FOR UPDATE;
  current_time_utc := pg_catalog.clock_timestamp();

  IF state.blocked_until > current_time_utc THEN
    RAISE SQLSTATE 'PT429' USING MESSAGE = 'CHANPRO_POST_COOLDOWN',
      DETAIL = ceil(extract(epoch FROM state.blocked_until - current_time_utc))::text;
  END IF;

  IF state.last_post_at > current_time_utc - interval '10 seconds' THEN
    RAISE SQLSTATE 'PT429' USING MESSAGE = 'CHANPRO_POST_COOLDOWN',
      DETAIL = ceil(extract(epoch FROM state.last_post_at + interval '10 seconds' - current_time_utc))::text;
  END IF;

  UPDATE public.chanpro_post_cooldowns
    SET last_post_at = current_time_utc, blocked_until = NULL
    WHERE user_id = actor_id;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.chanpro_enforce_post_cooldown() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS chanpro_post_cooldown ON public.posts;
CREATE TRIGGER chanpro_post_cooldown
  BEFORE INSERT ON public.posts FOR EACH ROW
  EXECUTE FUNCTION public.chanpro_enforce_post_cooldown();

-- These writes use the authenticated application API and its service-role client.
REVOKE INSERT, UPDATE ON public.posts, public.replies, public.room_chat_history
  FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
  target regprocedure;
BEGIN
  FOR target IN
    SELECT p.oid::regprocedure
    FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN ('chanpro_create_post_atomic', 'chanpro_dm_send_atomic')
  LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', target);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', target);
  END LOOP;
END;
$$;

COMMIT;
