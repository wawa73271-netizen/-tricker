-- Strategy Builder shared research RPC performance fix.
-- Keeps the authenticated-only SECURITY DEFINER boundary and existing payload redaction.
-- The live database was updated and benchmarked before this migration was committed.

create index if not exists run_events_candidate_event_idx
 on public.run_events ((payload->>'candidate_id'), event_type, event_at desc, id desc)
 where event_type in ('opportunity_evaluated','opportunity_outcome');

create index if not exists run_events_eo_opportunity_cover_idx
 on public.run_events ((payload->>'candidate_id'), event_at desc, id desc)
 where event_type='opportunity_detected' and payload->>'strategy'='EVEN_ODD';

create index if not exists run_events_eo_signal_cover_idx
 on public.run_events ((payload->>'signal_id'), event_at desc, id desc)
 where event_type='signal_detected' and payload->>'strategy'='EVEN_ODD';

create index if not exists run_events_signal_event_idx
 on public.run_events ((payload->>'signal_id'), event_type, event_at desc, id desc)
 where event_type in (
  'execution_proposal_request_queued','execution_proposal_request_sent',
  'execution_proposal_response_received','execution_proposal_request_failed',
  'execution_buy_request_queued','execution_buy_request_sent',
  'execution_buy_response_received','execution_buy_request_failed'
 );

create index if not exists run_events_buy_signal_operation_idx
 on public.run_events ((payload->>'signal_id'), (payload->>'operation_id'))
 where event_type in ('execution_buy_request_sent','execution_buy_response_received')
   and payload->>'operation_id' is not null
   and payload->>'signal_id' is not null;

create index if not exists run_events_operation_event_idx
 on public.run_events ((payload->>'operation_id'), event_type, event_at desc, id desc)
 where event_type in ('purchase_confirmed','contract_settled');

drop index if exists public.run_events_eo_opportunity_idx;
drop index if exists public.run_events_eo_signal_idx;

create or replace function public.get_shared_strategy_research_events(
 p_offset integer default 0,
 p_limit integer default 1000
)
returns table(event_type text,event_at timestamptz,session_id uuid,payload jsonb)
language plpgsql
stable
security definer
set search_path to ''
as $function$
begin
 if (select auth.uid()) is null then
  raise exception 'Authentication required' using errcode='42501';
 end if;

 return query
 with
 eo_candidates as materialized (
  select distinct e.payload->>'candidate_id' as candidate_id
  from public.run_events e
  where e.event_type='opportunity_detected'
    and e.payload->>'strategy'='EVEN_ODD'
    and e.payload->>'candidate_id' is not null
 ),
 eo_signals as materialized (
  select distinct e.payload->>'signal_id' as signal_id
  from public.run_events e
  where e.event_type='signal_detected'
    and e.payload->>'strategy'='EVEN_ODD'
    and e.payload->>'signal_id' is not null
 ),
 eo_operations as materialized (
  select distinct e.payload->>'operation_id' as operation_id,
         e.payload->>'signal_id' as signal_id
  from public.run_events e
  join eo_signals s on s.signal_id=e.payload->>'signal_id'
  where e.event_type in ('execution_buy_request_sent','execution_buy_response_received')
    and e.payload->>'operation_id' is not null
 ),
 relevant_events as (
  select e.id,e.event_at
  from public.run_events e
  where e.event_type='opportunity_detected'
    and e.payload->>'strategy'='EVEN_ODD'
  union all
  select e.id,e.event_at
  from public.run_events e
  join eo_candidates c on c.candidate_id=e.payload->>'candidate_id'
  where e.event_type in ('opportunity_evaluated','opportunity_outcome')
  union all
  select e.id,e.event_at
  from public.run_events e
  where e.event_type='signal_detected'
    and e.payload->>'strategy'='EVEN_ODD'
  union all
  select e.id,e.event_at
  from public.run_events e
  join eo_signals s on s.signal_id=e.payload->>'signal_id'
  where e.event_type in (
   'execution_proposal_request_queued','execution_proposal_request_sent',
   'execution_proposal_response_received','execution_proposal_request_failed',
   'execution_buy_request_queued','execution_buy_request_sent',
   'execution_buy_response_received','execution_buy_request_failed'
  )
  union all
  select e.id,e.event_at
  from public.run_events e
  join eo_operations o on o.operation_id=e.payload->>'operation_id'
  where e.event_type in ('purchase_confirmed','contract_settled')
 ),
 page as materialized (
  select r.id,r.event_at
  from relevant_events r
  order by r.event_at desc,r.id desc
  offset greatest(coalesce(p_offset,0),0)
  limit least(greatest(coalesce(p_limit,1000),1),1000)
 )
 select e.event_type,e.event_at,e.session_id,
  case
   when e.event_type in ('purchase_confirmed','contract_settled') and eo.signal_id is not null then
    jsonb_set(
     coalesce(e.payload,'{}'::jsonb)-
      array['contract_id','proposal_id','request_id','request_payload','account_id','loginid','user_id','email','token','access_token','api_token','authorization']::text[],
     '{signal_id}',to_jsonb(eo.signal_id),true
    )
   when e.event_type='execution_proposal_request_sent' then
    (coalesce(e.payload,'{}'::jsonb)-
      array['contract_id','proposal_id','request_id','request_payload','account_id','loginid','user_id','email','token','access_token','api_token','authorization']::text[])
    || jsonb_build_object('contract_terms',jsonb_strip_nulls(jsonb_build_object(
      'duration',e.payload->'request_payload'->>'duration',
      'duration_unit',e.payload->'request_payload'->>'duration_unit',
      'contract_type',e.payload->'request_payload'->>'contract_type',
      'stake_amount',e.payload->'request_payload'->>'amount',
      'currency',e.payload->'request_payload'->>'currency',
      'market_symbol',e.payload->'request_payload'->>'underlying_symbol'
    )))
   else
    coalesce(e.payload,'{}'::jsonb)-
     array['contract_id','proposal_id','request_id','request_payload','account_id','loginid','user_id','email','token','access_token','api_token','authorization']::text[]
  end
 from page pg
 join public.run_events e on e.id=pg.id
 left join eo_operations eo
   on e.event_type in ('purchase_confirmed','contract_settled')
  and eo.operation_id=e.payload->>'operation_id'
 order by pg.event_at desc,pg.id desc;
end;
$function$;

revoke all on function public.get_shared_strategy_research_events(integer,integer) from public, anon;
grant execute on function public.get_shared_strategy_research_events(integer,integer) to authenticated;

analyze public.run_events;
