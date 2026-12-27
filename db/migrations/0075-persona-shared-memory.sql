SET LOCAL lock_timeout = '10s';

ALTER TABLE public.personas ADD COLUMN shared_memory boolean NOT NULL DEFAULT false;
