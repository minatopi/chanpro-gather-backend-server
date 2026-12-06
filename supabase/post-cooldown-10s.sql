BEGIN;

CREATE OR REPLACE FUNCTION public.chanpro_reserve_post(p_user_id text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  state public.chanpro_post_cooldowns%ROWTYPE;
  checked_at timestamptz;
BEGIN
  INSERT INTO public.chanpro_post_cooldowns(user_id) VALUES (p_user_id) ON CONFLICT DO NOTHING;
  SELECT * INTO state FROM public.chanpro_post_cooldowns WHERE user_id = p_user_id FOR UPDATE;
  checked_at := pg_catalog.clock_timestamp();
  IF state.blocked_until > checked_at THEN
    RETURN ceil(extract(epoch FROM state.blocked_until - checked_at))::integer;
  END IF;
  IF state.last_post_at > checked_at - interval '10 seconds' THEN
    RETURN ceil(extract(epoch FROM state.last_post_at + interval '10 seconds' - checked_at))::integer;
  END IF;
  UPDATE public.chanpro_post_cooldowns SET last_post_at = checked_at, blocked_until = NULL
    WHERE user_id = p_user_id;
  RETURN 0;
END;
$$;
REVOKE ALL ON FUNCTION public.chanpro_reserve_post(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.chanpro_reserve_post(text) TO service_role;

COMMIT;
