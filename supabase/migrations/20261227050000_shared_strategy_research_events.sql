-- Provide a read-only, de-identified pooled research feed for Strategy Builder.
-- Raw run_events rows remain protected by their existing per-user RLS policies.
create or replace function public.get_shared_strategy_research_events(
  p_offset integer default 0,
  p_limit integer default 1000
)
returns table (
  event_type text,
  event_at timestamptz,
  session_id uuid,
  payload jsonb
)
language plpgsql
stable
security definer
set search_path = ''
as $function$
begin
  if (select auth.uid()) is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  return query
  select
    e.event_type,
    e.event_at,
    e.session_id,
    coalesce(e.payload, '{}'::jsonb)
      - array[
        'contract_id', 'request_id', 'account_id', 'loginid',
        'user_id', 'email', 'token', 'access_token', 'api_token',
        'authorization'
      ]::text[]
  from public.run_events as e
  where e.event_type = any (array[
    'opportunity_detected',
    'opportunity_evaluated',
    'opportunity_outcome',
    'signal_detected',
    'execution_buy_response_received',
    'execution_proposal_request_failed',
    'execution_buy_request_failed',
    'contract_settled'
  ]::text[])
  order by e.event_at desc, e.id desc
  offset greatest(coalesce(p_offset, 0), 0)
  limit least(greatest(coalesce(p_limit, 1000), 1), 1000);
end;
$function$;

revoke all on function public.get_shared_strategy_research_events(integer, integer) from public, anon;
grant execute on function public.get_shared_strategy_research_events(integer, integer) to authenticated;
