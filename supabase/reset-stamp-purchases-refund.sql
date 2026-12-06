-- 一度限りの返金。購入処理を停止した状態で実行する。
BEGIN;

LOCK TABLE public.users IN SHARE ROW EXCLUSIVE MODE;

WITH refunds AS (
  SELECT u.id, count(DISTINCT stamp.value) * 150 AS points_to_refund
    FROM public.users AS u
    CROSS JOIN LATERAL jsonb_array_elements_text(
      CASE WHEN jsonb_typeof(to_jsonb(u.stamp_list)) = 'array'
        THEN to_jsonb(u.stamp_list) ELSE '[]'::jsonb END
    ) AS stamp(value)
    WHERE NULLIF(btrim(stamp.value), '') IS NOT NULL
    GROUP BY u.id
),
applied AS (
  UPDATE public.users AS u
    SET points = coalesce(u.points, 0) + coalesce(refunds.points_to_refund, 0),
        stamp_list = (jsonb_populate_record(NULL::public.users, '{"stamp_list":[]}'::jsonb)).stamp_list
    FROM public.users AS account
    LEFT JOIN refunds ON refunds.id = account.id
    WHERE u.id = account.id
      AND to_jsonb(u.stamp_list) IS DISTINCT FROM '[]'::jsonb
    RETURNING u.id, coalesce(refunds.points_to_refund, 0) AS refunded_points
)
SELECT count(*) FILTER (WHERE refunded_points > 0) AS refunded_users,
       coalesce(sum(refunded_points), 0) AS total_refunded_points
FROM applied;

COMMIT;
