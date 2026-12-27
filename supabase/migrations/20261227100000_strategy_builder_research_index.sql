-- Support the Strategy Builder's owner-scoped event-type/time query.
-- Existing RLS policies continue to restrict rows to auth.uid().
create index if not exists run_events_strategy_builder_idx
  on public.run_events (user_id, event_type, event_at)
  where event_type in (
    'opportunity_detected',
    'opportunity_evaluated',
    'opportunity_outcome',
    'signal_detected',
    'execution_buy_response_received',
    'contract_settled'
  );
