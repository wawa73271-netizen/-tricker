-- Include request-failure events in the Strategy Builder event lookup index.
drop index if exists public.run_events_strategy_builder_idx;
create index run_events_strategy_builder_idx
  on public.run_events (user_id, event_type, event_at)
  where event_type in (
    'opportunity_detected',
    'opportunity_evaluated',
    'opportunity_outcome',
    'signal_detected',
    'execution_buy_response_received',
    'execution_proposal_request_failed',
    'execution_buy_request_failed',
    'contract_settled'
  );
