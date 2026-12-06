BEGIN;

ALTER TABLE public.chanpro_moderation_jobs
  DROP CONSTRAINT IF EXISTS chanpro_moderation_jobs_status_check;

ALTER TABLE public.chanpro_moderation_jobs
  ADD CONSTRAINT chanpro_moderation_jobs_status_check
  CHECK (status IN ('pending', 'approved', 'removed', 'unreviewable'));

COMMIT;
