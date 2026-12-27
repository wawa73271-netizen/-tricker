-- Passive normal-Run research events. Existing session, observation and trade tables
-- are retained; this adds only an append-only event stream.
create table if not exists public.run_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  session_id uuid not null,
  event_type text not null check (length(event_type) between 1 and 80),
  event_at timestamptz not null default now(),
  payload jsonb not null default '{}'::jsonb check (jsonb_typeof(payload) = 'object'),
  created_at timestamptz not null default now(),
  constraint run_events_user_session_fk
    foreign key (user_id, session_id)
    references public.trading_sessions(user_id, id) on delete cascade
);

create index if not exists run_events_session_time_idx
  on public.run_events(user_id, session_id, event_at);
create index if not exists market_observations_session_time_idx
  on public.market_observations(user_id, session_id, observed_at);
create index if not exists trades_session_time_idx
  on public.trades(user_id, session_id, purchased_at);

alter table public.run_events enable row level security;

create policy run_events_insert_own on public.run_events
  for insert to authenticated
  with check ((select auth.uid()) = user_id);

create policy run_events_select_own on public.run_events
  for select to authenticated
  using ((select auth.uid()) = user_id);

grant select, insert on public.run_events to authenticated;
