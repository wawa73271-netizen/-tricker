import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";

type ResearchEvent = { event_type: string; event_at: string; session_id: string; payload: Record<string, any> };
type LifecycleSnapshot = {
  stage: string; evenPct20: number | null; oddPct20: number | null;
  evenRate20: number | null; oddRate20: number | null;
  evenChange20: number | null; oddChange20: number | null;
  tickRatePerSecond: number | null; tickSampleSize: number | null; greenBlueStatus: string;
};
type CandidateRow = {
  id: string; time: string; market: string; strategy: string; direction: string; trigger: number; clusterId: string;
  streak: number; simulated: string; actualBuys: number; actualSettled: number; actualWins: number; actualLosses: number;
  actualProfit: number; actualProfitByCurrency: Record<string, number>; reason: string; reasonCode: string; botSignal: boolean | null; liveBranch: string; momentum: string; momentumRate: number | null; selectedPct20: number | null; selectedPct200: number | null;
  acceleration: number | null; tickIntervalMs: number | null; trend: string; greenBlue: string; sampleReady: boolean;
  opportunityEvenPct20: number | null; opportunityOddPct20: number | null;
  proposalRequests: number; proposalResponses: number; proposalFailures: number;
  buyRequests: number; buyFailures: number;
  proposalLatencyMs: number[]; buyLatencyMs: number[];
  ackEvenPct20: number[]; ackOddPct20: number[]; ackEvenRate20: number[]; ackOddRate20: number[];
  settlementEvenPct20: number[]; settlementOddPct20: number[]; settlementEvenChange20: number[]; settlementOddChange20: number[];
  contractTickSnapshots: number; lifecycleSnapshots: LifecycleSnapshot[];
};
type Props = { client: SupabaseClient | null; initialError?: string };

// Keep the shared research history across Strategy Builder unmounts/tab switches.
// It is refreshed only on the user's explicit Refresh data action.
let sharedResearchEvents: ResearchEvent[] | null = null;
let sharedResearchLastUpdated: string | null = null;
let sharedResearchLoad: Promise<ResearchEvent[]> | null = null;

const pct = (wins: number, total: number) => total ? (wins / total * 100).toFixed(1) + "%" : "—";
const num = (value: unknown, digits = 2) => typeof value === "number" && Number.isFinite(value) ? value.toFixed(digits) : "—";
const moneySummary = (values: Record<string, number>) => Object.entries(values)
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([currency, amount]) => currency + " " + (amount >= 0 ? "+" : "") + num(amount))
  .join(" · ") || "—";
const mergeMoney = (target: Record<string, number>, source: Record<string, number>) => {
  for (const [currency, amount] of Object.entries(source)) target[currency] = (target[currency] ?? 0) + amount;
};
const researchErrorMessage = (caught: unknown) => {
  if (caught instanceof Error) return caught.message;
  if (caught && typeof caught === "object" && "message" in caught) {
    return String((caught as { message: unknown }).message);
  }
  return typeof caught === "string" && caught ? caught : "Could not load research records.";
};

const wilsonLower = (wins: number, total: number) => {
  if (!total) return 0;
  const z = 1.96, p = wins / total, z2 = z * z;
  return (p + z2 / (2 * total) - z * Math.sqrt((p * (1 - p) + z2 / (4 * total)) / total)) / (1 + z2 / total);
};

export default function StrategyBuilder({ client, initialError = "" }: Props) {
  const [events, setEvents] = useState<ResearchEvent[]>(() => sharedResearchEvents ?? []);
  const [loading, setLoading] = useState(() => sharedResearchEvents === null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(initialError);
  const [lastUpdated, setLastUpdated] = useState<string | null>(() => sharedResearchLastUpdated);

  const load = useCallback(async (force = false) => {
    if (!force && sharedResearchEvents) {
      setEvents(sharedResearchEvents);
      setLastUpdated(sharedResearchLastUpdated);
      setError("");
      setLoading(false);
      return;
    }
    if (sharedResearchLoad) {
      if (force) setRefreshing(true); else setLoading(true);
      try {
        const loaded = await sharedResearchLoad;
        setEvents(loaded);
        setLastUpdated(sharedResearchLastUpdated);
        setError("");
      } catch (caught) {
        setError(researchErrorMessage(caught));
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
      return;
    }

    if (!client) {
      setError(initialError || "Research database is not configured.");
      setLoading(false);
      return;
    }

    if (force) setRefreshing(true); else setLoading(true);
    setError("");
    const request = (async () => {
      const collected: ResearchEvent[] = [];
      const pageSize = 1_000;
      for (let offset = 0; ; offset += pageSize) {
        const { data, error: queryError } = await client.rpc("get_shared_strategy_research_events", {
          p_offset: offset,
          p_limit: pageSize,
        });
        if (queryError) throw queryError;
        const page = (data ?? []) as ResearchEvent[];
        collected.push(...page);
        if (page.length < pageSize) break;
      }
      return collected.reverse();
    })();
    sharedResearchLoad = request;
    try {
      const loaded = await request;
      sharedResearchEvents = loaded;
      sharedResearchLastUpdated = new Date().toISOString();
      setEvents(loaded);
      setLastUpdated(sharedResearchLastUpdated);
    } catch (caught) {
      setError(researchErrorMessage(caught));
    } finally {
      if (sharedResearchLoad === request) sharedResearchLoad = null;
      setLoading(false);
      setRefreshing(false);
    }
  }, [client, initialError]);

  useEffect(() => {
    // The shared history is cached for this app session. Switching tabs does not
    // download it again; the explicit Refresh data button is the only reload.
    void load(false);
  }, [load]);

  const candidates = useMemo(() => {
    const byId = new Map<string, CandidateRow>();
    const signalToCandidate = new Map<string, string>();
    const operationToCandidate = new Map<string, string>();

    const priority: Record<string, number> = {
      opportunity_detected: 0, opportunity_evaluated: 1, opportunity_outcome: 2,
      signal_detected: 3, execution_proposal_request_sent: 4, execution_proposal_response_received: 5,
      execution_buy_request_sent: 6, execution_buy_response_received: 7,
      execution_proposal_request_failed: 8, execution_buy_request_failed: 9,
      contract_active: 10, contract_settled: 11,
    };
    const orderedEvents = [...events].sort((a, b) => a.event_at.localeCompare(b.event_at) ||
      (priority[a.event_type] ?? 99) - (priority[b.event_type] ?? 99));
    for (const event of orderedEvents) {
      const p = event.payload ?? {};
      if (event.event_type === "opportunity_detected" && p.strategy === "EVEN_ODD" && p.candidate_id) {
        const snapshot = p.feature_snapshot ?? {};
        const w20 = snapshot.windows?.["20"] ?? {};
        const w200 = snapshot.windows?.["200"] ?? {};
        const rate = Number(w20.rate_pp_per_tick);
        const momentum = !Number.isFinite(rate) ? "UNAVAILABLE" : rate > 0.00001 ? "RISING" : rate < -0.00001 ? "FALLING" : "FLAT";
        const trend = Number(w200.selected_pct);
        byId.set(String(p.candidate_id), {
          id: String(p.candidate_id), time: event.event_at, market: String(p.market_symbol ?? "—"),
          strategy: String(p.strategy ?? "—"), direction: String(p.direction ?? "—"), trigger: Number(p.trigger_count ?? 0),
          clusterId: [event.session_id,String(p.tick_sequence ?? "—"),String(p.direction ?? "—")].join(":"),
          streak: Number(p.opposite_streak_length ?? 0), simulated: "PENDING", actualBuys: 0, actualSettled: 0,
          actualWins: 0, actualLosses: 0, actualProfit: 0, actualProfitByCurrency: {}, reason: "Awaiting bot evaluation", reasonCode: "pending", botSignal: null, liveBranch: String(p.live_settings?.digit_contract ?? "—"),
          momentum, momentumRate: typeof w20.rate_pp_per_tick === "number" ? w20.rate_pp_per_tick : null,
          selectedPct20: Number(w20.sample_size ?? 0) >= 20 && typeof w20.selected_pct === "number" ? w20.selected_pct : null,
          selectedPct200: Number(w200.sample_size ?? 0) >= 200 && typeof w200.selected_pct === "number" ? w200.selected_pct : null,
          acceleration: typeof w20.acceleration_pp_per_tick2 === "number" ? w20.acceleration_pp_per_tick2 : null,
          tickIntervalMs: typeof snapshot.tick_interval_ms === "number" ? snapshot.tick_interval_ms : null,
          trend: Number.isFinite(trend) ? trend >= 50 ? "200T TARGET LEADING" : "200T TARGET TRAILING" : "200T COLLECTING",
          greenBlue: String(snapshot.green_blue?.status ?? "—"), sampleReady: Boolean(snapshot.sample_ready_1000),
          opportunityEvenPct20: p.direction === "EVEN" ? (typeof w20.selected_pct === "number" ? w20.selected_pct : null) : (typeof w20.opposite_pct === "number" ? w20.opposite_pct : null),
          opportunityOddPct20: p.direction === "ODD" ? (typeof w20.selected_pct === "number" ? w20.selected_pct : null) : (typeof w20.opposite_pct === "number" ? w20.opposite_pct : null),
          proposalRequests: 0, proposalResponses: 0, proposalFailures: 0,
          buyRequests: 0, buyFailures: 0,
          proposalLatencyMs: [], buyLatencyMs: [], ackEvenPct20: [], ackOddPct20: [], ackEvenRate20: [], ackOddRate20: [],
          settlementEvenPct20: [], settlementOddPct20: [], settlementEvenChange20: [], settlementOddChange20: [],
          contractTickSnapshots: 0,
          lifecycleSnapshots: [{
            stage: "Opportunity detected",
            evenPct20: p.direction === "EVEN" ? (typeof w20.selected_pct === "number" ? w20.selected_pct : null) : (typeof w20.opposite_pct === "number" ? w20.opposite_pct : null),
            oddPct20: p.direction === "ODD" ? (typeof w20.selected_pct === "number" ? w20.selected_pct : null) : (typeof w20.opposite_pct === "number" ? w20.opposite_pct : null),
            evenRate20: p.direction === "EVEN" && typeof w20.rate_pp_per_tick === "number" ? w20.rate_pp_per_tick : p.direction === "ODD" && typeof w20.rate_pp_per_tick === "number" ? -w20.rate_pp_per_tick : null,
            oddRate20: p.direction === "ODD" && typeof w20.rate_pp_per_tick === "number" ? w20.rate_pp_per_tick : p.direction === "EVEN" && typeof w20.rate_pp_per_tick === "number" ? -w20.rate_pp_per_tick : null,
            evenChange20: null, oddChange20: null,
            tickRatePerSecond: typeof snapshot.tick_rate_per_second === "number" ? snapshot.tick_rate_per_second : null,
            tickSampleSize: Number(p.feature_snapshot?.captured_tick_count ?? 0),
            greenBlueStatus: String(snapshot.green_blue?.status ?? "—"),
          }],
        });
      } else if (event.event_type === "opportunity_evaluated" && p.candidate_id) {
        const row = byId.get(String(p.candidate_id));
        if (row && p.research_stage === "proposal_response_received") {
          const timing = p.lifecycle_timing ?? {};
          const proposalLatency = Number(p.proposal_latency_ms ?? timing.proposal_latency_ms);
          if (Number.isFinite(proposalLatency) && proposalLatency >= 0) row.proposalLatencyMs.push(proposalLatency);
          const stageDefinitions = [
            ["Proposal requested", timing.proposal_sent_snapshot],
            ["Proposal received", p.market_snapshot],
          ] as const;
          for (const [stage, stageSnapshot] of stageDefinitions) {
            const stageW20 = stageSnapshot && typeof stageSnapshot === "object" ? (stageSnapshot as any).windows?.["20"] ?? {} : {};
            if (stageSnapshot && typeof stageSnapshot === "object") row.lifecycleSnapshots.push({
              stage,
              evenPct20: typeof stageW20.even_pct === "number" ? stageW20.even_pct : null,
              oddPct20: typeof stageW20.odd_pct === "number" ? stageW20.odd_pct : null,
              evenRate20: typeof stageW20.even_rate_pp_per_tick === "number" ? stageW20.even_rate_pp_per_tick : null,
              oddRate20: typeof stageW20.odd_rate_pp_per_tick === "number" ? stageW20.odd_rate_pp_per_tick : null,
              evenChange20: typeof stageW20.even_change_pp === "number" ? stageW20.even_change_pp : null,
              oddChange20: typeof stageW20.odd_change_pp === "number" ? stageW20.odd_change_pp : null,
              tickRatePerSecond: typeof (stageSnapshot as any).tick_rate_per_second === "number" ? (stageSnapshot as any).tick_rate_per_second : null,
              tickSampleSize: typeof (stageSnapshot as any).sample_size === "number" ? (stageSnapshot as any).sample_size : null,
              greenBlueStatus: String((stageSnapshot as any).green_blue?.status ?? "—"),
            });
          }
        } else if (row) {
          row.botSignal = Boolean(p.bot_signal_detected);
          row.reasonCode = String(p.reason_code ?? "unknown");
          row.liveBranch = String(p.live_digit_contract ?? row.liveBranch);
          row.reason = String(p.reason_detail ?? p.reason_title ?? p.reason_code ?? (p.bot_signal_detected ? "Signal detected" : "No buy signal"));
        }
      } else if (event.event_type === "opportunity_outcome" && p.candidate_id) {
        const row = byId.get(String(p.candidate_id));
        if (row) row.simulated = String(p.outcome ?? "UNKNOWN");
      } else if (event.event_type === "signal_detected" && p.signal_id && p.opportunity_candidate_id) {
        signalToCandidate.set(String(p.signal_id), String(p.opportunity_candidate_id));
      } else if ([
        "execution_proposal_request_sent", "execution_proposal_response_received",
        "execution_proposal_request_failed", "execution_buy_request_sent", "execution_buy_request_failed",
      ].includes(event.event_type)) {
        const candidateId = p.candidate_id ? String(p.candidate_id) : p.signal_id ? signalToCandidate.get(String(p.signal_id)) : undefined;
        const row = candidateId ? byId.get(candidateId) : undefined;
        if (row) {
          if (event.event_type === "execution_proposal_request_sent") row.proposalRequests += 1;
          else if (event.event_type === "execution_proposal_response_received") row.proposalResponses += 1;
          else if (event.event_type === "execution_proposal_request_failed") row.proposalFailures += 1;
          else if (event.event_type === "execution_buy_request_sent") row.buyRequests += 1;
          else if (event.event_type === "execution_buy_request_failed") row.buyFailures += 1;
          if (event.event_type === "execution_proposal_request_failed" || event.event_type === "execution_buy_request_failed") {
            row.reasonCode = event.event_type;
            row.reason = String(p.error ?? "Deriv request failed");
          }
        }
      } else if (event.event_type === "execution_buy_response_received" && p.signal_id && p.operation_id) {
        const candidateId = p.candidate_id ? String(p.candidate_id) : signalToCandidate.get(String(p.signal_id));
        if (candidateId) {
          operationToCandidate.set(String(p.operation_id), candidateId);
          const row = byId.get(candidateId);
          if (row) {
            row.actualBuys += 1;
            const timing = p.lifecycle_timing ?? {};
            const buyLatency = Number(timing.buy_latency_ms ?? p.latency_ms);
            if (Number.isFinite(buyLatency) && buyLatency >= 0) row.buyLatencyMs.push(buyLatency);
            const stageDefinitions = [
              ["Buy request sent", timing.buy_sent_snapshot, timing.buy_sent_at],
              ["Buy acknowledged", timing.buy_acknowledged_snapshot, timing.buy_acknowledged_at],
            ] as const;
            for (const [stage, snapshot] of stageDefinitions) {
              const stageW20 = snapshot && typeof snapshot === "object" ? (snapshot as any).windows?.["20"] ?? {} : {};
              if (snapshot && typeof snapshot === "object") row.lifecycleSnapshots.push({
                stage,
                evenPct20: typeof stageW20.even_pct === "number" ? stageW20.even_pct : null,
                oddPct20: typeof stageW20.odd_pct === "number" ? stageW20.odd_pct : null,
                evenRate20: typeof stageW20.even_rate_pp_per_tick === "number" ? stageW20.even_rate_pp_per_tick : null,
                oddRate20: typeof stageW20.odd_rate_pp_per_tick === "number" ? stageW20.odd_rate_pp_per_tick : null,
                evenChange20: typeof stageW20.even_change_pp === "number" ? stageW20.even_change_pp : null,
                oddChange20: typeof stageW20.odd_change_pp === "number" ? stageW20.odd_change_pp : null,
                tickRatePerSecond: typeof (snapshot as any).tick_rate_per_second === "number" ? (snapshot as any).tick_rate_per_second : null,
                tickSampleSize: typeof (snapshot as any).sample_size === "number" ? (snapshot as any).sample_size : null,
                greenBlueStatus: String((snapshot as any).green_blue?.status ?? "—"),
              });
            }
            const w20 = p.market_snapshot?.windows?.["20"] ?? {};
            if (typeof w20.even_pct === "number") row.ackEvenPct20.push(w20.even_pct);
            if (typeof w20.odd_pct === "number") row.ackOddPct20.push(w20.odd_pct);
            if (typeof w20.even_rate_pp_per_tick === "number") row.ackEvenRate20.push(w20.even_rate_pp_per_tick);
            if (typeof w20.odd_rate_pp_per_tick === "number") row.ackOddRate20.push(w20.odd_rate_pp_per_tick);
          }
        }
      } else if ((event.event_type === "execution_proposal_request_failed" || event.event_type === "execution_buy_request_failed") && p.signal_id) {
        const candidateId = signalToCandidate.get(String(p.signal_id));
        const row = candidateId ? byId.get(candidateId) : undefined;
        if (row) {
          row.reasonCode = event.event_type;
          row.reason = String(p.error ?? "Deriv request failed");
          const timing = p.lifecycle_timing ?? {};
          const failedStages = [
            ["Proposal requested", timing.proposal_sent_snapshot],
            ["Buy request sent", timing.buy_sent_snapshot],
            [event.event_type === "execution_proposal_request_failed" ? "Proposal request failed" : "Buy request failed", p.market_snapshot],
          ] as const;
          for (const [stage, stageSnapshot] of failedStages) {
            const stageW20 = stageSnapshot && typeof stageSnapshot === "object" ? (stageSnapshot as any).windows?.["20"] ?? {} : {};
            if (stageSnapshot && typeof stageSnapshot === "object") row.lifecycleSnapshots.push({
              stage,
              evenPct20: typeof stageW20.even_pct === "number" ? stageW20.even_pct : null,
              oddPct20: typeof stageW20.odd_pct === "number" ? stageW20.odd_pct : null,
              evenRate20: typeof stageW20.even_rate_pp_per_tick === "number" ? stageW20.even_rate_pp_per_tick : null,
              oddRate20: typeof stageW20.odd_rate_pp_per_tick === "number" ? stageW20.odd_rate_pp_per_tick : null,
              evenChange20: typeof stageW20.even_change_pp === "number" ? stageW20.even_change_pp : null,
              oddChange20: typeof stageW20.odd_change_pp === "number" ? stageW20.odd_change_pp : null,
              tickRatePerSecond: typeof (stageSnapshot as any).tick_rate_per_second === "number" ? (stageSnapshot as any).tick_rate_per_second : null,
              tickSampleSize: typeof (stageSnapshot as any).sample_size === "number" ? (stageSnapshot as any).sample_size : null,
              greenBlueStatus: String((stageSnapshot as any).green_blue?.status ?? "—"),
            });
          }
        }
      } else if (event.event_type === "contract_active" && p.operation_id) {
        const candidateId = p.candidate_id ? String(p.candidate_id) : operationToCandidate.get(String(p.operation_id));
        const row = candidateId ? byId.get(candidateId) : undefined;
        const activeW20 = p.market_snapshot?.windows?.["20"] ?? {};
        if (row) row.lifecycleSnapshots.push({
          stage: "Contract active",
          evenPct20: typeof activeW20.even_pct === "number" ? activeW20.even_pct : null,
          oddPct20: typeof activeW20.odd_pct === "number" ? activeW20.odd_pct : null,
          evenRate20: typeof activeW20.even_rate_pp_per_tick === "number" ? activeW20.even_rate_pp_per_tick : null,
          oddRate20: typeof activeW20.odd_rate_pp_per_tick === "number" ? activeW20.odd_rate_pp_per_tick : null,
          evenChange20: typeof activeW20.even_change_pp === "number" ? activeW20.even_change_pp : null,
          oddChange20: typeof activeW20.odd_change_pp === "number" ? activeW20.odd_change_pp : null,
          tickRatePerSecond: typeof p.market_snapshot?.tick_rate_per_second === "number" ? p.market_snapshot.tick_rate_per_second : null,
          tickSampleSize: typeof p.market_snapshot?.sample_size === "number" ? p.market_snapshot.sample_size : null,
          greenBlueStatus: String(p.market_snapshot?.green_blue?.status ?? "—"),
        });
      } else if (event.event_type === "contract_settled" && p.operation_id) {
        const candidateId = p.candidate_id ? String(p.candidate_id) : operationToCandidate.get(String(p.operation_id));
        const row = candidateId ? byId.get(candidateId) : undefined;
        if (row) {
          row.actualSettled += 1;
          const settlementW20 = p.market_snapshot?.windows?.["20"] ?? {};
          row.lifecycleSnapshots.push({
            stage: "Contract settled",
            evenPct20: typeof settlementW20.even_pct === "number" ? settlementW20.even_pct : null,
            oddPct20: typeof settlementW20.odd_pct === "number" ? settlementW20.odd_pct : null,
            evenRate20: typeof settlementW20.even_rate_pp_per_tick === "number" ? settlementW20.even_rate_pp_per_tick : null,
            oddRate20: typeof settlementW20.odd_rate_pp_per_tick === "number" ? settlementW20.odd_rate_pp_per_tick : null,
            evenChange20: typeof settlementW20.even_change_pp === "number" ? settlementW20.even_change_pp : null,
            oddChange20: typeof settlementW20.odd_change_pp === "number" ? settlementW20.odd_change_pp : null,
            tickRatePerSecond: typeof p.market_snapshot?.tick_rate_per_second === "number" ? p.market_snapshot.tick_rate_per_second : null,
            tickSampleSize: typeof p.market_snapshot?.sample_size === "number" ? p.market_snapshot.sample_size : null,
            greenBlueStatus: String(p.market_snapshot?.green_blue?.status ?? "—"),
          });
          if (Array.isArray(p.contract_market_timeline)) {
            for (const item of p.contract_market_timeline) {
              const tickW20 = item?.market_snapshot?.windows?.["20"] ?? {};
              row.lifecycleSnapshots.push({
                stage: "During contract",
                evenPct20: typeof tickW20.even_pct === "number" ? tickW20.even_pct : null,
                oddPct20: typeof tickW20.odd_pct === "number" ? tickW20.odd_pct : null,
                evenRate20: typeof tickW20.even_rate_pp_per_tick === "number" ? tickW20.even_rate_pp_per_tick : null,
                oddRate20: typeof tickW20.odd_rate_pp_per_tick === "number" ? tickW20.odd_rate_pp_per_tick : null,
                evenChange20: typeof tickW20.even_change_pp === "number" ? tickW20.even_change_pp : null,
                oddChange20: typeof tickW20.odd_change_pp === "number" ? tickW20.odd_change_pp : null,
                tickRatePerSecond: typeof item?.market_snapshot?.tick_rate_per_second === "number" ? item.market_snapshot.tick_rate_per_second : null,
                tickSampleSize: typeof item?.market_snapshot?.sample_size === "number" ? item.market_snapshot.sample_size : null,
                greenBlueStatus: String(item?.market_snapshot?.green_blue?.status ?? "—"),
              });
            }
          }
          if (typeof settlementW20.even_pct === "number") row.settlementEvenPct20.push(settlementW20.even_pct);
          if (typeof settlementW20.odd_pct === "number") row.settlementOddPct20.push(settlementW20.odd_pct);
          if (typeof settlementW20.even_change_pp === "number") row.settlementEvenChange20.push(settlementW20.even_change_pp);
          if (typeof settlementW20.odd_change_pp === "number") row.settlementOddChange20.push(settlementW20.odd_change_pp);
          if (Array.isArray(p.contract_market_timeline)) row.contractTickSnapshots += p.contract_market_timeline.length;
          const profit = Number(p.profit_loss ?? 0);
          const safeProfit = Number.isFinite(profit) ? profit : 0;
          row.actualProfit += safeProfit;
          const currency = typeof p.currency === "string" && p.currency ? p.currency : "UNKNOWN";
          row.actualProfitByCurrency[currency] = (row.actualProfitByCurrency[currency] ?? 0) + safeProfit;
          if (profit > 0) row.actualWins += 1; else if (profit < 0) row.actualLosses += 1;
        }
      }
    }
    return [...byId.values()].sort((a, b) => b.time.localeCompare(a.time));
  }, [events]);

  const filtered = candidates;
  const stats = useMemo(() => {
    const simulated = candidates.filter(row => row.simulated === "WIN" || row.simulated === "LOSS");
    const actual = candidates.reduce((sum, row) => sum + row.actualSettled, 0);
    const actualWins = candidates.reduce((sum, row) => sum + row.actualWins, 0);
    const actualProfitByCurrency: Record<string, number> = {};
    for (const row of candidates) mergeMoney(actualProfitByCurrency, row.actualProfitByCurrency);
    return {
      opportunities: candidates.length,
      simulated: simulated.length,
      simulatedWins: simulated.filter(row => row.simulated === "WIN").length,
      actualBuys: candidates.reduce((sum, row) => sum + row.actualBuys, 0),
      actualSettled: actual,
      actualWins,
      actualProfitByCurrency,
    };
  }, [candidates]);

  const lifecycleStats = useMemo(() => {
    const stageMap = new Map<string, { stage: string; direction: string; trigger: number; items: LifecycleSnapshot[] }>();
    for (const row of candidates) for (const snapshot of row.lifecycleSnapshots) {
      const key = [row.direction,row.trigger,snapshot.stage].join("|");
      const group = stageMap.get(key) ?? { stage:snapshot.stage, direction:row.direction, trigger:row.trigger, items:[] };
      group.items.push(snapshot);
      stageMap.set(key, group);
    }
    const averageField = (items: LifecycleSnapshot[], key: keyof LifecycleSnapshot) => {
      const values = items.map(item => item[key]).filter((value): value is number => typeof value === "number" && Number.isFinite(value));
      return values.length ? values.reduce((sum,value) => sum+value,0)/values.length : null;
    };
    const stages = [...stageMap.values()].map(({stage,direction,trigger,items}) => ({
      stage, direction, trigger, samples: items.length,
      evenPct: averageField(items,"evenPct20"), oddPct: averageField(items,"oddPct20"),
      evenRate: averageField(items,"evenRate20"), oddRate: averageField(items,"oddRate20"),
      evenChange: averageField(items,"evenChange20"), oddChange: averageField(items,"oddChange20"),
      tickRate: averageField(items,"tickRatePerSecond"), sampleSize: averageField(items,"tickSampleSize"),
      greenBlue: [...items.reduce((map,item)=>map.set(item.greenBlueStatus,(map.get(item.greenBlueStatus)??0)+1),new Map<string,number>()).entries()].sort((a,b)=>b[1]-a[1])[0]?.[0] ?? "—",
    }));
    const flatten = (key: "proposalLatencyMs" | "buyLatencyMs" | "ackEvenPct20" | "ackOddPct20" | "ackEvenRate20" | "ackOddRate20" | "settlementEvenPct20" | "settlementOddPct20" | "settlementEvenChange20" | "settlementOddChange20") =>
      candidates.flatMap(row => row[key]);
    const average = (values: number[]) => values.length ? values.reduce((sum,value) => sum+value,0) / values.length : null;
    return {
      proposalRequests: candidates.reduce((sum,row) => sum+row.proposalRequests,0),
      proposalResponses: candidates.reduce((sum,row) => sum+row.proposalResponses,0),
      proposalFailures: candidates.reduce((sum,row) => sum+row.proposalFailures,0),
      buyRequests: candidates.reduce((sum,row) => sum+row.buyRequests,0),
      buyAcknowledgements: candidates.reduce((sum,row) => sum+row.actualBuys,0),
      buyFailures: candidates.reduce((sum,row) => sum+row.buyFailures,0),
      acknowledged: candidates.reduce((sum,row) => sum+row.actualBuys,0),
      settled: candidates.reduce((sum,row) => sum+row.actualSettled,0),
      proposalLatency: average(flatten("proposalLatencyMs")),
      buyLatency: average(flatten("buyLatencyMs")),
      ackEvenPct: average(flatten("ackEvenPct20")), ackOddPct: average(flatten("ackOddPct20")),
      ackEvenRate: average(flatten("ackEvenRate20")), ackOddRate: average(flatten("ackOddRate20")),
      settlementEvenPct: average(flatten("settlementEvenPct20")), settlementOddPct: average(flatten("settlementOddPct20")),
      settlementEvenChange: average(flatten("settlementEvenChange20")), settlementOddChange: average(flatten("settlementOddChange20")),
      contractTickSnapshots: candidates.reduce((sum,row) => sum+row.contractTickSnapshots,0),
      stages,
    };
  }, [candidates]);

  const conditions = useMemo(() => {
    const groups = new Map<string, { strategy: string; trigger: number; momentum: string; trend: string; greenBlue: string; total: number; wins: number; actualSettled: number; actualWins: number; actualLosses: number; actualProfit: number; actualProfitByCurrency: Record<string, number> }>();
    for (const row of candidates) {
      if (row.simulated !== "WIN" && row.simulated !== "LOSS") continue;
      const key = [row.strategy, row.trigger, row.momentum, row.trend, row.greenBlue].join("|");
      const group = groups.get(key) ?? { strategy: row.strategy, trigger: row.trigger, momentum: row.momentum, trend: row.trend, greenBlue: row.greenBlue, total: 0, wins: 0, actualSettled: 0, actualWins: 0, actualLosses: 0, actualProfit: 0, actualProfitByCurrency: {} };
      group.total += 1;
      if (row.simulated === "WIN") group.wins += 1;
      group.actualSettled += row.actualSettled;
      group.actualWins += row.actualWins;
      group.actualLosses += row.actualLosses;
      group.actualProfit += row.actualProfit;
      mergeMoney(group.actualProfitByCurrency, row.actualProfitByCurrency);
      groups.set(key, group);
    }
    return [...groups.values()].filter(group => group.total >= 30).map(group => ({ ...group, winRate: group.wins / group.total, lower: wilsonLower(group.wins, group.total) }))
      .sort((a, b) => b.lower - a.lower || b.total - a.total);
  }, [candidates]);

  const grouped = useMemo(() => {
    const map = new Map<string, { strategy: string; trigger: number; opportunities: number; wins: number; losses: number; actualBuys: number; actualSettled: number; actualProfit: number; actualProfitByCurrency: Record<string, number> }>();
    for (const row of candidates) {
      const key = row.strategy + "|" + row.trigger;
      const group = map.get(key) ?? { strategy: row.strategy, trigger: row.trigger, opportunities: 0, wins: 0, losses: 0, actualBuys: 0, actualSettled: 0, actualProfit: 0, actualProfitByCurrency: {} };
      group.opportunities += 1;
      if (row.simulated === "WIN") group.wins += 1;
      if (row.simulated === "LOSS") group.losses += 1;
      group.actualBuys += row.actualBuys;
      group.actualSettled += row.actualSettled;
      group.actualProfit += row.actualProfit;
      mergeMoney(group.actualProfitByCurrency, row.actualProfitByCurrency);
      map.set(key, group);
    }
    return [...map.values()].sort((a, b) => a.strategy.localeCompare(b.strategy) || a.trigger - b.trigger);
  }, [candidates]);

  const conditionRanges = useMemo(() => {
    const band = (value: number | null) => value === null ? "COLLECTING" : value < 45 ? "<45%" : value < 50 ? "45–49.9%" : value < 55 ? "50–54.9%" : "55%+";
    const momentumBand = (value: number | null) => value === null ? "UNAVAILABLE" : value > 0.00001 ? "RISING" : value < -0.00001 ? "FALLING" : "FLAT";
    const clusterTimes = new Map<string,string>();
    for (const row of candidates) if (row.simulated === "WIN" || row.simulated === "LOSS") clusterTimes.set(row.clusterId,row.time);
    const orderedClusters = [...clusterTimes.entries()].sort((a,b)=>a[1].localeCompare(b[1]));
    const holdoutStart = Math.floor(orderedClusters.length * 0.7);
    const holdoutClusters = new Set(orderedClusters.slice(holdoutStart).map(([id])=>id));
    const groups = new Map<string, { trigger: number; pct20: string; pct200: string; momentum: string; greenBlue: string; total: number; wins: number; trainTotal: number; trainWins: number; holdoutTotal: number; holdoutWins: number; actualSettled: number; actualWins: number; actualLosses: number; actualProfitByCurrency: Record<string,number> }>();
    for (const row of candidates) {
      if (row.simulated !== "WIN" && row.simulated !== "LOSS") continue;
      const pct20 = band(row.selectedPct20);
      const pct200 = band(row.selectedPct200);
      const momentum = momentumBand(row.momentumRate);
      const key = [row.trigger,pct20,pct200,momentum,row.greenBlue].join("|");
      const group = groups.get(key) ?? { trigger:row.trigger,pct20,pct200,momentum,greenBlue:row.greenBlue,total:0,wins:0,trainTotal:0,trainWins:0,holdoutTotal:0,holdoutWins:0,actualSettled:0,actualWins:0,actualLosses:0,actualProfitByCurrency:{} };
      group.total += 1;
      const won = row.simulated === "WIN";
      if (won) group.wins += 1;
      if (holdoutClusters.has(row.clusterId)) {
        group.holdoutTotal += 1;
        if (won) group.holdoutWins += 1;
      } else {
        group.trainTotal += 1;
        if (won) group.trainWins += 1;
      }
      group.actualSettled += row.actualSettled;
      group.actualWins += row.actualWins;
      group.actualLosses += row.actualLosses;
      mergeMoney(group.actualProfitByCurrency,row.actualProfitByCurrency);
      groups.set(key,group);
    }
    return [...groups.values()].filter(group=>group.total>=30)
      .map(group=>({...group,winRate:group.wins/group.total,lower:wilsonLower(group.wins,group.total),
        trainWinRate:group.trainTotal?group.trainWins/group.trainTotal:null,
        holdoutWinRate:group.holdoutTotal?group.holdoutWins/group.holdoutTotal:null}))
      .sort((a,b)=>b.lower-a.lower || b.total-a.total).slice(0,15);
  },[candidates]);

  const weakRanges = useMemo(() => [...conditionRanges].sort((a,b)=>a.winRate-b.winRate || b.total-a.total).slice(0,10),[conditionRanges]);

  const missedOpportunities = useMemo(() => {
    const groups = new Map<string,{reason:string;total:number;wins:number;losses:number}>();
    for (const row of candidates) {
      const proposalPending = row.proposalRequests > row.proposalResponses + row.proposalFailures;
      const buyPending = row.buyRequests > row.actualBuys + row.buyFailures;
      if (row.actualBuys > 0 || proposalPending || buyPending ||
          (row.simulated !== "WIN" && row.simulated !== "LOSS")) continue;
      const reason = row.reasonCode || "unknown";
      const group = groups.get(reason) ?? {reason,total:0,wins:0,losses:0};
      group.total += 1;
      if (row.simulated === "WIN") group.wins += 1; else group.losses += 1;
      groups.set(reason,group);
    }
    return [...groups.values()].sort((a,b)=>b.wins-a.wins || b.total-a.total);
  },[candidates]);

  const sequencePatterns = useMemo(() => {
    const groups = new Map<string, { pattern: string; trigger: number; direction: string; samples: number; wins: number; losses: number }>();
    for (const event of events) {
      if (event.event_type !== "opportunity_outcome" || event.payload?.strategy !== "EVEN_ODD") continue;
      if (event.payload.sequence_only !== true) continue;
      const pattern = typeof event.payload.sequence_pattern_6 === "string" ? event.payload.sequence_pattern_6 : "";
      const outcome = String(event.payload.outcome ?? "");
      if (pattern.length !== 6 || (outcome !== "WIN" && outcome !== "LOSS")) continue;
      const trigger = Number(event.payload.trigger_count ?? 0);
      const direction = String(event.payload.direction ?? "—");
      const key = [trigger,direction,pattern].join("|");
      const group = groups.get(key) ?? { pattern, trigger, direction, samples: 0, wins: 0, losses: 0 };
      group.samples += 1;
      if (outcome === "WIN") group.wins += 1; else group.losses += 1;
      groups.set(key, group);
    }
    return [...groups.values()].sort((a,b) => b.samples - a.samples).slice(0,20);
  }, [events]);

  return <section className="strategy-lab">
    <div className="strategy-hero">
      <div><span className="strategy-eyebrow">TRICKER / RESEARCH WORKSPACE</span><h1>Strategy Builder</h1><p>Even/Odd research only · discover the market conditions behind good entries and skipped opportunities.</p></div>
      <button className="strategy-refresh" onClick={() => void load(true)} disabled={loading || refreshing}>{refreshing ? "Refreshing…" : "↻ Refresh data"}</button>
    </div>
    <div className="strategy-data-note"><strong>Shared research</strong><span>Combines de-identified research from all TRICKER users. Actual contracts and simulated outcomes remain separate; P/L is grouped by currency. This tab never changes Bot Builder settings or places trades.</span><small>{error ? "Database error · " + error : lastUpdated ? "Research records loaded · " + new Date(lastUpdated).toLocaleTimeString() : "Loading stored research records…"}</small></div>
    {error && <div className="strategy-error">Research data could not be loaded: {error}</div>}
    <div className="strategy-kpis">
      <article><span>RETURN-TOUCH OPPORTUNITIES</span><b>{loading ? "—" : stats.opportunities.toLocaleString()}</b><small>Even/Odd return touches · triggers 2 / 3 / 4</small></article>
      <article><span>SIMULATED OUTCOMES</span><b>{loading ? "—" : stats.simulated.toLocaleString()}</b><small>{pct(stats.simulatedWins, stats.simulated)} next-tick wins</small></article>
      <article><span>ACTUAL CONTRACTS</span><b>{loading ? "—" : stats.actualBuys.toLocaleString()}</b><small>{stats.actualSettled.toLocaleString()} settled · {pct(stats.actualWins, stats.actualSettled)} won</small></article>
      <article><span>ACTUAL NET P/L</span><b className="muted">{loading ? "—" : moneySummary(stats.actualProfitByCurrency)}</b><small>Even/Odd contracts matched to observed opportunities</small></article>
    </div>
    <div className="strategy-section-head"><div><span>PURCHASE LIFECYCLE</span><h2>From proposal to Deriv acknowledgement and settlement</h2></div><small>Normal Run · Even/Odd only</small></div>
    <div className="strategy-kpis">
      <article><span>BUY ACKNOWLEDGEMENTS</span><b>{lifecycleStats.acknowledged.toLocaleString()}</b><small>Successful Deriv buy responses</small></article>
      <article><span>SETTLED CONTRACTS</span><b>{lifecycleStats.settled.toLocaleString()}</b><small>Settlement is a separate event</small></article>
      <article><span>AVERAGE PROPOSAL LATENCY</span><b>{lifecycleStats.proposalLatency === null ? "—" : num(lifecycleStats.proposalLatency,0)+" ms"}</b><small>Request sent → proposal response</small></article>
      <article><span>AVERAGE BUY ACK LATENCY</span><b>{lifecycleStats.buyLatency === null ? "—" : num(lifecycleStats.buyLatency,0)+" ms"}</b><small>Buy request sent → Deriv acknowledgement</small></article>
    </div>
    <p className="strategy-footnote">Proposal requests: {lifecycleStats.proposalRequests.toLocaleString()} sent · {lifecycleStats.proposalResponses.toLocaleString()} received · {lifecycleStats.proposalFailures.toLocaleString()} failed. Buy requests: {lifecycleStats.buyRequests.toLocaleString()} sent · {lifecycleStats.buyAcknowledgements.toLocaleString()} acknowledged · {lifecycleStats.buyFailures.toLocaleString()} failed. Pending requests are not classified as missed opportunities until they resolve.</p>
    <div className="strategy-table-wrap"><table className="strategy-table"><thead><tr><th>Direction</th><th>Trigger</th><th>Market stage</th><th>Average Even (20T)</th><th>Average Odd (20T)</th><th>Even momentum (pp/tick)</th><th>Odd momentum (pp/tick)</th><th>Even/Odd pp change vs prior block</th><th>Tick speed / sec</th><th>Sample size</th><th>Green / Blue</th></tr></thead><tbody>
      {lifecycleStats.stages.map(stage => <tr key={[stage.direction,stage.trigger,stage.stage].join("|")}><td>{stage.direction}</td><td>{stage.trigger}</td><td>{stage.stage} · {stage.samples} samples</td><td>{num(stage.evenPct,2)}%</td><td>{num(stage.oddPct,2)}%</td><td>{num(stage.evenRate,5)}</td><td>{num(stage.oddRate,5)}</td><td>{num(stage.evenChange,2)} / {num(stage.oddChange,2)} pp</td><td>{num(stage.tickRate,3)}</td><td>{num(stage.sampleSize,0)}</td><td>{stage.greenBlue}</td></tr>)}
    </tbody></table></div>
    <p className="strategy-footnote">Acknowledgement means Deriv returned a successful buy response; it does not mean the contract has settled. Proposal and buy latency are measured separately. Percentages and momentum are captured from the live 20-tick window at each stage. Contract tick snapshots collected while open: {lifecycleStats.contractTickSnapshots.toLocaleString()}. A dash means this telemetry was not available for an older event.</p>

    <div className="strategy-section-head"><div><span>EVEN / ODD · TRIGGER COMPARISON</span><h2>What happens after 2, 3 or 4 opposite results?</h2></div><small>Overlapping trigger samples are not independent</small></div>
    <div className="strategy-table-wrap"><table className="strategy-table"><thead><tr><th>Branch</th><th>Trigger</th><th>Opportunities</th><th>Simulated wins</th><th>Simulated losses</th><th>Simulated win rate</th><th>Actual buys</th><th>Actual net P/L</th></tr></thead><tbody>
      {grouped.map(row => <tr key={row.strategy + row.trigger}><td>{"Even / Odd"}</td><td>{row.trigger} opposite</td><td>{row.opportunities}</td><td className="positive">{row.wins}</td><td className="negative">{row.losses}</td><td>{pct(row.wins, row.wins + row.losses)}</td><td>{row.actualBuys}</td><td className="muted">{moneySummary(row.actualProfitByCurrency)}</td></tr>)}
      {!grouped.length && <tr><td colSpan={8} className="strategy-empty">{loading ? "Loading recorded opportunities…" : "No opportunity observations yet. Start a normal Run to begin collecting them."}</td></tr>}
    </tbody></table></div>
    <div className="strategy-section-head"><div><span>CONDITION DISCOVERY</span><h2>Conditions associated with better Even/Odd outcomes</h2></div><small>Exploratory ranking · 95% Wilson lower bound</small></div>
    <div className="strategy-table-wrap"><table className="strategy-table"><thead><tr><th>Branch</th><th>Trigger</th><th>20-tick momentum</th><th>200-tick context</th><th>Green / Blue</th><th>Samples</th><th>Simulated win rate</th><th>95% lower bound</th><th>Actual settled</th><th>Actual W/L</th><th>Actual net P/L</th></tr></thead><tbody>
      {conditions.slice(0, 15).map(row => <tr key={row.strategy + row.trigger + row.momentum + row.trend + row.greenBlue}><td>{row.strategy === "EVEN_ODD" ? "Even / Odd" : "Over / Under"}</td><td>{row.trigger}</td><td>{row.momentum}</td><td>{row.trend}</td><td>{row.greenBlue}</td><td>{row.total}</td><td>{(row.winRate * 100).toFixed(1)}%</td><td>{(row.lower * 100).toFixed(1)}%</td><td>{row.actualSettled}</td><td>{row.actualWins} / {row.actualLosses}</td><td className="muted">{moneySummary(row.actualProfitByCurrency)}</td></tr>)}
      {!conditions.length && <tr><td colSpan={11} className="strategy-empty">No condition group has 30 completed samples yet. More normal Run observations are needed before ranking conditions.</td></tr>}
    </tbody></table></div>
    <div className="strategy-section-head"><div><span>EVEN / ODD OPPORTUNITY AUDIT</span><h2>Actual buys, skipped entries and outcomes</h2></div><small>Over / Under is excluded from this research view</small></div>
    <div className="strategy-table-wrap"><table className="strategy-table"><thead><tr><th>Time</th><th>Market</th><th>Branch / side</th><th>Trigger</th><th>Market streak</th><th>1K baseline</th><th>Tick interval</th><th>20T momentum</th><th>20T rate (pp/tick)</th><th>20T acceleration</th><th>Bot decision</th><th>Missed result</th><th>Actual W/L</th><th>Actual P/L</th></tr></thead><tbody>
      {filtered.slice(0, 100).map(row => <tr key={row.id}><td>{new Date(row.time).toLocaleString()}</td><td>{row.market}</td><td>{row.strategy.replace("_", " ")} · {row.direction}</td><td>{row.trigger}</td><td>{row.streak}</td><td>{row.sampleReady ? "READY" : "COLLECTING"}</td><td>{row.tickIntervalMs === null ? "—" : num(row.tickIntervalMs, 0) + " ms"}</td><td>{row.momentum}</td><td>{num(row.momentumRate, 4)}</td><td>{num(row.acceleration, 4)}</td><td title={row.reason} className={row.actualBuys ? "positive" : row.botSignal ? "muted" : "negative"}>{row.actualBuys ? "BOUGHT" : row.liveBranch !== (row.strategy === "EVEN_ODD" ? "Even / Odd" : "Over / Under") ? "NOT ACTIVE BRANCH" : row.botSignal ? "SIGNAL · NO BUY" : "MISSED / SKIPPED"}</td><td className={row.simulated === "WIN" ? "positive" : row.simulated === "LOSS" ? "negative" : "muted"}>{row.simulated}</td><td>{row.actualWins} / {row.actualLosses} ({row.actualSettled} settled)</td><td className="muted">{moneySummary(row.actualProfitByCurrency)}</td></tr>)}
      {!filtered.length && <tr><td colSpan={14} className="strategy-empty">{loading ? "Loading opportunities…" : "No matching opportunities yet."}</td></tr>}
    </tbody></table></div>
    <div className="strategy-section-head"><div><span>NUMERIC RANGE + INTERACTION DISCOVERY</span><h2>Which combinations are associated with better outcomes?</h2></div><small>30 completed samples minimum · exploratory only</small></div>
    <div className="strategy-table-wrap"><table className="strategy-table"><thead><tr><th>Trigger</th><th>20T selected-side share</th><th>200T selected-side share</th><th>20T momentum</th><th>Green / Blue</th><th>Samples</th><th>Train win rate</th><th>Holdout samples</th><th>Holdout win rate</th><th>Overall wins</th><th>Overall win rate</th><th>95% Wilson lower bound</th><th>Actual settled</th><th>Actual W/L</th><th>Actual net P/L</th></tr></thead><tbody>
      {conditionRanges.map(row=><tr key={[row.trigger,row.pct20,row.pct200,row.momentum,row.greenBlue].join("|")}><td>{row.trigger}</td><td>{row.pct20}</td><td>{row.pct200}</td><td>{row.momentum}</td><td>{row.greenBlue}</td><td>{row.total}</td><td>{row.trainWinRate===null?"—":(row.trainWinRate*100).toFixed(1)+"%"}</td><td>{row.holdoutTotal}</td><td>{row.holdoutWinRate===null?"—":(row.holdoutWinRate*100).toFixed(1)+"%"}</td><td>{row.wins}</td><td>{pct(row.wins,row.total)}</td><td>{(row.lower*100).toFixed(1)}%</td><td>{row.actualSettled}</td><td>{row.actualWins} / {row.actualLosses}</td><td>{moneySummary(row.actualProfitByCurrency)}</td></tr>)}
      {!conditionRanges.length && <tr><td colSpan={15} className="strategy-empty">No combined range has 30 completed outcomes yet. More evidence is needed before ranking a condition.</td></tr>}
    </tbody></table></div>

    <div className="strategy-section-head"><div><span>LOSS INVESTIGATION</span><h2>Which observed combinations are associated with weaker outcomes?</h2></div><small>Only combinations with 30+ completed samples</small></div>
    <div className="strategy-table-wrap"><table className="strategy-table"><thead><tr><th>Trigger</th><th>20T selected-side share</th><th>200T selected-side share</th><th>20T momentum</th><th>Green / Blue</th><th>Samples</th><th>Losses</th><th>Loss rate</th></tr></thead><tbody>
      {weakRanges.map(row=><tr key={["weak",row.trigger,row.pct20,row.pct200,row.momentum,row.greenBlue].join("|")}><td>{row.trigger}</td><td>{row.pct20}</td><td>{row.pct200}</td><td>{row.momentum}</td><td>{row.greenBlue}</td><td>{row.total}</td><td>{row.total-row.wins}</td><td>{pct(row.total-row.wins,row.total)}</td></tr>)}
      {!weakRanges.length && <tr><td colSpan={8} className="strategy-empty">No weak condition range has enough samples to report.</td></tr>}
    </tbody></table></div>

    <div className="strategy-section-head"><div><span>MISSED OPPORTUNITIES</span><h2>Which unpurchased opportunities may have been worth taking?</h2></div><small>First-next-tick counterfactual only</small></div>
    <div className="strategy-table-wrap"><table className="strategy-table"><thead><tr><th>No acknowledged buy · reason</th><th>Unpurchased samples</th><th>Hypothetical next-tick wins</th><th>Hypothetical next-tick losses</th><th>Win rate</th></tr></thead><tbody>
      {missedOpportunities.map(row=><tr key={row.reason}><td>{row.reason}</td><td>{row.total}</td><td className="positive">{row.wins}</td><td className="negative">{row.losses}</td><td>{pct(row.wins,row.total)}</td></tr>)}
      {!missedOpportunities.length && <tr><td colSpan={5} className="strategy-empty">No completed skipped opportunities are available yet.</td></tr>}
    </tbody></table></div>

    <div className="strategy-section-head"><div><span>PARITY SEQUENCE RESEARCH</span><h2>Which six-tick patterns precede wins and losses?</h2></div><small>Pattern at the return-touch tick</small></div>
    <div className="strategy-table-wrap"><table className="strategy-table"><thead><tr><th>Trigger</th><th>Direction</th><th>Six-tick parity sequence</th><th>Samples</th><th>Next-tick wins</th><th>Next-tick losses</th><th>Next-tick win rate</th></tr></thead><tbody>
      {sequencePatterns.map(row => <tr key={[row.trigger,row.direction,row.pattern].join("|")}><td>{row.trigger}</td><td>{row.direction}</td><td><strong>{row.pattern}</strong></td><td>{row.samples}</td><td className="positive">{row.wins}</td><td className="negative">{row.losses}</td><td>{pct(row.wins,row.samples)}</td></tr>)}
      {!sequencePatterns.length && <tr><td colSpan={7} className="strategy-empty">Sequence evidence will appear as new Even/Odd opportunities settle.</td></tr>}
    </tbody></table></div>
    <p className="strategy-footnote">This workspace analyzes Even/Odd only. The simulated result is the first market tick after the return touch, not a Deriv contract fill or guaranteed payout. Six-tick patterns use the last three parity results at the return touch plus the next three market ticks. Sequence groups describe observed associations, not causation. 2/3/4 trigger variants from the same return touch are kept in the same chronological 70/30 holdout partition; the Wilson lower bound is still not a session-cluster bootstrap interval, so the rankings remain exploratory and need more independent sessions before any strategy change. Actual P/L includes only confirmed and settled contracts linked to an observed signal and is grouped by currency. Historical sessions cannot be retroactively enriched with tick states that were never recorded.</p>
  </section>;
}
