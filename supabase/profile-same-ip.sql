ALTER TABLE public.user_devices
  ADD COLUMN IF NOT EXISTS last_login_ip_hash text;

CREATE INDEX IF NOT EXISTS user_devices_login_ip_user_idx
  ON public.user_devices (last_login_ip_hash, user_id)
  WHERE last_login_ip_hash IS NOT NULL;

CREATE OR REPLACE FUNCTION public.gather_profile_same_ip_accounts(p_target_id text)
RETURNS TABLE (id text, username text)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT u.id::text, u.username::text
  FROM public.users AS u
  JOIN (
    SELECT DISTINCT matched.user_id
    FROM public.users AS target
    JOIN public.user_devices AS device ON device.user_id = target.id
    JOIN public.user_devices AS matched
      ON matched.last_login_ip_hash = device.last_login_ip_hash
     AND matched.user_id <> target.id
    WHERE target.id::text = p_target_id
      AND device.last_login_ip_hash IS NOT NULL
      AND device.last_login_ip_hash <> ''
  ) AS accounts ON accounts.user_id = u.id
  ORDER BY u.username, u.id
  LIMIT 51;
$$;

REVOKE ALL ON FUNCTION public.gather_profile_same_ip_accounts(text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.gather_profile_same_ip_accounts(text)
  TO service_role;
