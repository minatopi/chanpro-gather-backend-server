BEGIN;

CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA extensions;
SET LOCAL search_path = public, extensions, pg_catalog;

CREATE INDEX IF NOT EXISTS gather_profile_posts_idx
  ON public.posts (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS gather_profile_reposts_idx
  ON public.reposts (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS gather_profile_followers_idx
  ON public.follows (following_id, follower_id);
CREATE INDEX IF NOT EXISTS gather_profile_following_idx
  ON public.follows (follower_id, following_id);
CREATE INDEX IF NOT EXISTS gather_profile_ip_target_idx
  ON public.users ((id::text));
CREATE INDEX IF NOT EXISTS gather_profile_likes_idx ON public.likes (post_id, user_id);
CREATE INDEX IF NOT EXISTS gather_profile_replies_idx ON public.replies (post_id, id);
CREATE INDEX IF NOT EXISTS gather_profile_repost_meta_idx ON public.reposts (post_id, user_id);
CREATE INDEX IF NOT EXISTS gather_profile_bookmarks_idx ON public.bookmarks (user_id, post_id);
CREATE INDEX IF NOT EXISTS gather_profile_poll_votes_idx ON public.poll_votes (post_id, user_id);

CREATE OR REPLACE FUNCTION public.gather_search_key(value text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = ''
AS $$
  SELECT regexp_replace(
    translate(lower(normalize(coalesce(value, ''), NFKC)),
      'ァアィイゥウェエォオカガキギクグケゲコゴサザシジスズセゼソゾタダチヂッツヅテデトドナニヌネノハバパヒビピフブプヘベペホボポマミムメモャヤュユョヨラリルレロヮワヰヱヲンヴヵヶヽヾ',
      'ぁあぃいぅうぇえぉおかがきぎくぐけげこごさざしじすずせぜそぞただちぢっつづてでとどなにぬねのはばぱひびぴふぶぷへべぺほぼぽまみむめもゃやゅゆょよらりるれろゎわゐゑをんゔゕゖゝゞ'),
    '[[:space:]・ー_‐‑‒–—―−-]+', '', 'g');
$$;

CREATE INDEX IF NOT EXISTS gather_search_users_idx
  ON public.users USING gin (public.gather_search_key(username) gin_trgm_ops);
CREATE INDEX IF NOT EXISTS gather_search_posts_idx
  ON public.posts USING gin (public.gather_search_key(content) gin_trgm_ops);

CREATE OR REPLACE FUNCTION public.gather_search(p_term text, p_hashtag boolean, p_limited boolean)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  WITH term AS (
    SELECT public.gather_search_key(left(p_term, 160)) AS key
  ), pattern AS (
    SELECT key, '%' || CASE WHEN p_hashtag THEN '#' ELSE '' END ||
      replace(replace(key, chr(92), chr(92) || chr(92)), '%', chr(92) || '%') || '%' AS value
    FROM term WHERE key <> ''
  )
  SELECT jsonb_build_object(
    'users', coalesce((SELECT jsonb_agg(to_jsonb(u)) FROM (
      SELECT id, username, icon_url, cover_url, profile, role, verified, ban_until,
             program_urls, program_views, program_likes
      FROM public.users CROSS JOIN pattern
      WHERE NOT p_hashtag AND coalesce(nullif(ban_until::text, '')::timestamptz <= now(), true)
        AND public.gather_search_key(username) LIKE pattern.value
      ORDER BY (public.gather_search_key(username) = pattern.key) DESC, username, id LIMIT 20
    ) AS u), '[]'::jsonb),
    'posts', coalesce((SELECT jsonb_agg(to_jsonb(p)) FROM (
      SELECT id, user_id, content, image_url, image_mqtt, is_limited, quote_post_id, poll, views, created_at
      FROM public.posts AS post CROSS JOIN pattern
      WHERE (p_limited OR post.is_limited IS NOT TRUE)
        AND public.gather_search_key(post.content) LIKE pattern.value
        AND (NOT p_hashtag OR EXISTS (
          SELECT 1 FROM regexp_matches(normalize(post.content, NFKC), '#([[:alnum:]_ー]+)', 'g') AS tag(parts)
          WHERE public.gather_search_key(tag.parts[1]) = pattern.key
        ))
      ORDER BY created_at DESC, id DESC LIMIT CASE WHEN p_hashtag THEN 100 ELSE 30 END
    ) AS p), '[]'::jsonb)
  );
$$;

REVOKE ALL ON FUNCTION public.gather_search(text, boolean, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.gather_search(text, boolean, boolean) TO service_role;

DO $$
BEGIN
  IF to_regclass('public.developer_inbox') IS NOT NULL THEN
    REVOKE ALL ON public.developer_inbox FROM PUBLIC, anon, authenticated;
    REVOKE INSERT, UPDATE, DELETE ON public.developer_inbox FROM service_role;
  END IF;
  IF to_regclass('public.developer_messages') IS NOT NULL THEN
    REVOKE ALL ON public.developer_messages FROM PUBLIC, anon, authenticated;
    REVOKE INSERT, UPDATE, DELETE ON public.developer_messages FROM service_role;
  END IF;
END;
$$;

COMMIT;
