-- Browser clients use the secure API to delete their own replies.
-- Service-role access is required by the Worker for its owner-filtered DELETE.
REVOKE DELETE ON TABLE public.replies FROM PUBLIC, anon, authenticated;
