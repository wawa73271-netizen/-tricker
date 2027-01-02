-- Make Strategic Builder reads incremental: page candidate IDs before joining outcomes,
-- evaluations, and actual contracts. This avoids aggregating the entire history per request.
create index if not exists run_events_sb_candidate_page_idx
  on public.run_events (event_at desc, (payload->>'candidate_id'))
  where event_type = 'opportunity_detected'
    and payload->>'strategy' = 'EVEN_ODD'
    and payload->>'streak_classification' = 'EXACT_LENGTH'
    and payload->>'candidate_id' is not null;

-- Include legacy observer rows only when the recorded streak length exactly matches
-- the selected 2/3/4 trigger. Older observers also emitted 2/3/4 candidates for
-- longer streaks, so do not include those duplicates.
create index if not exists run_events_sb_candidate_legacy_exact_idx
  on public.run_events (event_at desc, (payload->>'candidate_id'))
  where event_type = 'opportunity_detected'
    and payload->>'strategy' = 'EVEN_ODD'
    and payload->>'candidate_id' is not null
    and payload->>'trigger_count' in ('2','3','4')
    and (
      payload->>'streak_classification' = 'EXACT_LENGTH'
      or (
        payload->>'streak_classification' is null
        and payload->>'opposite_streak_length' = payload->>'trigger_count'
      )
    );

create index if not exists run_events_sb_outcome_candidate_idx
  on public.run_events ((payload->>'candidate_id'), event_at)
  where event_type = 'opportunity_outcome'
    and payload->>'outcome_type' = 'SIMULATED_NEXT_TICK'
    and coalesce((payload->>'sequence_only')::boolean, false) = false;

create index if not exists run_events_sb_evaluation_candidate_idx
  on public.run_events ((payload->>'candidate_id'), event_at desc)
  where event_type = 'opportunity_evaluated'
    and payload->>'candidate_id' is not null;

create or replace function public.get_shared_even_odd_research(
  p_offset integer default 0,
  p_limit integer default 250
)
returns table (
  trigger_count smallint,
  direction text,
  observed_at timestamptz,
  feature_snapshot jsonb,
  simulated_outcome text,
  bot_signal_detected boolean,
  reason_code text,
  purchase_count bigint,
  actual_wins bigint,
  actual_losses bigint,
  actual_net_by_currency jsonb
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
  with candidate_page as materialized (
    select
      e.payload->>'candidate_id' as candidate_id,
      (e.payload->>'trigger_count')::smallint as trigger_count,
      e.payload->>'direction' as direction,
      e.event_at as observed_at,
      e.payload->'feature_snapshot' as feature_snapshot
    from public.run_events e
    where e.event_type = 'opportunity_detected'
      and e.payload->>'strategy' = 'EVEN_ODD'
      and e.payload->>'candidate_id' is not null
      and (e.payload->>'trigger_count') in ('2','3','4')
      and (
        e.payload->>'streak_classification' = 'EXACT_LENGTH'
        or (
          e.payload->>'streak_classification' is null
          and e.payload->>'opposite_streak_length' = e.payload->>'trigger_count'
        )
      )
    order by e.event_at desc
    offset greatest(coalesce(p_offset, 0), 0)
    limit least(greatest(coalesce(p_limit, 250), 1), 5000)
  ),
  page_ids as materialized (
    select candidate_id from candidate_page
  ),
  outcomes as (
    select distinct on (e.payload->>'candidate_id')
      e.payload->>'candidate_id' as candidate_id,
      e.payload->>'outcome' as simulated_outcome
    from public.run_events e
    join page_ids p on p.candidate_id = e.payload->>'candidate_id'
    where e.event_type = 'opportunity_outcome'
      and e.payload->>'outcome_type' = 'SIMULATED_NEXT_TICK'
      and coalesce((e.payload->>'sequence_only')::boolean, false) = false
    order by e.payload->>'candidate_id', e.event_at
  ),
  evaluations as (
    select distinct on (e.payload->>'candidate_id')
      e.payload->>'candidate_id' as candidate_id,
      coalesce((e.payload->>'bot_signal_detected')::boolean, false) as bot_signal_detected,
      e.payload->>'reason_code' as reason_code
    from public.run_events e
    join page_ids p on p.candidate_id = e.payload->>'candidate_id'
    where e.event_type = 'opportunity_evaluated'
      and e.payload->>'candidate_id' is not null
    order by e.payload->>'candidate_id', e.event_at desc
  ),
  actuals as (
    select candidate_id,
      sum(currency_totals.purchase_count)::bigint as purchase_count,
      sum(currency_totals.actual_wins)::bigint as actual_wins,
      sum(currency_totals.actual_losses)::bigint as actual_losses,
      coalesce(jsonb_object_agg(coalesce(currency_totals.currency, 'UNKNOWN'), currency_totals.net_by_currency), '{}'::jsonb) as actual_net_by_currency
    from (
      select t.details->>'candidate_id' as candidate_id, t.currency,
        count(*)::bigint as purchase_count,
        count(*) filter (where t.status = 'won')::bigint as actual_wins,
        count(*) filter (where t.status = 'lost')::bigint as actual_losses,
        coalesce(sum(t.profit_loss), 0)::numeric as net_by_currency
      from public.trades t
      join page_ids p on p.candidate_id = t.details->>'candidate_id'
      where t.details->>'source' = 'normal_run'
      group by t.details->>'candidate_id', t.currency
    ) currency_totals
    group by currency_totals.candidate_id
  )
  select
    c.trigger_count, c.direction, c.observed_at, c.feature_snapshot,
    o.simulated_outcome, coalesce(ev.bot_signal_detected, false),
    ev.reason_code, coalesce(a.purchase_count, 0), coalesce(a.actual_wins, 0),
    coalesce(a.actual_losses, 0), coalesce(a.actual_net_by_currency, '{}'::jsonb)
  from candidate_page c
  left join outcomes o using (candidate_id)
  left join evaluations ev using (candidate_id)
  left join actuals a using (candidate_id)
  order by c.observed_at desc;
end;
$function$;

revoke all on function public.get_shared_even_odd_research(integer, integer) from public, anon;
grant execute on function public.get_shared_even_odd_research(integer, integer) to authenticated;
