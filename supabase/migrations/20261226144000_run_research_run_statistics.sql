alter table public.run_research_observations
  add column if not exists run_statistics jsonb not null default '{}'::jsonb;