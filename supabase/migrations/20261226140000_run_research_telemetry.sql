begin;

create table if not exists public.run_research_sessions (
  id uuid primary key,
  deriv_account_id text not null,
  market_symbol text not null,
  status text not null default 'running'
    check (status in ('running', 'paused', 'stopped', 'completed')),
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  stop_reason text,
  settings_snapshot jsonb not null default '{}'::jsonb
    check (jsonb_typeof(settings_snapshot) = 'object'),
  initial_state jsonb not null default '{}'::jsonb
    check (jsonb_typeof(initial_state) = 'object'),
  initial_tick_digits jsonb not null default '[]'::jsonb
    check (jsonb_typeof(initial_tick_digits) = 'array'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.run_research_observations (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.run_research_sessions(id) on delete cascade,
  deriv_account_id text not null,
  market_symbol text not null,
  tick_epoch bigint not null,
  tick_quote text not null,
  final_digit smallint check (final_digit is null or final_digit between 0 and 9),
  sample_size integer not null default 0 check (sample_size between 0 and 100000),
  context_sample_size integer not null default 0 check (context_sample_size between 0 and 1000),
  parity_counts jsonb not null default '{}'::jsonb,
  parity_percentages jsonb not null default '{}'::jsonb,
  windows jsonb not null default '{}'::jsonb,
  digit_counts jsonb not null default '[]'::jsonb,
  green_blue jsonb not null default '{}'::jsonb,
  recent_parity_sequence text not null default '',
  current_streaks jsonb not null default '{}'::jsonb,
  pattern_state jsonb not null default '{}'::jsonb,
  run_state jsonb not null default '{}'::jsonb,
  data_quality jsonb not null default '{}'::jsonb,
  tick_interval_seconds numeric,
  is_seed boolean not null default false,
  observed_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (session_id, tick_epoch, tick_quote)
);

create table if not exists public.run_research_events (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.run_research_sessions(id) on delete cascade,
  deriv_account_id text not null,
  event_type text not null,
  event_data jsonb not null default '{}'::jsonb,
  occurred_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create table if not exists public.run_research_contracts (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.run_research_sessions(id) on delete cascade,
  deriv_account_id text not null,
  deriv_contract_id text not null,
  market_symbol text,
  contract_type text,
  direction text,
  barrier text,
  stake numeric(20, 8),
  buy_price numeric(20, 8),
  payout numeric(20, 8),
  profit numeric(20, 8),
  status text not null default 'open'
    check (status in ('open', 'won', 'lost', 'sold', 'expired', 'void', 'error', 'unknown')),
  purchased_at timestamptz,
  settled_at timestamptz,
  details jsonb not null default '{}'::jsonb
    check (jsonb_typeof(details) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (session_id, deriv_contract_id)
);

create index if not exists run_research_sessions_account_started_idx
  on public.run_research_sessions(deriv_account_id, started_at desc);
create index if not exists run_research_observations_session_time_idx
  on public.run_research_observations(session_id, observed_at desc);
create index if not exists run_research_observations_market_time_idx
  on public.run_research_observations(market_symbol, observed_at desc);
create index if not exists run_research_events_session_time_idx
  on public.run_research_events(session_id, occurred_at desc);
create index if not exists run_research_contracts_session_time_idx
  on public.run_research_contracts(session_id, purchased_at desc);

alter table public.run_research_sessions enable row level security;
alter table public.run_research_observations enable row level security;
alter table public.run_research_events enable row level security;
alter table public.run_research_contracts enable row level security;

revoke all on public.run_research_sessions, public.run_research_observations,
  public.run_research_events, public.run_research_contracts from anon, authenticated;
grant select, insert, update on public.run_research_sessions, public.run_research_observations,
  public.run_research_events, public.run_research_contracts to service_role;

commit;