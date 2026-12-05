CREATE INDEX IF NOT EXISTS users_ip_list_match_idx
  ON public.users USING gin ((ip_list::jsonb) jsonb_path_ops);

CREATE OR REPLACE FUNCTION public.gather_profile_ip_list_accounts(p_target_id text)
RETURNS TABLE (id text, username text, icon_url text)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  WITH target AS (
    SELECT u.id, u.ip_list::jsonb AS ips
    FROM public.users AS u
    WHERE u.id::text = p_target_id
  ),
  target_ips AS (
    SELECT DISTINCT target.id, entry.value->>'ip' AS ip
    FROM target
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(target.ips) = 'array' THEN target.ips ELSE '[]'::jsonb END
    ) AS entry(value)
    WHERE jsonb_typeof(entry.value->'ip') = 'string' AND entry.value->>'ip' <> ''
  ),
  matched AS (
    SELECT DISTINCT account.id
    FROM target_ips
    JOIN public.users AS account
      ON account.id <> target_ips.id
     AND account.ip_list::jsonb @> jsonb_build_array(jsonb_build_object('ip', target_ips.ip))
  )
  SELECT u.id::text, u.username::text, u.icon_url::text
  FROM matched
  JOIN public.users AS u ON u.id = matched.id
  ORDER BY u.username, u.id
  LIMIT 51;
$$;

REVOKE ALL ON FUNCTION public.gather_profile_ip_list_accounts(text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.gather_profile_ip_list_accounts(text)
  TO service_role;
