BEGIN;

CREATE TABLE IF NOT EXISTS public.chanpro_post_cooldowns (
  user_id text PRIMARY KEY,
  last_post_at timestamptz,
  blocked_until timestamptz
);
ALTER TABLE public.chanpro_post_cooldowns ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.chanpro_post_cooldowns FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS chanpro_post_cooldown ON public.posts;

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
  IF state.last_post_at >= checked_at - interval '5 seconds' THEN
    UPDATE public.chanpro_post_cooldowns SET blocked_until = checked_at + interval '10 minutes'
      WHERE user_id = p_user_id;
    RETURN 600;
  END IF;
  UPDATE public.chanpro_post_cooldowns SET last_post_at = checked_at, blocked_until = NULL
    WHERE user_id = p_user_id;
  RETURN 0;
END;
$$;
REVOKE ALL ON FUNCTION public.chanpro_reserve_post(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.chanpro_reserve_post(text) TO service_role;

CREATE TABLE IF NOT EXISTS public.chanpro_moderation_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('post','reply','chat','dm')),
  target_id text NOT NULL,
  context_id text,
  texts jsonb NOT NULL,
  attachment text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','removed')),
  next_attempt timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
ALTER TABLE public.chanpro_moderation_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.chanpro_moderation_jobs FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.chanpro_moderation_jobs TO service_role;
CREATE INDEX IF NOT EXISTS chanpro_moderation_pending ON public.chanpro_moderation_jobs(next_attempt)
  WHERE status = 'pending';
REVOKE INSERT, UPDATE ON public.messages FROM PUBLIC, anon, authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
