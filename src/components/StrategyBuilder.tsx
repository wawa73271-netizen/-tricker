import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";

type ResearchEvent = { event_type: string; event_at: string; session_id: string; payload: Record<string, any> };
type MarketObservation = { session_id: string; market_symbol: string; observed_at: string; sample_size: number; even_count: number; odd_count: number; extra: Record<string, any> };
type Tick = { digit: number; quote?: string; observedAt?: string; tick_sequence?: number };
type LifeEvent = ResearchEvent;
type Operation = { id: string; events: LifeEvent[] };
type Candidate = {
  id: string; sessionId: string; time: string; market: string; direction: string; trigger: number; streak: number; tickSequence: number;
  snapshot: Record<string, any>; signalContext: Record<string, any> | null; reason: string; reasonCode: string; liveBranch: string; liveSide: string;
  botSignal: boolean | null; simulated: string; outcomeDigit: number | null; outcomeSequence: number | null;
  life: LifeEvent[]; operations: Operation[]; actualBuys: number; settled: number; wins: number; losses: number;
  profitByCurrency: Record<string, number>; sequenceBefore: string; sequenceAfter: string; sequenceClass: string;
  counterfactualQuotes: Array<{ outcome: string; pnl: number; currency: string; digit: number; askPrice: number; payout: number }>;
};
type Props = { client: SupabaseClient | null };

const WINDOWS = [20, 50, 100, 200, 1_000];
const pct = (wins: number, total: number) => total ? (wins / total * 100).toFixed(1) + "%" : "—";
const n = (v: unknown, d = 2) => typeof v === "number" && Number.isFinite(v) ? v.toFixed(d) : "—";
const money = (values: Record<string, number>) => Object.entries(values).sort(([a], [b]) => a.localeCompare(b)).map(([c, v]) => c + " " + (v >= 0 ? "+" : "") + n(v)).join(" · ") || "—";
const wilsonLower = (wins: number, total: number) => {
  if (!total) return 0;
  const z = 1.96, p = wins / total, z2 = z * z;
  return (p + z2 / (2 * total) - z * Math.sqrt((p * (1 - p) + z2 / (4 * total)) / total)) / (1 + z2 / total);
};
const parity = (digit: number) => digit % 2 === 0 ? "E" : "O";
const contextWindow = (context: Record<string, any> | null, size: number) => context?.windows?.[String(size)] ?? null;
const selectedRate = (context: Record<string, any> | null, direction: string, size: number): number | null => {
  const w = contextWindow(context, size);
  const value = direction === "EVEN" ? w?.even_rate_pp_per_tick : w?.odd_rate_pp_per_tick;
  return typeof value === "number" ? value : null;
};
const contextOf = (event?: LifeEvent) => event?.payload?.market_context && typeof event.payload.market_context === "object" ? event.payload.market_context as Record<string, any> : null;
const liveEligible = (row: Candidate) => row.liveBranch.toLowerCase() === "even / odd" &&
  (row.liveSide.toLowerCase() === "both" || row.liveSide.toUpperCase() === row.direction);
const avg = (values: number[]) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
const contextFromTicks = (ticks: Tick[], at: string, marketSymbol?: string): Record<string, any> | null => {
  if (!ticks.length) return null;
  const target = Date.parse(at);
  if (!Number.isFinite(target)) return null;
  let low = 0, high = ticks.length - 1, index = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const tickAt = Date.parse(String(ticks[mid].observedAt ?? ""));
    if (Number.isFinite(tickAt) && tickAt <= target) { index = mid; low = mid + 1; }
    else high = mid - 1;
  }
  if (index < 0) return null;
  const pctAt = (end: number, size: number) => {
    if (end < 0) return null;
    const sample = ticks.slice(Math.max(0, end - size + 1), end + 1);
    return sample.length ? sample.filter(tick => Number(tick.digit) % 2 === 0).length / sample.length * 100 : null;
  };
  const windows: Record<string, Record<string, number | null>> = {};
  for (const size of [5, 10, 20, 30, 40, 50, 100, 150, 200, 1_000]) {
    const evenPct = pctAt(index, size);
    const previousPct = pctAt(index - 1, size);
    const priorPct = pctAt(index - 2, size);
    const rate = evenPct !== null && previousPct !== null ? evenPct - previousPct : null;
    const previousRate = previousPct !== null && priorPct !== null ? previousPct - priorPct : null;
    const acceleration = rate !== null && previousRate !== null ? rate - previousRate : null;
    const sampleSize = Math.min(size, index + 1);
    windows[String(size)] = {
      sample_size: sampleSize,
      even_pct: evenPct === null ? null : Number(evenPct.toFixed(3)),
      odd_pct: evenPct === null ? null : Number((100 - evenPct).toFixed(3)),
      even_change_pp: rate === null ? null : Number(rate.toFixed(5)),
      odd_change_pp: rate === null ? null : Number((-rate).toFixed(5)),
      even_rate_pp_per_tick: rate === null ? null : Number(rate.toFixed(5)),
      odd_rate_pp_per_tick: rate === null ? null : Number((-rate).toFixed(5)),
      even_acceleration_pp_per_tick2: acceleration === null ? null : Number(acceleration.toFixed(5)),
      odd_acceleration_pp_per_tick2: acceleration === null ? null : Number((-acceleration).toFixed(5)),
    };
  }
  const sample = ticks.slice(Math.max(0, index - 999), index + 1);
  const counts = Array(10).fill(0) as number[];
  sample.forEach(tick => { const digit = Number(tick.digit); if (Number.isInteger(digit) && digit >= 0 && digit <= 9) counts[digit]++; });
  const ranked = counts.map((count, digit) => ({ digit, count })).sort((a, b) => b.count - a.count || a.digit - b.digit);
  const previous50 = ticks.slice(Math.max(0, index - 99), Math.max(0, index - 49));
  const latest50 = ticks.slice(Math.max(0, index - 49), index + 1);
  const greenBlue = ranked.slice(0, 2).map((item, rank) => {
    const before = previous50.length ? previous50.filter(tick => Number(tick.digit) === item.digit).length / previous50.length * 100 : null;
    const now = latest50.length ? latest50.filter(tick => Number(tick.digit) === item.digit).length / latest50.length * 100 : null;
    return { rank: rank + 1, digit: item.digit, side: item.digit % 2 === 0 ? "EVEN" : "ODD", count_1000: item.count,
      previous_50_pct: before === null ? null : Number(before.toFixed(3)), latest_50_pct: now === null ? null : Number(now.toFixed(3)),
      change_pp: before === null || now === null ? null : Number((now - before).toFixed(3)),
      trend: before === null || now === null ? "COLLECTING" : now > before ? "GAINING" : now < before ? "LOSING" : "STABLE" };
  });
  const sameSide = greenBlue.length === 2 && greenBlue[0].side === greenBlue[1].side;
  const bothGaining = greenBlue.length === 2 && greenBlue.every(item => item.trend === "GAINING");
  const current = ticks[index];
  const previousAt = index > 0 ? Date.parse(String(ticks[index - 1].observedAt ?? "")) : NaN;
  const currentAt = Date.parse(String(current.observedAt ?? ""));
  const interval = Number.isFinite(previousAt) && Number.isFinite(currentAt) ? currentAt - previousAt : null;
  return {
    strategy: "EVEN_ODD",
    market_symbol: marketSymbol ?? null,
    observed_at: current.observedAt ?? at,
    snapshot_age_ms: Number.isFinite(currentAt) ? Math.max(0, target - currentAt) : null,
    tick_sequence: current.tick_sequence ?? null,
    latest_digit: current.digit,
    latest_quote: current.quote ?? null,
    parity_sequence: ticks.slice(Math.max(0, index - 49), index + 1).map(tick => parity(Number(tick.digit))).join(""),
    windows,
    digit_counts_1000: Object.fromEntries(counts.map((count, digit) => [String(digit), count])),
    green_blue: { green: greenBlue[0] ?? null, blue: greenBlue[1] ?? null,
      status: bothGaining && sameSide ? "STRONG_SAME_SIDE" : bothGaining ? "CONFLICT" : "MIXED" },
    top_two_digit_share_pct: sample.length ? Number((greenBlue.reduce((sum, item) => sum + item.count_1000, 0) / sample.length * 100).toFixed(3)) : null,
    tick_interval_ms: interval,
    tick_rate_per_second: interval && interval > 0 ? Number((1_000 / interval).toFixed(4)) : null,
    reconstructed_from_tick_batches: true,
  };
};

const trendLabel = (value: number | null) => value === null ? "UNAVAILABLE" : value > 0 ? "RISING" : value < 0 ? "FALLING" : "FLAT";
const sequenceClass = (sequence: string, direction: string) => {
  if (sequence.length < 5) return "INSUFFICIENT";
  const selected = direction === "EVEN" ? "E" : "O";
  const chosen = [...sequence].filter(x => x === selected).length / sequence.length;
  let changes = 0;
  for (let i = 1; i < sequence.length; i++) if (sequence[i] !== sequence[i - 1]) changes++;
  const alternation = changes / (sequence.length - 1);
  if (chosen >= 0.7) return "CONTINUATION";
  if (chosen <= 0.3) return "REVERSED";
  if (alternation >= 0.7) return "ALTERNATING";
  return "MIXED";
};

export default function StrategyBuilder({ client }: Props) {
  const [events, setEvents] = useState<ResearchEvent[]>([]);
  const [observations, setObservations] = useState<MarketObservation[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);
  const inFlight = useRef(false);

  const load = useCallback(async (quiet = false) => {
    if (inFlight.current) return;
    inFlight.current = true;
    if (quiet) setRefreshing(true); else setLoading(true);
    setError("");
    try {
      if (!client) throw new Error("Research database is not configured.");
      const readAll = async (rpcName: string) => {
        const rows: any[] = [];
        const pageSize = 1_000;
        for (let offset = 0; ; offset += pageSize) {
          const { data, error: rpcError } = await client.rpc(rpcName, { p_offset: offset, p_limit: pageSize });
          if (rpcError) throw rpcError;
          const page = (data ?? []) as any[];
          rows.push(...page);
          if (page.length < pageSize) break;
        }
        return rows;
      };
      const [eventRows, observationRows] = await Promise.all([
        readAll("get_shared_strategy_research_events"),
        readAll("get_shared_even_odd_market_observations"),
      ]);
      setEvents((eventRows as ResearchEvent[]).reverse());
      setObservations((observationRows as MarketObservation[]).reverse());
      setLastUpdated(new Date().toISOString());
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not load shared Even/Odd research.");
    } finally {
      setLoading(false);
      setRefreshing(false);
      inFlight.current = false;
    }
  }, [client]);

  useEffect(() => {
    void load();
    if (!client) return;
    const { data: { subscription } } = client.auth.onAuthStateChange((_event, session) => {
      if (session) void load(true);
    });
    return () => subscription.unsubscribe();
  }, [client, load]);

  const candidates = useMemo(() => {
    const byId = new Map<string, Candidate>();
    const signalToCandidate = new Map<string, string>();
    const sortedEvents = [...events].sort((a, b) => a.event_at.localeCompare(b.event_at));
    for (const event of sortedEvents) {
      const p = event.payload ?? {};
      if (event.event_type === "opportunity_detected" && p.strategy === "EVEN_ODD" && p.candidate_id) {
        byId.set(String(p.candidate_id), {
          id: String(p.candidate_id), sessionId: event.session_id, time: event.event_at,
          market: String(p.market_symbol ?? "—"), direction: String(p.direction ?? "—"),
          trigger: Number(p.trigger_count ?? 0), streak: Number(p.opposite_streak_length ?? 0), tickSequence: Number(p.tick_sequence ?? 0),
          snapshot: p.feature_snapshot ?? {}, signalContext: null, reason: "Awaiting bot evaluation",
          reasonCode: "pending", liveBranch: String(p.live_settings?.digit_contract ?? "UNKNOWN"),
          liveSide: String(p.live_settings?.contract_side ?? "UNKNOWN"),
          botSignal: null, simulated: "PENDING", outcomeDigit: null, outcomeSequence: null,
          life: [], operations: [], actualBuys: 0, settled: 0, wins: 0, losses: 0, profitByCurrency: {},
          sequenceBefore: String(p.parity_sequence_before_touch ?? ""), sequenceAfter: "", sequenceClass: "INSUFFICIENT",
          counterfactualQuotes: [],
        });
      }
    }
    for (const event of sortedEvents) {
      const p = event.payload ?? {};
      if (event.event_type === "signal_detected" && p.strategy === "EVEN_ODD" && p.signal_id && p.opportunity_candidate_id) {
        const candidateId = String(p.opportunity_candidate_id);
        if (byId.has(candidateId)) {
          signalToCandidate.set(String(p.signal_id), candidateId);
          const row = byId.get(candidateId)!;
          row.signalContext = contextOf(event);
          row.life.push(event);
        }
        continue;
      }
      if ((event.event_type === "opportunity_evaluated" || event.event_type === "opportunity_outcome") && p.candidate_id) {
        const row = byId.get(String(p.candidate_id));
        if (!row) continue;
        if (event.event_type === "opportunity_evaluated") {
          row.botSignal = Boolean(p.bot_signal_detected);
          row.reason = String(p.reason_detail ?? p.reason_title ?? p.reason_code ?? "No buy signal");
          row.reasonCode = String(p.reason_code ?? "unknown");
          row.liveBranch = String(p.live_digit_contract ?? row.liveBranch);
          row.liveSide = String(p.live_contract_side ?? row.liveSide);
        } else {
          row.simulated = String(p.outcome ?? "UNKNOWN");
          row.outcomeDigit = typeof p.outcome_digit === "number" ? p.outcome_digit : null;
          row.outcomeSequence = typeof p.outcome_tick_sequence === "number" ? p.outcome_tick_sequence : null;
        }
        row.life.push(event);
        continue;
      }
      const signalId = typeof p.signal_id === "string" ? p.signal_id : "";
      const candidateId = signalId ? signalToCandidate.get(signalId) : undefined;
      if (candidateId) {
        const row = byId.get(candidateId)!;
        row.life.push(event);
      }
    }

    const tickMap = new Map<string, Tick[]>();
    for (const observation of observations) {
      const batch = Array.isArray(observation.extra?.tick_batch) ? observation.extra.tick_batch as Tick[] : [];
      if (!tickMap.has(observation.session_id)) tickMap.set(observation.session_id, []);
      const sessionTicks = tickMap.get(observation.session_id)!;
      if (observation.extra?.initial_baseline === true && Array.isArray(observation.extra?.baseline_digits)) {
        const baseline = (observation.extra.baseline_digits as number[]).map((digit, index) => ({
          digit, observedAt: observation.observed_at, tick_sequence: index,
        }));
        sessionTicks.push(...baseline);
      }
      sessionTicks.push(...batch);
    }
    for (const [sessionId, ticks] of tickMap) {
      const unique = new Map<number, Tick>();
      ticks.forEach(tick => { if (typeof tick.tick_sequence === "number") unique.set(tick.tick_sequence, tick); });
      tickMap.set(sessionId, [...unique.values()].sort((a, b) => Number(a.tick_sequence) - Number(b.tick_sequence)));
    }

    for (const row of byId.values()) {
      const operations = new Map<string, Operation>();
      for (const event of row.life) {
        const operationId = typeof event.payload?.operation_id === "string" ? event.payload.operation_id : "";
        if (!operationId) continue;
        if (!operations.has(operationId)) operations.set(operationId, { id: operationId, events: [] });
        operations.get(operationId)!.events.push(event);
      }
      row.operations = [...operations.values()];
      for (const operation of row.operations) {
        const opEvents = operation.events;
        const ack = opEvents.find(event => event.event_type === "execution_buy_response_received" && !event.payload?.error);
        const confirmed = opEvents.find(event => event.event_type === "purchase_confirmed");
        const settledEvents = opEvents.filter(event => event.event_type === "contract_settled");
        const settled = settledEvents.length ? [settledEvents[settledEvents.length - 1]] : [];
        if (ack || confirmed) row.actualBuys += 1;
        for (const event of settled) {
          row.settled += 1;
          const profit = Number(event.payload?.profit_loss ?? 0);
          const currency = typeof event.payload?.currency === "string" ? event.payload.currency : "UNKNOWN";
          row.profitByCurrency[currency] = (row.profitByCurrency[currency] ?? 0) + (Number.isFinite(profit) ? profit : 0);
          if (profit > 0) row.wins += 1;
          if (profit < 0) row.losses += 1;
        }
      }
      const ticks = tickMap.get(row.sessionId) ?? [];
      row.life = row.life.map(event => {
        if (contextOf(event)) return event;
        const reconstructed = contextFromTicks(ticks, event.event_at, row.market);
        return reconstructed ? { ...event, payload: { ...event.payload, market_context: reconstructed } } : event;
      });
      row.signalContext = contextOf(row.life.find(event => event.event_type === "signal_detected")) ??
        contextFromTicks(ticks, row.time, row.market);
      if (row.actualBuys === 0 && liveEligible(row)) {
        for (const operation of row.operations) {
          const quoteEvent = operation.events.find(event => event.event_type === "execution_proposal_response_received");
          const proposalEvent = operation.events.find(event => event.event_type === "execution_proposal_request_sent");
          const terms = proposalEvent?.payload?.contract_terms ?? {};
          const duration = Number(terms.duration);
          const unit = String(terms.duration_unit ?? "");
          const askPrice = Number(quoteEvent?.payload?.ask_price);
          const payout = Number(quoteEvent?.payload?.payout);
          if (!quoteEvent || !Number.isFinite(askPrice) || askPrice <= 0 || !Number.isFinite(payout) || payout <= 0 || unit !== "t" || !Number.isInteger(duration) || duration < 1) continue;
          const intentEvent = operation.events.find(event => event.event_type === "execution_buy_request_sent") ?? quoteEvent;
          const intentAt = Date.parse(intentEvent.event_at);
          const entryTick = ticks.find(tick => Date.parse(String(tick.observedAt ?? "")) > intentAt);
          if (!entryTick || typeof entryTick.tick_sequence !== "number") continue;
          const settlementSequence = Number(entryTick.tick_sequence) + duration - 1;
          const settlementTick = ticks.find(tick => Number(tick.tick_sequence) >= settlementSequence);
          if (!settlementTick) continue;
          const digit = Number(settlementTick.digit);
          const outcome = parity(digit) === (row.direction === "EVEN" ? "E" : "O") ? "WIN" : "LOSS";
          const currency = String(terms.currency ?? quoteEvent.payload?.currency ?? "UNKNOWN");
          row.counterfactualQuotes.push({
            outcome,
            pnl: outcome === "WIN" ? payout - askPrice : -askPrice,
            currency,
            digit,
            askPrice,
            payout,
          });
        }
      }
      const after = ticks.filter(tick => Number(tick.tick_sequence) > Number(row.tickSequence) &&
        Number(tick.tick_sequence) <= Number(row.tickSequence) + 10).map(tick => parity(Number(tick.digit))).join("");
      row.sequenceAfter = after || (row.outcomeDigit === null ? "" : parity(row.outcomeDigit));
      row.sequenceClass = sequenceClass(row.sequenceAfter, row.direction);
    }
    return [...byId.values()].sort((a, b) => b.time.localeCompare(a.time));
  }, [events, observations]);

  const stats = useMemo(() => {
    const simulated = candidates.filter(row => row.simulated === "WIN" || row.simulated === "LOSS");
    const bought = candidates.filter(row => row.actualBuys > 0);
    const actualBuys = candidates.reduce((sum, row) => sum + row.actualBuys, 0);
    const settled = candidates.reduce((sum, row) => sum + row.settled, 0);
    const wins = candidates.reduce((sum, row) => sum + row.wins, 0);
    const losses = candidates.reduce((sum, row) => sum + row.losses, 0);
    const pnl: Record<string, number> = {};
    candidates.forEach(row => Object.entries(row.profitByCurrency).forEach(([currency, value]) => { pnl[currency] = (pnl[currency] ?? 0) + value; }));
    return { opportunities: candidates.length, simulated: simulated.length, simulatedWins: simulated.filter(row => row.simulated === "WIN").length,
      actualBuys, settled, wins, losses, boughtCandidates: bought.length, pnl,
      missed: candidates.filter(row => row.actualBuys === 0 && liveEligible(row)).length,
      inactive: candidates.filter(row => row.actualBuys === 0 && !liveEligible(row)).length,
      sequenceReady: candidates.filter(row => row.sequenceClass !== "INSUFFICIENT").length };
  }, [candidates]);

  const operations = useMemo(() => candidates.flatMap(row => row.operations.map(operation => ({ ...operation, candidate: row }))), [candidates]);

  const lifecycle = useMemo(() => {
    const stages = [
      ["Proposal queued", "execution_proposal_request_queued"],
      ["Proposal sent", "execution_proposal_request_sent"],
      ["Proposal acknowledged", "execution_proposal_response_received"],
      ["Proposal request failed", "execution_proposal_request_failed"],
      ["Buy queued", "execution_buy_request_queued"],
      ["Buy sent", "execution_buy_request_sent"],
      ["Buy acknowledged by Deriv", "execution_buy_response_received"],
      ["Purchase confirmed in TRICKER", "purchase_confirmed"],
      ["Buy request failed", "execution_buy_request_failed"],
      ["Contract settled", "contract_settled"],
      ["Acknowledged to settled", "ack_to_settle"],
    ] as const;
    return stages.map(([label, type]) => {
      const matching = operations.flatMap(op => {
        const matches = op.events.filter(event => event.event_type === type);
        return type === "purchase_confirmed" || type === "contract_settled" ? (matches.length ? [matches[matches.length - 1]] : []) : matches;
      });
      let latencies: number[] = [];
      if (type === "ack_to_settle") {
        latencies = operations.flatMap(op => {
          const ack = op.events.find(event => event.event_type === "execution_buy_response_received");
          const settled = op.events.find(event => event.event_type === "contract_settled");
          return ack && settled ? [Date.parse(settled.event_at) - Date.parse(ack.event_at)] : [];
        }).filter(value => Number.isFinite(value) && value >= 0);
      } else {
        latencies = matching.map(event => Number(event.payload?.latency_ms ?? (type === "execution_buy_request_sent" ? event.payload?.queue_wait_ms : null))).filter(value => Number.isFinite(value) && value >= 0);
      }
      return { label, count: type === "ack_to_settle" ? latencies.length : matching.length, averageLatency: avg(latencies), latencySamples: latencies.length };
    });
  }, [operations]);

  const phaseMetrics = useMemo(() => WINDOWS.map(size => {
    const phases = ["Signal", "Buy sent", "Buy acknowledged", "Purchase confirmed", "Settlement"];
    const byPhase = phases.map(phase => {
      const values: number[] = [];
      const opposite: number[] = [];
      const rates: number[] = [];
      const oppositeRates: number[] = [];
      const accelerations: number[] = [];
      const oppositeAccelerations: number[] = [];
      for (const op of operations) {
        const events = op.events;
        const candidate = op.candidate;
        let context: Record<string, any> | null = null;
        if (phase === "Signal") context = candidate.signalContext;
        else {
          const type = phase === "Buy sent" ? "execution_buy_request_sent" : phase === "Buy acknowledged" ? "execution_buy_response_received" : phase === "Purchase confirmed" ? "purchase_confirmed" : "contract_settled";
          const matches = events.filter(item => item.event_type === type);
          const event = type === "contract_settled" || type === "purchase_confirmed" ? matches[matches.length - 1] : matches[0];
          context = contextOf(event);
        }
        const w = contextWindow(context, size);
        if (!w) continue;
        const side = candidate.direction;
        const chosen = side === "EVEN" ? w.even_pct : w.odd_pct;
        const other = side === "EVEN" ? w.odd_pct : w.even_pct;
        const chosenRate = side === "EVEN" ? w.even_rate_pp_per_tick : w.odd_rate_pp_per_tick;
        const otherRate = side === "EVEN" ? w.odd_rate_pp_per_tick : w.even_rate_pp_per_tick;
        const chosenAcceleration = side === "EVEN" ? w.even_acceleration_pp_per_tick2 : w.odd_acceleration_pp_per_tick2;
        const otherAcceleration = side === "EVEN" ? w.odd_acceleration_pp_per_tick2 : w.even_acceleration_pp_per_tick2;
        if (typeof chosen === "number") values.push(chosen);
        if (typeof other === "number") opposite.push(other);
        if (typeof chosenRate === "number") rates.push(chosenRate);
        if (typeof otherRate === "number") oppositeRates.push(otherRate);
        if (typeof chosenAcceleration === "number") accelerations.push(chosenAcceleration);
        if (typeof otherAcceleration === "number") oppositeAccelerations.push(otherAcceleration);
      }
      return { phase, selected: avg(values), opposite: avg(opposite), selectedRate: avg(rates), oppositeRate: avg(oppositeRates),
        selectedAcceleration: avg(accelerations), oppositeAcceleration: avg(oppositeAccelerations), samples: values.length };
    });
    const signal = byPhase[0], ack = byPhase[2], settlement = byPhase[4];
    return { size, phases: byPhase,
      signalToAck: signal.selected !== null && ack.selected !== null ? ack.selected - signal.selected : null,
      signalToAckOpposite: signal.opposite !== null && ack.opposite !== null ? ack.opposite - signal.opposite : null,
      ackToSettlement: ack.selected !== null && settlement.selected !== null ? settlement.selected - ack.selected : null,
      ackToSettlementOpposite: ack.opposite !== null && settlement.opposite !== null ? settlement.opposite - ack.opposite : null };
  }), [operations]);

  const phaseIndicators = useMemo(() => {
    const phases = ["Signal", "Buy sent", "Buy acknowledged", "Purchase confirmed", "Settlement"];
    return phases.map(phase => {
      const contexts = operations.flatMap(op => {
        const eventType = phase === "Buy sent" ? "execution_buy_request_sent" : phase === "Buy acknowledged" ? "execution_buy_response_received" : phase === "Purchase confirmed" ? "purchase_confirmed" : phase === "Settlement" ? "contract_settled" : "signal_detected";
        const phaseEvents = phase === "Signal" ? op.candidate.life.filter(item => item.event_type === eventType) : op.events.filter(item => item.event_type === eventType);
        const event = phase === "Signal" ? phaseEvents[0] : phaseEvents[phaseEvents.length - 1];
        const context = contextOf(event);
        return context ? [context] : [];
      });
      const rates = contexts.map(context => Number(context.tick_rate_per_second)).filter(Number.isFinite);
      const concentration = contexts.map(context => Number(context.top_two_digit_share_pct)).filter(Number.isFinite);
      const snapshotAges = contexts.map(context => Number(context.snapshot_age_ms)).filter(Number.isFinite);
      const statuses = ["STRONG_SAME_SIDE", "CONFLICT", "MIXED", "UNKNOWN"].map(status => ({
        status,
        count: contexts.filter(context => String(context.green_blue?.status ?? "UNKNOWN") === status).length,
      }));
      const pairs = new Map<string, number>();
      contexts.forEach(context => {
        const green = context.green_blue?.green?.digit;
        const blue = context.green_blue?.blue?.digit;
        if (typeof green === "number" && typeof blue === "number") {
          const key = String(green) + " / " + String(blue);
          pairs.set(key, (pairs.get(key) ?? 0) + 1);
        }
      });
      const topPair = [...pairs.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "—";
      return { phase, samples: contexts.length, averageTickRate: avg(rates), averageTopTwoShare: avg(concentration), averageSnapshotAgeMs: avg(snapshotAges), statuses, topPair };
    });
  }, [operations]);

  const conditions = useMemo(() => {
    const groups = new Map<string, { trigger: number; pctBand: string; momentum: string; longMomentum: string; tickSpeed: string; sequence: string; greenBlue: string; samples: number; simWins: number; simLosses: number; actualWins: number; actualLosses: number; actualBuys: number; pnl: Record<string, number> }>();
    for (const row of candidates) {
      const w200 = row.snapshot?.windows?.["200"];
      const p200 = typeof w200?.selected_pct === "number" ? w200.selected_pct : null;
      const band = p200 === null ? "Unknown" : p200 < 45 ? "<45%" : p200 < 50 ? "45–49.9%" : p200 < 55 ? "50–54.9%" : p200 < 60 ? "55–59.9%" : "60%+";
      const rate = Number(row.snapshot?.windows?.["20"]?.rate_pp_per_tick);
      const momentum = !Number.isFinite(rate) ? "UNKNOWN" : rate > 0 ? "GAINING" : rate < 0 ? "FALLING" : "FLAT";
      const longRate = Number(row.snapshot?.windows?.["200"]?.rate_pp_per_tick);
      const longMomentum = !Number.isFinite(longRate) ? "UNKNOWN" : longRate > 0 ? "GAINING" : longRate < 0 ? "FALLING" : "FLAT";
      const speedValue = Number(row.snapshot?.tick_rate_per_second);
      const tickSpeed = !Number.isFinite(speedValue) ? "UNKNOWN" : speedValue < 0.8 ? "SLOW" : speedValue > 1.2 ? "FAST" : "NORMAL";
      const gb = String(row.snapshot?.green_blue?.status ?? "UNKNOWN");
      const key = [row.trigger, band, momentum, longMomentum, tickSpeed, row.sequenceClass, gb].join("|");
      const group = groups.get(key) ?? { trigger: row.trigger, pctBand: band, momentum, longMomentum, tickSpeed, sequence: row.sequenceClass, greenBlue: gb, samples: 0, simWins: 0, simLosses: 0, actualWins: 0, actualLosses: 0, actualBuys: 0, pnl: {} };
      group.samples += 1;
      if (row.simulated === "WIN") group.simWins += 1;
      if (row.simulated === "LOSS") group.simLosses += 1;
      group.actualWins += row.wins;
      group.actualLosses += row.losses;
      group.actualBuys += row.actualBuys;
      Object.entries(row.profitByCurrency).forEach(([currency, value]) => { group.pnl[currency] = (group.pnl[currency] ?? 0) + value; });
      groups.set(key, group);
    }
    return [...groups.values()].filter(group => group.simWins + group.simLosses >= 15)
      .map(group => ({ ...group, rate: group.simWins + group.simLosses ? group.simWins / (group.simWins + group.simLosses) : 0,
        lower: wilsonLower(group.simWins, group.simWins + group.simLosses) }))
      .sort((a, b) => b.lower - a.lower || b.samples - a.samples);
  }, [candidates]);

  const sequenceGroups = useMemo(() => {
    const types = ["CONTINUATION", "ALTERNATING", "REVERSED", "MIXED", "INSUFFICIENT"];
    return types.map(type => {
      const rows = candidates.filter(row => row.sequenceClass === type);
      return { type, candidates: rows.length, simulatedWins: rows.filter(row => row.simulated === "WIN").length,
        simulatedLosses: rows.filter(row => row.simulated === "LOSS").length,
        bought: rows.reduce((sum, row) => sum + row.actualBuys, 0),
        settled: rows.reduce((sum, row) => sum + row.settled, 0),
        wins: rows.reduce((sum, row) => sum + row.wins, 0),
        losses: rows.reduce((sum, row) => sum + row.losses, 0) };
    });
  }, [candidates]);

  const sequenceTransitions = useMemo(() => {
    const groups = new Map<string, { transition: string; candidates: number; simWins: number; simLosses: number; actualWins: number; actualLosses: number }>();
    for (const row of candidates) {
      const before = row.sequenceBefore.slice(-6);
      const after = row.sequenceAfter.slice(0, 6);
      if (before.length < 6 || after.length < 3) continue;
      const transition = before + " → " + after;
      const group = groups.get(transition) ?? { transition, candidates: 0, simWins: 0, simLosses: 0, actualWins: 0, actualLosses: 0 };
      group.candidates++;
      if (row.simulated === "WIN") group.simWins++;
      if (row.simulated === "LOSS") group.simLosses++;
      group.actualWins += row.wins;
      group.actualLosses += row.losses;
      groups.set(transition, group);
    }
    return [...groups.values()].sort((a, b) => b.candidates - a.candidates).slice(0, 15);
  }, [candidates]);

  const missed = useMemo(() => {
    const rows = candidates.filter(row => row.actualBuys === 0 && liveEligible(row));
    const byReason = new Map<string, { reason: string; count: number; pricedQuotes: number; quoteWins: number; quoteLosses: number; quotePnl: Record<string, number>; unpricedNextTickWins: number; unpricedNextTickLosses: number; continuation: number; alternating: number }>();
    for (const row of rows) {
      const key = row.reasonCode || "unknown";
      const item = byReason.get(key) ?? { reason: key, count: 0, pricedQuotes: 0, quoteWins: 0, quoteLosses: 0, quotePnl: {}, unpricedNextTickWins: 0, unpricedNextTickLosses: 0, continuation: 0, alternating: 0 };
      item.count++;
      if (row.counterfactualQuotes.length) {
        item.pricedQuotes += row.counterfactualQuotes.length;
        row.counterfactualQuotes.forEach(quote => {
          if (quote.outcome === "WIN") item.quoteWins++;
          if (quote.outcome === "LOSS") item.quoteLosses++;
          item.quotePnl[quote.currency] = (item.quotePnl[quote.currency] ?? 0) + quote.pnl;
        });
      } else {
        if (row.simulated === "WIN") item.unpricedNextTickWins++;
        if (row.simulated === "LOSS") item.unpricedNextTickLosses++;
      }
      if (row.sequenceClass === "CONTINUATION") item.continuation++;
      if (row.sequenceClass === "ALTERNATING") item.alternating++;
      byReason.set(key, item);
    }
    return [...byReason.values()].sort((a, b) => b.count - a.count);
  }, [candidates]);

  const lossSignals = useMemo(() => {
    const losing = candidates.filter(row => row.losses > 0);
    const checks = [
      { label: "Selected-side momentum falling at acknowledgement", test: (row: Candidate) => row.operations.some(op => { const c = contextOf(op.events.find(e => e.event_type === "execution_buy_response_received")); return (selectedRate(c, row.direction, 20) ?? 0) < 0; }) },
      { label: "Opposite-side momentum rising at acknowledgement", test: (row: Candidate) => row.operations.some(op => { const c = contextOf(op.events.find(e => e.event_type === "execution_buy_response_received")); const r = selectedRate(c, row.direction === "EVEN" ? "ODD" : "EVEN", 20); return (r ?? 0) > 0; }) },
      { label: "Sequence alternated after return touch", test: (row: Candidate) => row.sequenceClass === "ALTERNATING" },
      { label: "Green / Blue did not agree", test: (row: Candidate) => String(row.snapshot?.green_blue?.status ?? "") !== "STRONG_SAME_SIDE" },
      { label: "1,000-tick sample not ready", test: (row: Candidate) => !row.snapshot?.sample_ready_1000 },
    ];
    return checks.map(check => ({ label: check.label, count: losing.filter(check.test).length, total: losing.length }));
  }, [candidates]);

  const researchActions = useMemo(() => {
    const validatedSize = conditions.filter(group => group.simWins + group.simLosses >= 30);
    const strongest = validatedSize[0];
    const weakest = [...validatedSize].sort((a, b) => a.lower - b.lower)[0];
    const commonLossWarning = [...lossSignals].filter(item => item.count > 0).sort((a, b) => b.count - a.count)[0];
    const missedReason = missed[0];
    const describe = (group: typeof conditions[number]) => "Trigger " + group.trigger + " · 200T " + group.pctBand +
      " · 20T " + group.momentum + " · 200T " + group.longMomentum + " · " + group.tickSpeed +
      " · " + group.sequence + " · Green/Blue " + group.greenBlue;
    return [
      strongest
        ? { title: "Strongest observed combination · forward-test candidate", detail: describe(strongest) + ". " +
            (strongest.simWins + strongest.simLosses) + " completed next-tick samples; " +
            pct(strongest.simWins, strongest.simWins + strongest.simLosses) + " hit rate; actual contracts " +
            strongest.actualWins + "W / " + strongest.actualLosses + "L; P/L " + money(strongest.pnl) +
            ". Validate on later unseen sessions before considering a strategy adjustment." }
        : { title: "No reliable winning range established yet", detail: "No condition combination has 30 completed next-tick samples. Collect more Even/Odd observations before selecting a preferred range." },
      weakest
        ? { title: "Weakest adequately sampled combination · investigate", detail: describe(weakest) + ". " +
            (weakest.simWins + weakest.simLosses) + " completed samples; " +
            pct(weakest.simWins, weakest.simWins + weakest.simLosses) + " next-tick hit rate. Check whether its market conditions or sequence behaviour explain the weakness; do not automatically block it." }
        : { title: "Losing range not established", detail: "More completed samples are needed before identifying a consistently weak condition combination." },
      commonLossWarning
        ? { title: "Most frequent warning associated with losses", detail: commonLossWarning.label + " appeared in " +
            commonLossWarning.count + " of " + commonLossWarning.total + " candidates with actual losses. This is an association to investigate, not proof of causation." }
        : { title: "Loss explanation coverage", detail: "No linked actual losses are available for this analysis yet." },
      missedReason
        ? { title: "Most common eligible missed reason", detail: missedReason.reason.replace(/_/g, " ") + " affected " +
            missedReason.count + " eligible Even/Odd candidates. " + missedReason.pricedQuotes +
            " had recorded quotes, with " + missedReason.quoteWins + " quote-based wins and " + missedReason.quoteLosses +
            " losses; hypothetical net P/L " + money(missedReason.quotePnl) + ". Unpriced next-tick observations: " +
            missedReason.unpricedNextTickWins + " wins / " + missedReason.unpricedNextTickLosses +
            " losses. Compare these results with request latency before relaxing any rejection." }
        : { title: "Missed-entry adjustment", detail: "No eligible missed Even/Odd opportunities are currently classified." },
    ];
  }, [conditions, lossSignals, missed]);

  return <section className="strategy-lab">
    <div className="strategy-hero">
      <div><span className="strategy-eyebrow">TRICKER / EVEN–ODD RESEARCH</span><h1>Strategy Builder</h1><p>Investigate every Even/Odd opportunity, purchase acknowledgement, market change and settlement using pooled research.</p></div>
      <button className="strategy-refresh" onClick={() => void load(true)} disabled={loading || refreshing}>{refreshing ? "Refreshing…" : "↻ Refresh data"}</button>
    </div>
    <div className="strategy-data-note"><strong>Even/Odd only · Shared research</strong><span>Combines de-identified Even/Odd research from all TRICKER users. Raw tick sequences are used for analysis; individual contract records are not displayed. Research recommendations never change live settings or place trades.</span><small>{error ? "Database error · " + error : lastUpdated ? "Updated " + new Date(lastUpdated).toLocaleTimeString() : "Loading research…"}</small></div>
    {error && <div className="strategy-error">{error}</div>}
    <div className="strategy-kpis">
      <article><span>EVEN/ODD OPPORTUNITIES</span><b>{loading ? "—" : stats.opportunities.toLocaleString()}</b><small>Observed return touches · 2 / 3 / 4</small></article>
      <article><span>BUY ACKNOWLEDGEMENTS</span><b>{loading ? "—" : stats.actualBuys.toLocaleString()}</b><small>{stats.boughtCandidates.toLocaleString()} opportunities purchased</small></article>
      <article><span>SETTLED CONTRACTS</span><b>{loading ? "—" : stats.settled.toLocaleString()}</b><small>{stats.wins} wins · {stats.losses} losses · {pct(stats.wins, stats.settled)}</small></article>
      <article><span>ACTUAL NET P/L</span><b className="muted">{loading ? "—" : money(stats.pnl)}</b><small>Only linked, settled contracts</small></article>
    </div>

    <div className="strategy-section-head"><div><span>01 · PURCHASE LIFECYCLE</span><h2>When each execution stage happened</h2></div><small>Counts and request latency from recorded timestamps</small></div>
    <div className="strategy-lifecycle-grid">
      {lifecycle.map(stage => <article key={stage.label}><span>{stage.label}</span><b>{loading ? "—" : stage.count.toLocaleString()}</b><small>{stage.averageLatency === null ? "Latency unavailable" : (stage.label === "Buy sent" ? "Avg queue wait " : stage.label === "Acknowledged to settled" ? "Avg contract duration " : "Avg response ") + n(stage.averageLatency, 0) + " ms · " + stage.latencySamples + " samples"}</small></article>)}
    </div>
    <p className="strategy-footnote">A buy request sent is not a purchase. A successful buy response is Deriv's acknowledgement. Settlement is recorded separately. Request, acknowledgement and settlement timestamps are kept distinct.</p>

    <div className="strategy-section-head"><div><span>02 · MARKET AT EACH STAGE</span><h2>Was EVEN or ODD gaining when the purchase moved through the lifecycle?</h2></div><small>Selected side is the purchased direction; changes are percentage points</small></div>
    <div className="strategy-table-wrap"><table className="strategy-table strategy-wide"><thead><tr><th>Window</th><th>Stage</th><th>Selected side avg %</th><th>Opposite side avg %</th><th>Selected rate pp/tick</th><th>Opposite rate pp/tick</th><th>Selected acceleration pp/tick²</th><th>Opposite acceleration pp/tick²</th><th>Samples</th></tr></thead><tbody>
      {phaseMetrics.flatMap(metric => metric.phases.map(phase => <tr key={metric.size + phase.phase}><td>{metric.size.toLocaleString()} ticks</td><td>{phase.phase}</td><td>{n(phase.selected, 2)}%</td><td>{n(phase.opposite, 2)}%</td><td className={phase.selectedRate !== null && phase.selectedRate > 0 ? "positive" : phase.selectedRate !== null && phase.selectedRate < 0 ? "negative" : ""}>{trendLabel(phase.selectedRate)} · {n(phase.selectedRate, 4)}</td><td className={phase.oppositeRate !== null && phase.oppositeRate > 0 ? "positive" : phase.oppositeRate !== null && phase.oppositeRate < 0 ? "negative" : ""}>{trendLabel(phase.oppositeRate)} · {n(phase.oppositeRate, 4)}</td><td>{n(phase.selectedAcceleration, 5)}</td><td>{n(phase.oppositeAcceleration, 5)}</td><td>{phase.samples}</td></tr>))}
    </tbody></table></div>
    <div className="strategy-table-wrap"><table className="strategy-table"><thead><tr><th>Lifecycle stage</th><th>Context snapshots</th><th>Average tick speed / sec</th><th>Average top-two digit concentration</th><th>Average snapshot age</th><th>Most common Green / Blue pair</th><th>Green / Blue status counts</th></tr></thead><tbody>
      {phaseIndicators.map(item => <tr key={item.phase}><td>{item.phase}</td><td>{item.samples}</td><td>{n(item.averageTickRate, 3)}</td><td>{n(item.averageTopTwoShare, 1)}%</td><td>{n(item.averageSnapshotAgeMs, 0)} ms</td><td>{item.topPair}</td><td>{item.statuses.filter(status => status.count > 0).map(status => status.status + " " + status.count).join(" · ") || "—"}</td></tr>)}
    </tbody></table></div>
    <div className="strategy-delta-strip">
      {phaseMetrics.filter(metric => [20, 50, 200, 1_000].includes(metric.size)).map(metric => <article key={metric.size}><span>{metric.size.toLocaleString()}-tick window · percentage-point movement</span>
        <b>Selected signal → ack: {metric.signalToAck === null ? "—" : (metric.signalToAck > 0 ? "+" : "") + n(metric.signalToAck) + " pp"}</b>
        <small>Opposite signal → ack: {metric.signalToAckOpposite === null ? "—" : (metric.signalToAckOpposite > 0 ? "+" : "") + n(metric.signalToAckOpposite) + " pp"}</small>
        <b>Selected ack → settlement: {metric.ackToSettlement === null ? "—" : (metric.ackToSettlement > 0 ? "+" : "") + n(metric.ackToSettlement) + " pp"}</b>
        <small>Opposite ack → settlement: {metric.ackToSettlementOpposite === null ? "—" : (metric.ackToSettlementOpposite > 0 ? "+" : "") + n(metric.ackToSettlementOpposite) + " pp"}</small>
      </article>)}
    </div>

    <div className="strategy-section-head"><div><span>03 · SEQUENCE INVESTIGATION</span><h2>Did parity follow through, alternate or reverse after the return touch?</h2></div><small>Uses the stored ordered tick batches after each candidate</small></div>
    <div className="strategy-sequence-grid">
      {sequenceGroups.map(group => <article key={group.type}><span>{group.type}</span><b>{group.candidates.toLocaleString()}</b><small>Simulated {group.simulatedWins}W / {group.simulatedLosses}L · Actual {group.wins}W / {group.losses}L from {group.settled} settled</small></article>)}
    </div>
    <div className="strategy-table-wrap"><table className="strategy-table"><thead><tr><th>Last six parity results at return touch → next recorded results</th><th>Samples</th><th>Simulated W/L</th><th>Actual W/L</th></tr></thead><tbody>
      {sequenceTransitions.map(group => <tr key={group.transition}><td>{group.transition}</td><td>{group.candidates}</td><td>{group.simWins} / {group.simLosses}</td><td>{group.actualWins} / {group.actualLosses}</td></tr>)}
      {!sequenceTransitions.length && <tr><td colSpan={4} className="strategy-empty">Sequence transition samples are not available yet.</td></tr>}
    </tbody></table></div>
    <p className="strategy-footnote">Sequence labels use the first ten recorded market ticks after a return touch: continuation means at least 70% match the selected side; reversal means at least 70% match the opposite side; alternating means at least 70% of adjacent digits switch parity. These are descriptive labels, not entry rules.</p>

    <div className="strategy-section-head"><div><span>04 · WINNING RANGES & COMBINATIONS</span><h2>Which conditions appear together in stronger samples?</h2></div><small>Exploratory condition groups · minimum 15 candidates</small></div>
    <div className="strategy-table-wrap"><table className="strategy-table strategy-wide"><thead><tr><th>Trigger</th><th>200T selected-side range</th><th>20T momentum</th><th>200T momentum</th><th>Tick speed</th><th>Sequence after touch</th><th>Green / Blue</th><th>Samples</th><th>Next-tick W/L</th><th>Win rate</th><th>95% lower bound</th><th>Actual contract W/L</th><th>Actual P/L</th></tr></thead><tbody>
      {conditions.slice(0, 25).map(group => <tr key={[group.trigger,group.pctBand,group.momentum,group.longMomentum,group.tickSpeed,group.sequence,group.greenBlue].join("|")}><td>{group.trigger}</td><td>{group.pctBand}</td><td>{group.momentum}</td><td>{group.longMomentum}</td><td>{group.tickSpeed}</td><td>{group.sequence}</td><td>{group.greenBlue}</td><td>{group.samples}</td><td>{group.simWins} / {group.simLosses}</td><td>{pct(group.simWins, group.simWins + group.simLosses)}</td><td>{(group.lower * 100).toFixed(1)}%</td><td>{group.actualWins} / {group.actualLosses}</td><td>{money(group.pnl)}</td></tr>)}
      {!conditions.length && <tr><td colSpan={13} className="strategy-empty">Not enough completed samples in these condition combinations yet. Continue collecting normal Run observations.</td></tr>}
    </tbody></table></div>

    <div className="strategy-section-head"><div><span>05 · RESEARCH CONCLUSIONS</span><h2>What should be tested, investigated or left unchanged?</h2></div><small>Research recommendations only · no automatic live changes</small></div>
    <div className="strategy-recommendation-grid">
      {researchActions.map(item => <article key={item.title}><b>{item.title}</b><span>{item.detail}</span></article>)}
    </div>

    <div className="strategy-section-head"><div><span>06 · LOSS INVESTIGATION</span><h2>What warning conditions were present in losing purchases?</h2></div><small>Counts may overlap; a factor is not proof of causation</small></div>
    <div className="strategy-insight-grid">
      {lossSignals.map(item => <article key={item.label}><b>{item.count} / {item.total}</b><span>{item.label}</span></article>)}
    </div>

    <div className="strategy-section-head"><div><span>07 · MISSED OPPORTUNITIES</span><h2>What happened when the bot did not buy?</h2></div><small>Counterfactual next-tick evidence only</small></div>
    <div className="strategy-table-wrap"><table className="strategy-table"><thead><tr><th>Bot decision reason</th><th>Missed candidates</th><th>Priced quote contracts</th><th>Quote-based W/L</th><th>Hypothetical net P/L</th><th>Unpriced next-tick W/L</th><th>Continuation</th><th>Alternating</th></tr></thead><tbody>
      {missed.map(item => <tr key={item.reason}><td>{item.reason.replace(/_/g," ")}</td><td>{item.count}</td><td>{item.pricedQuotes}</td><td>{item.quoteWins} / {item.quoteLosses}</td><td>{money(item.quotePnl)}</td><td>{item.unpricedNextTickWins} / {item.unpricedNextTickLosses}</td><td>{item.continuation}</td><td>{item.alternating}</td></tr>)}
      {!missed.length && <tr><td colSpan={6} className="strategy-empty">No missed candidates recorded.</td></tr>}
    </tbody></table></div>
    <p className="strategy-footnote">Recorded Even/Odd proposal requests in the audited dataset use a 1-tick contract (duration 1, unit t). When an eligible missed candidate has a real proposal quote, the research uses its recorded ask price, payout, duration, and the first recorded tick after the intended buy-request time (or proposal response if no buy request was sent) to calculate a quote-based one-tick counterfactual. This is not an executed fill and does not include slippage or guarantee the request would have been accepted. Candidates without a quote are shown separately as unpriced next-tick observations; they are not assigned hypothetical profit.</p>

    <div className="strategy-section-head"><div><span>08 · RESEARCH COVERAGE</span><h2>How much evidence supports these explanations?</h2></div></div>
    <div className="strategy-coverage-grid">
      <article><span>Relevant tick batches loaded</span><b>{observations.length.toLocaleString()}</b></article>
      <article><span>Candidate sequences available</span><b>{stats.sequenceReady.toLocaleString()} / {stats.opportunities.toLocaleString()}</b></article>
      <article><span>Eligible missed opportunities</span><b>{stats.missed.toLocaleString()}</b></article>
      <article><span>Inactive / unknown branch or side</span><b>{stats.inactive.toLocaleString()}</b></article>
      <article><span>Lifecycle operations linked</span><b>{operations.length.toLocaleString()}</b></article>
    </div>
    <p className="strategy-footnote">Research is pooled and de-identified across users. Trigger-2/3/4 candidates can overlap at the same return touch, so their samples are not independent. Wilson bounds are descriptive only; condition groups are exploratory and must be validated on later unseen sessions before any live strategy adjustment. Actual profit/loss is separate from one-next-tick simulated outcomes and grouped by currency. Missing historical lifecycle snapshots are not reconstructed as if they had been recorded.</p>
  </section>;
}
