-- TRICKER user-data foundation
-- Apply to the linked Supabase project. User-owned rows are protected by RLS.
-- Deriv OAuth tokens/secrets must never be stored in these tables.

begin;

create table if not exists public.profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  display_name text,
  avatar_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.deriv_accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  deriv_account_id text not null,
  account_type text not null check (account_type in ('demo','real')),
  display_name text,
  currency text,
  is_default boolean not null default false,
  is_active boolean not null default true,
  last_seen_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, id),
  unique (user_id, deriv_account_id)
);
create unique index if not exists deriv_accounts_one_default_per_type
  on public.deriv_accounts(user_id, account_type) where is_default;

create table if not exists public.strategies (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null default 'My strategy',
  strategy_type text not null default 'even_odd'
    check (strategy_type in ('even_odd','over_under','custom')),
  settings jsonb not null default '{}'::jsonb
    check (jsonb_typeof(settings) = 'object'),
  is_default boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, id)
);
create unique index if not exists strategies_one_default_per_user
  on public.strategies(user_id) where is_default;

create table if not exists public.trading_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  deriv_account_id uuid,
  strategy_id uuid,
  market_symbol text not null,
  session_mode text not null default 'analysis'
    check (session_mode in ('analysis','demo_trading','real_trading')),
  status text not null default 'running'
    check (status in ('running','paused','stopped','completed')),
  started_at timestamptz not null default now(),
  paused_at timestamptz,
  stopped_at timestamptz,
  settings_snapshot jsonb not null default '{}'::jsonb
    check (jsonb_typeof(settings_snapshot) = 'object'),
  created_at timestamptz not null default now(),
  unique (user_id, id),
  foreign key (user_id, deriv_account_id)
    references public.deriv_accounts(user_id, id) on delete set null (deriv_account_id),
  foreign key (user_id, strategy_id)
    references public.strategies(user_id, id) on delete set null (strategy_id)
);

create table if not exists public.trades (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  session_id uuid not null,
  deriv_contract_id text,
  market_symbol text not null,
  contract_type text not null,
  direction text,
  stake numeric(20,8) not null check (stake >= 0),
  payout numeric(20,8) check (payout is null or payout >= 0),
  profit_loss numeric(20,8),
  currency text,
  status text not null default 'pending'
    check (status in ('pending','won','lost','sold','void','error')),
  purchased_at timestamptz,
  settled_at timestamptz,
  details jsonb not null default '{}'::jsonb
    check (jsonb_typeof(details) = 'object'),
  created_at timestamptz not null default now(),
  foreign key (user_id, session_id)
    references public.trading_sessions(user_id, id) on delete cascade
);

create table if not exists public.market_observations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  session_id uuid,
  market_symbol text not null,
  sample_size integer not null default 0 check (sample_size between 0 and 1000),
  digit_counts jsonb not null default '{}'::jsonb
    check (jsonb_typeof(digit_counts) = 'object'),
  even_count integer check (even_count is null or even_count between 0 and 1000),
  odd_count integer check (odd_count is null or odd_count between 0 and 1000),
  under_5_count integer check (under_5_count is null or under_5_count between 0 and 1000),
  over_4_count integer check (over_4_count is null or over_4_count between 0 and 1000),
  even_odd_touch_count integer check (even_odd_touch_count is null or even_odd_touch_count >= 0),
  over_under_touch_count integer check (over_under_touch_count is null or over_under_touch_count >= 0),
  candle_direction text check (candle_direction is null or candle_direction in ('up','down','flat','forming','unknown')),
  notes text,
  extra jsonb not null default '{}'::jsonb check (jsonb_typeof(extra) = 'object'),
  observed_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  foreign key (user_id, session_id)
    references public.trading_sessions(user_id, id) on delete set null (session_id)
);

create index if not exists deriv_accounts_user_idx on public.deriv_accounts(user_id);
create index if not exists strategies_user_updated_idx on public.strategies(user_id, updated_at desc);
create index if not exists trading_sessions_user_started_idx on public.trading_sessions(user_id, started_at desc);
create index if not exists trading_sessions_status_idx on public.trading_sessions(user_id, status);
create index if not exists trades_user_created_idx on public.trades(user_id, created_at desc);
create index if not exists trades_session_idx on public.trades(session_id, created_at desc);
create index if not exists trades_contract_idx on public.trades(deriv_contract_id) where deriv_contract_id is not null;
create index if not exists observations_user_market_time_idx on public.market_observations(user_id, market_symbol, observed_at desc);
create index if not exists observations_session_idx on public.market_observations(session_id, observed_at desc) where session_id is not null;

alter table public.profiles enable row level security;
alter table public.deriv_accounts enable row level security;
alter table public.strategies enable row level security;
alter table public.trading_sessions enable row level security;
alter table public.trades enable row level security;
alter table public.market_observations enable row level security;

drop policy if exists profiles_select_own on public.profiles;
create policy profiles_select_own on public.profiles for select to authenticated using ((select auth.uid()) = user_id);
drop policy if exists profiles_insert_own on public.profiles;
create policy profiles_insert_own on public.profiles for insert to authenticated with check ((select auth.uid()) = user_id);
drop policy if exists profiles_update_own on public.profiles;
create policy profiles_update_own on public.profiles for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

drop policy if exists deriv_accounts_select_own on public.deriv_accounts;
create policy deriv_accounts_select_own on public.deriv_accounts for select to authenticated using ((select auth.uid()) = user_id);
drop policy if exists deriv_accounts_insert_own on public.deriv_accounts;
create policy deriv_accounts_insert_own on public.deriv_accounts for insert to authenticated with check ((select auth.uid()) = user_id);
drop policy if exists deriv_accounts_update_own on public.deriv_accounts;
create policy deriv_accounts_update_own on public.deriv_accounts for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
drop policy if exists deriv_accounts_delete_own on public.deriv_accounts;
create policy deriv_accounts_delete_own on public.deriv_accounts for delete to authenticated using ((select auth.uid()) = user_id);

drop policy if exists strategies_select_own on public.strategies;
create policy strategies_select_own on public.strategies for select to authenticated using ((select auth.uid()) = user_id);
drop policy if exists strategies_insert_own on public.strategies;
create policy strategies_insert_own on public.strategies for insert to authenticated with check ((select auth.uid()) = user_id);
drop policy if exists strategies_update_own on public.strategies;
create policy strategies_update_own on public.strategies for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
drop policy if exists strategies_delete_own on public.strategies;
create policy strategies_delete_own on public.strategies for delete to authenticated using ((select auth.uid()) = user_id);

drop policy if exists trading_sessions_select_own on public.trading_sessions;
create policy trading_sessions_select_own on public.trading_sessions for select to authenticated using ((select auth.uid()) = user_id);
drop policy if exists trading_sessions_insert_own on public.trading_sessions;
create policy trading_sessions_insert_own on public.trading_sessions for insert to authenticated with check ((select auth.uid()) = user_id);
drop policy if exists trading_sessions_update_own on public.trading_sessions;
create policy trading_sessions_update_own on public.trading_sessions for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
drop policy if exists trading_sessions_delete_own on public.trading_sessions;
create policy trading_sessions_delete_own on public.trading_sessions for delete to authenticated using ((select auth.uid()) = user_id);

drop policy if exists trades_select_own on public.trades;
create policy trades_select_own on public.trades for select to authenticated using ((select auth.uid()) = user_id);
drop policy if exists trades_insert_own on public.trades;
create policy trades_insert_own on public.trades for insert to authenticated with check ((select auth.uid()) = user_id);
drop policy if exists trades_update_own on public.trades;
create policy trades_update_own on public.trades for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

drop policy if exists market_observations_select_own on public.market_observations;
create policy market_observations_select_own on public.market_observations for select to authenticated using ((select auth.uid()) = user_id);
drop policy if exists market_observations_insert_own on public.market_observations;
create policy market_observations_insert_own on public.market_observations for insert to authenticated with check ((select auth.uid()) = user_id);
drop policy if exists market_observations_update_own on public.market_observations;
create policy market_observations_update_own on public.market_observations for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
drop policy if exists market_observations_delete_own on public.market_observations;
create policy market_observations_delete_own on public.market_observations for delete to authenticated using ((select auth.uid()) = user_id);

revoke all on public.profiles, public.deriv_accounts, public.strategies, public.trading_sessions, public.trades, public.market_observations from anon;
grant select, insert, update on public.profiles to authenticated;
grant select, insert, update, delete on public.deriv_accounts, public.strategies, public.trading_sessions, public.market_observations to authenticated;
grant select, insert, update on public.trades to authenticated;
grant select, insert, update, delete on public.profiles, public.deriv_accounts, public.strategies, public.trading_sessions, public.trades, public.market_observations to service_role;

revoke execute on function public.rls_auto_enable() from public, anon, authenticated;

alter default privileges for role postgres in schema public revoke select, insert, update, delete on tables from anon, authenticated;
alter default privileges for role postgres in schema public revoke execute on functions from anon, authenticated;
alter default privileges for role postgres in schema public revoke usage, select on sequences from anon, authenticated;
alter default privileges for role postgres in schema public grant select, insert, update, delete on tables to service_role;

commit;
