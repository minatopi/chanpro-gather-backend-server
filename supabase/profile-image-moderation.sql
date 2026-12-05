ALTER TABLE public.chanpro_moderation_jobs
  DROP CONSTRAINT IF EXISTS chanpro_moderation_jobs_kind_check;

ALTER TABLE public.chanpro_moderation_jobs
  ADD CONSTRAINT chanpro_moderation_jobs_kind_check
  CHECK (kind IN ('post', 'reply', 'chat', 'dm', 'profile'));
