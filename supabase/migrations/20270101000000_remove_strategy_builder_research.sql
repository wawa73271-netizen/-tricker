-- Retire Strategy Builder and its dedicated research database objects.
-- Preserve run_events, trading_sessions, trades and market_observations: these remain
-- the passive Normal Run recorder and trading history.

begin;

drop trigger if exists run_events_strategy_research_cache_trg on public.run_events;
drop function if exists public.sync_strategy_research_event_cache();
drop function if exists public.get_shared_strategy_research_events(integer, integer);

drop table if exists public.strategy_research_event_cache;

drop index if exists public.run_events_strategy_builder_idx;
drop index if exists public.run_events_candidate_event_idx;
drop index if exists public.run_events_eo_opportunity_cover_idx;
drop index if exists public.run_events_eo_signal_cover_idx;
drop index if exists public.run_events_signal_event_idx;
drop index if exists public.run_events_buy_signal_operation_idx;
drop index if exists public.run_events_operation_event_idx;

-- The unused strategy catalog is empty, and no trading session currently references it.
alter table public.trading_sessions drop column if exists strategy_id;
drop table if exists public.strategies;

commit;
