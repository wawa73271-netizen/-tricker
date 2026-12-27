-- Deep, de-identified, pooled Even/Odd research feed.
-- Existing per-user RLS on raw tables remains unchanged.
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
  with even_odd_candidates as (
    select e.payload ->> 'candidate_id' as candidate_id
    from public.run_events e
    where e.event_type = 'opportunity_detected'
      and e.payload ->> 'strategy' = 'EVEN_ODD'
  ),
  even_odd_signals as (
    select distinct e.payload ->> 'signal_id' as signal_id
    from public.run_events e
    where e.event_type = 'signal_detected'
      and e.payload ->> 'strategy' = 'EVEN_ODD'
      and e.payload ->> 'signal_id' is not null
  ),
  even_odd_operations as (
    select distinct e.payload ->> 'operation_id' as operation_id,
      e.payload ->> 'signal_id' as signal_id
    from public.run_events e
    where e.event_type in ('execution_buy_request_sent', 'execution_buy_response_received')
      and e.payload ->> 'operation_id' is not null
      and e.payload ->> 'signal_id' in (select signal_id from even_odd_signals)
  )
  select
    e.event_type,
    e.event_at,
    e.session_id,
    case
      when e.event_type in ('purchase_confirmed', 'contract_settled') and eo.signal_id is not null then
        jsonb_set(
          coalesce(e.payload, '{}'::jsonb)
            - array[
              'contract_id', 'proposal_id', 'request_id', 'request_payload', 'account_id', 'loginid',
              'user_id', 'email', 'token', 'access_token', 'api_token', 'authorization'
            ]::text[],
          '{signal_id}',
          to_jsonb(eo.signal_id),
          true
        )
      when e.event_type = 'execution_proposal_request_sent' then
        (coalesce(e.payload, '{}'::jsonb)
          - array[
            'contract_id', 'proposal_id', 'request_id', 'request_payload', 'account_id', 'loginid',
            'user_id', 'email', 'token', 'access_token', 'api_token', 'authorization'
          ]::text[])
        || jsonb_build_object(
          'contract_terms',
          jsonb_strip_nulls(jsonb_build_object(
            'duration', e.payload -> 'request_payload' ->> 'duration',
            'duration_unit', e.payload -> 'request_payload' ->> 'duration_unit',
            'contract_type', e.payload -> 'request_payload' ->> 'contract_type',
            'stake_amount', e.payload -> 'request_payload' ->> 'amount',
            'currency', e.payload -> 'request_payload' ->> 'currency',
            'market_symbol', e.payload -> 'request_payload' ->> 'underlying_symbol'
          ))
        )
      else
        coalesce(e.payload, '{}'::jsonb)
          - array[
            'contract_id', 'proposal_id', 'request_id', 'request_payload', 'account_id', 'loginid',
            'user_id', 'email', 'token', 'access_token', 'api_token', 'authorization'
          ]::text[]
    end
  from public.run_events e
  left join even_odd_operations eo on eo.operation_id = e.payload ->> 'operation_id'
  where
    (e.event_type = 'opportunity_detected' and e.payload ->> 'strategy' = 'EVEN_ODD')
    or (e.event_type in ('opportunity_evaluated', 'opportunity_outcome')
        and e.payload ->> 'candidate_id' in (select candidate_id from even_odd_candidates))
    or (e.event_type = 'signal_detected' and e.payload ->> 'strategy' = 'EVEN_ODD')
    or (e.event_type = any (array[
      'execution_proposal_request_queued',
      'execution_proposal_request_sent',
      'execution_proposal_response_received',
      'execution_proposal_request_failed',
      'execution_buy_request_queued',
      'execution_buy_request_sent',
      'execution_buy_response_received',
      'execution_buy_request_failed'
    ]::text[]) and e.payload ->> 'signal_id' in (select signal_id from even_odd_signals))
    or (e.event_type in ('purchase_confirmed', 'contract_settled') and eo.operation_id is not null)
  order by e.event_at desc, e.id desc
  offset greatest(coalesce(p_offset, 0), 0)
  limit least(greatest(coalesce(p_limit, 1000), 1), 1000);
end;
$function$;

revoke all on function public.get_shared_strategy_research_events(integer, integer) from public, anon;
grant execute on function public.get_shared_strategy_research_events(integer, integer) to authenticated;

create or replace function public.get_shared_even_odd_market_observations(
  p_offset integer default 0,
  p_limit integer default 1000
)
returns table (
  session_id uuid,
  market_symbol text,
  observed_at timestamptz,
  sample_size integer,
  even_count integer,
  odd_count integer,
  extra jsonb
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
    m.session_id,
    m.market_symbol,
    m.observed_at,
    m.sample_size,
    m.even_count,
    m.odd_count,
    coalesce(m.extra, '{}'::jsonb)
  from public.market_observations m
  where exists (
    select 1
    from public.run_events e
    where e.session_id = m.session_id
      and e.event_type = 'opportunity_detected'
      and e.payload ->> 'strategy' = 'EVEN_ODD'
  )
  order by m.observed_at desc, m.id desc
  offset greatest(coalesce(p_offset, 0), 0)
  limit least(greatest(coalesce(p_limit, 1000), 1), 1000);
end;
$function$;

revoke all on function public.get_shared_even_odd_market_observations(integer, integer) from public, anon;
grant execute on function public.get_shared_even_odd_market_observations(integer, integer) to authenticated;
