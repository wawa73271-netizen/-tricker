alter table public.run_research_observations
  drop constraint if exists run_research_observations_session_id_tick_epoch_tick_quote_key;

alter table public.run_research_observations
  add constraint run_research_observations_session_market_tick_quote_key
  unique (session_id, market_symbol, tick_epoch, tick_quote);