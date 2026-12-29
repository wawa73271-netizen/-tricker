import { useEffect, useRef, useState } from "react";
import { useRunController } from "./hooks/use-run-controller";
import { useMarketFeedController } from "./hooks/use-market-feed-controller";
import AuthControl from "./components/AuthControl";
import LiveIntelligence, { type DecisionEvent } from "./components/LiveIntelligence";
import { extractFinalDigit, TickWindow, type ImbalanceSnapshot } from "./core/imbalance";
import { DerivTickClient, type FeedStatus } from "./core/deriv-feed";
import { DerivTradingClient, type TradingStatus, type TradeSide, type DigitSide, type OverUnderSide, type DigitComparisonQuote } from "./core/deriv-trading";
import { evaluateEvenOddEntry, evaluateOverUnderEntry, getOverUnderMomentum, getGreenBlueMomentum, assessEntryMomentumFloor, ENTRY_MOMENTUM_WINDOWS } from "./core/digit-strategies";
import { getInitialParityLeader, getParityMomentum, assessParityPurchaseMomentum } from "./core/even-odd-intelligence";
import { discoverVolatilityMarkets, type DerivMarket } from "./core/deriv-markets";
import { RunResearchRecorder } from "./core/run-recorder";
import { OpportunityObserver, type OpportunityCandidate } from "./core/opportunity-observer";
import StrategyBuilder from "./components/StrategyBuilder";
import BotBuilderStudio from "./components/BotBuilderStudio";
import { supabase, supabaseReady, supabaseInitializationError } from "./lib/supabase";

const LIVE_EXECUTION_VERIFIED = true;

type Runtime = {
  window: TickWindow;
};
type ExecutionSettings = {
  stake: number;
  profitTarget: number;
  lossLimit: number;
  entryCount: 2 | 3 | 4;
  entryMode: "AUTO" | "2" | "3" | "4";
  tradeType: string;
  digitContract: string;
  contractSide: string;
  comparisonDigit: number;
  purchasesPerSignal: number;
  swiRuns: number;
  negativeEvTolerancePercent: number;
};
type TradeStats = {
  purchases: number;
  totalStake: number;
  totalPayout: number;
  wins: number;
  losses: number;
  netProfit: number;
};
type TradeRecord = {
  contractId: number;
  side: TradeSide;
  contractType: string;
  barrier?: string;
  stake: number;
  status: "OPEN" | "WON" | "LOST";
  profit?: number;
};
type JournalEntry = {
  time: string; market: string; parity: string; threshold: string;
  candle: string; parityTouches: number; thresholdTouches: number; notes: string;
};

function createRuntime(windowSize = 1_000): Runtime {
  return {
    window: new TickWindow(windowSize),
  };
}
function App() {
  const [activeTab, setActiveTab] = useState<"builder" | "analyzer" | "intelligence" | "strategy">("builder");
  const [displayDirection, setDisplayDirection] = useState<string | null>(null);
  const [displayStreak, setDisplayStreak] = useState<{ side: string | null; count: number }>({ side: null, count: 0 });
  const [executionSettings, setExecutionSettings] = useState<ExecutionSettings>({ stake: 1, profitTarget: 5, lossLimit: 10, entryCount: 3, entryMode: "3", tradeType: "Digits", digitContract: "Even / Odd", contractSide: "Both", comparisonDigit: 0, purchasesPerSignal: 1, swiRuns: 3, negativeEvTolerancePercent: 1 });
  const [executionMode, setExecutionMode] = useState<"FAST" | "NORMAL">("FAST");
  const executionModeRef = useRef<"FAST" | "NORMAL">("FAST");
  executionModeRef.current = executionMode;
  const executionSettingsRef = useRef(executionSettings);
  executionSettingsRef.current = executionSettings;
  const [tradeStats, setTradeStats] = useState<TradeStats>({ purchases: 0, totalStake: 0, totalPayout: 0, wins: 0, losses: 0, netProfit: 0 });
  const [tradeRecords, setTradeRecords] = useState<TradeRecord[]>([]);
  const [pendingPurchaseRequests, setPendingPurchaseRequests] = useState(0);
  const [manualPurchasePending, setManualPurchasePending] = useState(false);
  const [autoRunEnabled, setAutoRunEnabled] = useState(false);
  const swiEnabledRef = useRef(false);
  const swiGenerationRef = useRef(0);
  const swiDirectionRef = useRef<TradeSide | null>(null);
  const swiBatchLoopRunningRef = useRef(false);
  const swiEntryReadyRef = useRef(false);
  const swiEntryCountRef = useRef<2 | 3 | 4>(3);
  const swiStartingBalanceRef = useRef<number | null>(null);
  const balanceRef = useRef<number | null>(null);
  const lastDigitRef = useRef<number | null>(null);
  const swiContractIdsRef = useRef(new Set<number>());
  const swiLossControlRef = useRef({
    state: "NORMAL" as "NORMAL" | "WARNING" | "PAUSED",
    warningStreak: 0,
    sustainedPauseStreak: 0,
    suddenPauseStreak: 0,
    recoveryStreak: 0,
  });
  const manualPurchasePendingRef = useRef(false);
  const settledContractsRef = useRef(new Set<number>());
  const manualContractIdsRef = useRef(new Set<number>());
  const runProfitRef = useRef(0);
  const unsupportedModeNoticeRef = useRef(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => typeof window !== "undefined" && window.innerWidth <= 1440);
  const [markets, setMarkets] = useState<DerivMarket[]>([]);
  const [marketsLoading, setMarketsLoading] = useState(true);
  const [marketDiscoveryError, setMarketDiscoveryError] = useState("");
  const [market, setMarket] = useState("");
  const marketRef = useRef(market);
  marketRef.current = market;
  const [windowSize, setWindowSize] = useState(1_000);
  const [windowSizeInput, setWindowSizeInput] = useState("1000");
  const [lastQuote, setLastQuote] = useState("—");
  const [recentParity, setRecentParity] = useState<string[]>([]);
  const [recentThreshold, setRecentThreshold] = useState<string[]>([]);
  const [recentMatch, setRecentMatch] = useState<string[]>([]);
  const [thresholdDigit, setThresholdDigit] = useState(5);
  const [matchDigit, setMatchDigit] = useState(0);
  const [showMoreParity, setShowMoreParity] = useState(false);
  const [showMoreThreshold, setShowMoreThreshold] = useState(false);
  const [showMoreMatch, setShowMoreMatch] = useState(false);
  const thresholdDigitRef = useRef(thresholdDigit);
  const matchDigitRef = useRef(matchDigit);
  thresholdDigitRef.current = thresholdDigit;
  matchDigitRef.current = matchDigit;
  const [displayFeedStatus, setDisplayFeedStatus] = useState<FeedStatus | null>("DISCONNECTED");
  const feedStatusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const feedPersistentErrorRef = useRef(false);
  const feedHealthyRef = useRef(false);
  const marketFeedGenerationRef = useRef(0);
  const [feedMessage, setFeedMessage] = useState("");
  const [accountNotice, setAccountNotice] = useState("");
  const [tradingStatus, setTradingStatus] = useState<TradingStatus>("DISCONNECTED");
  const tradingStatusRef = useRef<TradingStatus>("DISCONNECTED");
  const accountTypeRef = useRef<string | null>(null);
  const [accountBalance, setAccountBalance] = useState<{ value: number; currency: string } | null>(null);
  const tradingRef = useRef<DerivTradingClient | null>(null);
  const evenOddDirectionLockRef = useRef<DigitSide | null>(null);
  const evenOddStreakRef = useRef<{ side: DigitSide | null; count: number }>({ side: null, count: 0 });
  const evenOddPurchasePendingRef = useRef(false);
  const evenOddRunGenerationRef = useRef(0);
  const overUnderDirectionLockRef = useRef<OverUnderSide | null>(null);
  const overUnderStreakRef = useRef<{ side: OverUnderSide | null; count: number }>({ side: null, count: 0 });
  const digitComparisonHistoryRef = useRef<number[]>([]);
  const digitComparisonSelectionRef = useRef<DigitComparisonQuote | null>(null);
  const digitComparisonScanStartedRef = useRef(false);
  const digitComparisonPurchaseStartedRef = useRef(false);
  const [digitComparisonSelection, setDigitComparisonSelection] = useState<DigitComparisonQuote | null>(null);
  const { runningRef, pausedRef, paused, runActive, setPurchaseControl } = useRunController();
  const feedWantedRef = useRef(false);
  const [tickCount, setTickCount] = useState(0);
  const runTickSequenceRef = useRef(0);
  const latestQuoteResearchRef = useRef("");
  const lastResearchTickAtRef = useRef(0);
  const lastResearchTickIntervalRef = useRef<number | null>(null);
  const executionResearchRef = useRef(new Map<string, Record<string, unknown>>());
  const signalOpportunityRef = useRef(new Map<string, { candidateId: string | null; strategy: "EVEN_ODD" | "OVER_UNDER" | null; direction: string | null; triggerCount: number | null; candidateTickSequence: number | null; candidateObservedAt: string | null }>());
  const contractResearchTimelineRef = useRef(new Map<string, Array<Record<string, unknown>>>());
  const [lastDigit, setLastDigit] = useState<number | null>(null);
  const [digitCounts, setDigitCounts] = useState<number[]>(Array(10).fill(0));
  const [snapshot, setSnapshot] = useState<ImbalanceSnapshot>(() => new TickWindow().snapshot());
  const [journal, setJournal] = useState<JournalEntry[]>([]);
  const [decisionEvents, setDecisionEvents] = useState<DecisionEvent[]>([]);
  const decisionEventIdRef = useRef(0);
  const recorderRef = useRef<RunResearchRecorder | null>(null);
  const opportunityObserverRef = useRef(new OpportunityObserver());
  const currentOpportunityCandidatesRef = useRef<OpportunityCandidate[]>([]);
  const currentOpportunityDecisionsRef = useRef<Array<{ title: string; detail: string; status: string; metrics?: string[] }>>([]);
  const detectedOpportunityIdsRef = useRef(new Set<string>());
  const currentOpportunityTriggerRef = useRef<number | null>(null);
  const currentOpportunityEvaluatedDirectionRef = useRef<string | null>(null);
  const currentOpportunityEvaluatedStrategyRef = useRef<"EVEN_ODD" | "OVER_UNDER" | null>(null);
  const recordDecision = (event: Omit<DecisionEvent, "id" | "time">) => {
    const item: DecisionEvent = { ...event, id: ++decisionEventIdRef.current, time: Date.now() };
    setDecisionEvents(previous => [item, ...previous].slice(0, 150));
    if (runningRef.current && !swiEnabledRef.current) {
      if (currentOpportunityCandidatesRef.current.length) currentOpportunityDecisionsRef.current.push({ title: item.title, detail: item.detail, status: item.status, metrics: item.metrics });
      recorderRef.current?.recordEvent("decision", { title: item.title, detail: item.detail, status: item.status, metrics: item.metrics, ...(currentOpportunityCandidatesRef.current.length ? { candidate_ids: currentOpportunityCandidatesRef.current.map(candidate => candidate.candidate_id) } : {}) });
    }
  };
  const { clientRef, ownClient, disconnectFeed } = useMarketFeedController();
  const runtimesRef = useRef(new Map<string, Runtime>());

  const runtimeFor = (symbol: string) => {
    let runtime = runtimesRef.current.get(symbol);
    if (!runtime) {
      runtime = createRuntime(windowSize);
      runtimesRef.current.set(symbol, runtime);
    }
    return runtime;
  };
  const researchMarketSnapshot = (symbol: string) => {
    const values = runtimeFor(symbol).window.values.slice(-1_000);
    const parity = (digits: readonly number[]) => digits.map(value => value % 2 === 0 ? "E" : "O").join("");
    const windows: Record<string, Record<string, number | null>> = {};
    for (const size of [5, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 150, 200, 1_000]) {
      const sample = values.slice(-size);
      const evenCount = sample.filter(value => value % 2 === 0).length;
      const oddCount = sample.length - evenCount;
      const evenPct = sample.length ? evenCount / sample.length * 100 : null;
      const oddPct = sample.length ? oddCount / sample.length * 100 : null;
      const previous = values.slice(-2 * size, -size);
      const previousEvenPct = previous.length ? previous.filter(value => value % 2 === 0).length / previous.length * 100 : null;
      const previousOddPct = previous.length ? 100 - previousEvenPct! : null;
      const rate = evenPct !== null && previousEvenPct !== null ? (evenPct - previousEvenPct) / size : null;
      windows[String(size)] = {
        sample_size: sample.length, even_count: evenCount, odd_count: oddCount,
        even_pct: evenPct === null ? null : Number(evenPct.toFixed(3)),
        odd_pct: oddPct === null ? null : Number(oddPct.toFixed(3)),
        even_change_pp: evenPct === null || previousEvenPct === null ? null : Number((evenPct - previousEvenPct).toFixed(3)),
        odd_change_pp: oddPct === null || previousOddPct === null ? null : Number((oddPct - previousOddPct).toFixed(3)),
        even_rate_pp_per_tick: rate === null ? null : Number(rate.toFixed(5)),
        odd_rate_pp_per_tick: rate === null ? null : Number((-rate).toFixed(5)),
        relative_momentum_gap_pp_per_tick: rate === null ? null : Number((2 * rate).toFixed(5)),
      };
    }
    const counts = Array(10).fill(0) as number[];
    values.forEach(value => { if (Number.isInteger(value) && value >= 0 && value <= 9) counts[value] += 1; });
    const ranked = counts.map((count, digit) => ({ digit, count, side: digit % 2 === 0 ? "EVEN" : "ODD" }))
      .sort((a,b) => b.count - a.count || a.digit - b.digit);
    const prior50 = values.slice(-100, -50);
    const latest50 = values.slice(-50);
    const greenBlue = ranked.slice(0,2).map((item,index) => {
      const before = prior50.length ? prior50.filter(value => value === item.digit).length / prior50.length * 100 : null;
      const now = latest50.length ? latest50.filter(value => value === item.digit).length / latest50.length * 100 : null;
      return { rank:index+1, digit:item.digit, side:item.side, count_1000:item.count,
        previous_50_pct:before === null ? null : Number(before.toFixed(3)),
        latest_50_pct:now === null ? null : Number(now.toFixed(3)),
        change_pp:before === null || now === null ? null : Number((now-before).toFixed(3)),
        trend:before === null || now === null ? "COLLECTING" : now > before ? "GAINING" : now < before ? "LOSING" : "STABLE" };
    });
    const greenBlueSameSide = greenBlue.length === 2 && greenBlue[0].side === greenBlue[1].side;
    const greenBlueBothGaining = greenBlue.length === 2 && greenBlue.every(item => item.trend === "GAINING");
    const greenBlueStatus = greenBlueBothGaining && greenBlueSameSide ? "STRONG_SAME_SIDE"
      : greenBlueBothGaining ? "CONFLICT" : "MIXED";
    const previous50Distribution = values.slice(-100, -50);
    const latest50Distribution = values.slice(-50);
    const digitDistribution = counts.map((count, digit) => {
      const previousCount = previous50Distribution.filter(value => value === digit).length;
      const latestCount = latest50Distribution.filter(value => value === digit).length;
      const previousPct = previous50Distribution.length ? previousCount / previous50Distribution.length * 100 : null;
      const latestPct = latest50Distribution.length ? latestCount / latest50Distribution.length * 100 : null;
      return {
        digit, side: digit % 2 === 0 ? "EVEN" : "ODD", count_1000: count,
        share_1000_pct: values.length ? Number((count / Math.min(values.length, 1_000) * 100).toFixed(3)) : null,
        previous_50_count: previousCount, latest_50_count: latestCount,
        previous_50_pct: previousPct === null ? null : Number(previousPct.toFixed(3)),
        latest_50_pct: latestPct === null ? null : Number(latestPct.toFixed(3)),
        change_pp: previousPct === null || latestPct === null ? null : Number((latestPct - previousPct).toFixed(3)),
      };
    });
    return {
      market_symbol: symbol, observed_at: new Date().toISOString(),
      tick_sequence: runTickSequenceRef.current, latest_digit: values.length ? values[values.length-1] : null,
      latest_quote: latestQuoteResearchRef.current || null,
      latest_inter_tick_ms: lastResearchTickIntervalRef.current,
      tick_rate_per_second: lastResearchTickIntervalRef.current && lastResearchTickIntervalRef.current > 0
        ? Number((1_000 / lastResearchTickIntervalRef.current).toFixed(4)) : null,
      sample_size: values.length, sample_ready_1000: values.length >= 1_000,
      parity_sequence_last_64: parity(values.slice(-64)),
      parity_sequence_last_200: parity(values.slice(-200)),
      windows,
      green_blue: { green:greenBlue[0] ?? null, blue:greenBlue[1] ?? null, status:greenBlueStatus },
      strong_digit_counts_1000: ranked.slice(0,2),
      digit_distribution: digitDistribution,
    };
  };

  useEffect(() => {
    const recorder = new RunResearchRecorder(supabaseReady ? supabase : null, message => setAccountNotice(message));
    recorderRef.current = recorder;
    return () => {
      void recorder.finishSession("stopped").finally(() => { void recorder.close(); });
      recorderRef.current = null;
    };
  }, []);

  useEffect(() => {
    const client = new DerivTradingClient({
      onStatus: (status, message) => {
        tradingStatusRef.current = status;
        setTradingStatus(status);
        if (message) setAccountNotice(message);
      },
      onBalance: (value, currency) => { balanceRef.current = value; setAccountBalance({ value, currency }); },
      onExecutionEvent: (eventType, payload, source) => {
        if (source === "AUTO") {
          const operationId = typeof payload.operation_id === "string" ? payload.operation_id : "";
          const signalId = typeof payload.signal_id === "string" ? payload.signal_id : "";
          const signalContext = signalId ? signalOpportunityRef.current.get(signalId) : undefined;
          const isEvenOddResearch = signalContext?.strategy === "EVEN_ODD";
          const prior = operationId ? (executionResearchRef.current.get(operationId) ?? {}) : {};
          const next: Record<string, unknown> = {
            ...prior,
            research_strategy: signalContext?.strategy ?? prior.research_strategy,
            candidate_id: signalContext?.candidateId ?? prior.candidate_id ?? null,
            candidate_tick_sequence: signalContext?.candidateTickSequence ?? prior.candidate_tick_sequence ?? null,
            candidate_observed_at: signalContext?.candidateObservedAt ?? prior.candidate_observed_at ?? null,
            signal_id: signalId || prior.signal_id || null,
            direction: signalContext?.direction ?? prior.direction ?? null,
            trigger_count: signalContext?.triggerCount ?? prior.trigger_count ?? null,
            selected_contract_type: signalContext?.direction === "EVEN" ? "DIGITEVEN"
              : signalContext?.direction === "ODD" ? "DIGITODD" : prior.selected_contract_type ?? null,
          };
          next.market_symbol = typeof next.market_symbol === "string" ? next.market_symbol : marketRef.current;
          const researchMarket = String(next.market_symbol || marketRef.current);
          const stageSnapshot = isEvenOddResearch ? researchMarketSnapshot(researchMarket) : null;
          if (isEvenOddResearch && eventType === "proposal_request_sent") {
            next.proposal_sent_at = payload.sent_at ?? null;
            next.proposal_sent_snapshot = stageSnapshot;
          }
          if (isEvenOddResearch && eventType === "proposal_response_received") {
            next.proposal_received_at = payload.received_at ?? null;
            next.proposal_latency_ms = payload.latency_ms ?? null;
            next.proposal_received_snapshot = stageSnapshot;
            next.proposal_quote = {
              ask_price: payload.ask_price ?? null, payout: payload.payout ?? null,
              contract_type: payload.contract_type ?? (signalContext?.direction === "EVEN" ? "DIGITEVEN" : signalContext?.direction === "ODD" ? "DIGITODD" : null), barrier: payload.barrier ?? null,
            };
          }
          if (isEvenOddResearch && eventType === "buy_request_sent") {
            next.buy_sent_at = payload.sent_at ?? null;
            next.buy_sent_snapshot = stageSnapshot;
          }
          if (isEvenOddResearch && eventType === "buy_response_received") {
            next.buy_acknowledged_at = payload.received_at ?? null;
            next.buy_latency_ms = payload.latency_ms ?? null;
            next.buy_acknowledged_snapshot = stageSnapshot;
          }
          if (eventType.endsWith("_request_failed")) next.last_request_failure = {
            request_type: payload.request_type ?? null, failed_at: payload.failed_at ?? null,
            error: payload.error ?? null,
          };
          if (operationId) {
            executionResearchRef.current.set(operationId, next);
            if (executionResearchRef.current.size > 5_000) executionResearchRef.current.delete(executionResearchRef.current.keys().next().value as string);
          }
          const enriched = {
            ...payload, source: "normal_run",
            ...(isEvenOddResearch ? {
              candidate_id: signalContext?.candidateId ?? null,
              candidate_tick_sequence: signalContext?.candidateTickSequence ?? null,
              candidate_observed_at: signalContext?.candidateObservedAt ?? null,
              signal_id: signalId || null,
              direction: signalContext?.direction ?? null,
              trigger_count: signalContext?.triggerCount ?? null,
              lifecycle_timing: next, market_snapshot: stageSnapshot,
            } : {}),
          };
          recorderRef.current?.recordEvent("execution_" + eventType, enriched);
          const candidateId = signalContext?.candidateId ?? undefined;
          if (isEvenOddResearch && eventType === "proposal_response_received" && candidateId) {
            recorderRef.current?.recordEvent("opportunity_evaluated", {
              candidate_id: candidateId, research_stage: "proposal_response_received",
              signal_id: signalId, operation_id: operationId || null,
              proposal_sent_at: next.proposal_sent_at ?? null,
              proposal_received_at: next.proposal_received_at ?? null,
              proposal_latency_ms: next.proposal_latency_ms ?? null,
              proposal_quote: next.proposal_quote ?? null,
              lifecycle_timing: next, market_snapshot: stageSnapshot,
            });
          }
        }
      },
      onPurchase: ({ contractId, buyPrice, side, contractType, barrier, source, operationId, currency }) => {
        if (source === "MANUAL") manualContractIdsRef.current.add(contractId);
        if (source === "SWI") swiContractIdsRef.current.add(contractId);
        if (source === "AUTO") {
          const purchaseResearch = operationId ? executionResearchRef.current.get(operationId) : undefined;
          const purchaseMarket = typeof purchaseResearch?.market_symbol === "string" ? purchaseResearch.market_symbol : marketRef.current;
          if (operationId && purchaseResearch?.research_strategy === "EVEN_ODD") {
            executionResearchRef.current.set(operationId, {
              ...purchaseResearch,
              contract_id: contractId,
              contract_type: contractType,
              purchase_confirmed_at: new Date().toISOString(),
              purchase_confirmed_snapshot: researchMarketSnapshot(purchaseMarket),
            });
          }
          recorderRef.current?.recordTradePurchase({
            contractId,
            marketSymbol: purchaseMarket,
            contractType,
            direction: side,
            stake: Number(buyPrice ?? executionSettingsRef.current.stake),
            currency: currency ?? null,
            details: {
              barrier: barrier ?? null, source: "normal_run", execution_mode: executionModeRef.current,
              operation_id: operationId ?? null,
              signal_id: operationId ? executionResearchRef.current.get(operationId)?.signal_id ?? null : null,
              candidate_id: operationId ? executionResearchRef.current.get(operationId)?.candidate_id ?? null : null,
              candidate_tick_sequence: operationId ? executionResearchRef.current.get(operationId)?.candidate_tick_sequence ?? null : null,
              candidate_observed_at: operationId ? executionResearchRef.current.get(operationId)?.candidate_observed_at ?? null : null,
              direction: side, contract_type: contractType, market_symbol: purchaseMarket,
              entry_snapshot: researchMarketSnapshot(purchaseMarket),
              lifecycle_timing: operationId ? executionResearchRef.current.get(operationId) ?? null : null,
            },
          });
          recorderRef.current?.recordEvent("purchase_confirmed", {
            contract_id: contractId, operation_id: operationId ?? null,
            signal_id: operationId ? executionResearchRef.current.get(operationId)?.signal_id ?? null : null,
            candidate_id: operationId ? executionResearchRef.current.get(operationId)?.candidate_id ?? null : null,
            candidate_tick_sequence: operationId ? executionResearchRef.current.get(operationId)?.candidate_tick_sequence ?? null : null,
            candidate_observed_at: operationId ? executionResearchRef.current.get(operationId)?.candidate_observed_at ?? null : null,
            market_symbol: purchaseMarket, direction: side, side, contract_type: contractType,
            barrier: barrier ?? null, buy_price: buyPrice ?? null, currency: currency ?? null, source: "normal_run",
            ...(operationId && executionResearchRef.current.get(operationId)?.research_strategy === "EVEN_ODD" ? {
              lifecycle_timing: executionResearchRef.current.get(operationId) ?? {},
              market_snapshot: researchMarketSnapshot(purchaseMarket),
            } : {}),
          });
        }
        const stakeValue = Number(buyPrice ?? executionSettingsRef.current.stake);
        setTradeStats(previous => ({ ...previous, purchases: previous.purchases + 1, totalStake: previous.totalStake + stakeValue }));
        setTradeRecords(previous => [{ contractId, side, contractType, barrier, stake: stakeValue, status: "OPEN" as const }, ...previous].slice(0, 100));
        recordDecision({ title: "Purchase confirmed · #" + contractId, detail: side + " contract accepted by Deriv at " + stakeValue.toFixed(2) + " " + (accountBalance?.currency ?? "") + ".", status: "BUY", metrics: [contractType, barrier ? "Barrier " + barrier : "Digit contract"] });
        setAccountNotice("Purchase confirmed · #" + contractId + " · " + contractType + (barrier ? " barrier " + barrier : ""));
      },
      onContract: (contract, operationId) => {
        const contractId = Number(contract.contract_id);
        const operationResearch = operationId ? executionResearchRef.current.get(operationId) : undefined;
        const isEvenOddResearch = operationResearch?.research_strategy === "EVEN_ODD";
        const operationMarket = operationId && typeof operationResearch?.market_symbol === "string"
          ? String(operationResearch.market_symbol)
          : marketRef.current;
        const isManualUpdate = manualContractIdsRef.current.has(contractId);
        const isSwiUpdate = swiContractIdsRef.current.has(contractId);
        if (!contract.is_sold) {
          if (!isManualUpdate && !isSwiUpdate && operationId && isEvenOddResearch) {
            const activeAt = new Date().toISOString();
            const timeline = contractResearchTimelineRef.current.get(operationId) ?? [];
            if (timeline.length === 0) {
              const activeSnapshot = researchMarketSnapshot(operationMarket);
              const activeResearch: Record<string, unknown> = {
                ...(operationResearch ?? {}),
                contract_active_at: activeAt,
                contract_active_snapshot: activeSnapshot,
                contract_id: contractId,
              };
              executionResearchRef.current.set(operationId, activeResearch);
              recorderRef.current?.recordEvent("contract_active", {
                contract_id: contractId,
                operation_id: operationId,
                signal_id: activeResearch.signal_id ?? null,
                candidate_id: activeResearch.candidate_id ?? null,
                candidate_tick_sequence: activeResearch.candidate_tick_sequence ?? null,
                candidate_observed_at: activeResearch.candidate_observed_at ?? null,
                market_symbol: operationMarket,
                direction: activeResearch.direction ?? null,
                contract_type: contract.contract_type ?? activeResearch.selected_contract_type ?? null,
                observed_at: activeAt,
                market_snapshot: activeSnapshot,
                lifecycle_timing: activeResearch,
              }, activeAt);
            }
            timeline.push({
              observed_at: new Date().toISOString(),
              contract_status: contract.status ?? null,
              tick_count: contract.tick_count ?? null,
              current_spot: contract.current_spot ?? null,
              market_snapshot: researchMarketSnapshot(operationMarket),
            });
            if (timeline.length > 25) timeline.shift();
            contractResearchTimelineRef.current.set(operationId, timeline);
            if (contractResearchTimelineRef.current.size > 1_000) {
              contractResearchTimelineRef.current.delete(contractResearchTimelineRef.current.keys().next().value as string);
            }
          }
          return;
        }
        if (!Number.isFinite(contractId) || settledContractsRef.current.has(contractId)) return;
        settledContractsRef.current.add(contractId);
        const profit = Number(contract.profit ?? 0);
        const payout = Number(contract.payout ?? 0);
        const won = profit > 0;
        const isManualContract = manualContractIdsRef.current.has(contractId);
        const isSwiContract = swiContractIdsRef.current.has(contractId);
        if (isManualContract) manualContractIdsRef.current.delete(contractId);
        if (isSwiContract) swiContractIdsRef.current.delete(contractId);
        if (!isManualContract && !isSwiContract) {
          const settlementAt = new Date().toISOString();
          const settlementSnapshot = isEvenOddResearch ? researchMarketSnapshot(operationMarket) : null;
          const settledResearch = isEvenOddResearch ? {
            ...(operationResearch ?? {}),
            settlement_at: settlementAt,
            settlement_snapshot: settlementSnapshot,
            settled_contract_id: contractId,
            settled_contract_type: contract.contract_type ?? operationResearch?.selected_contract_type ?? null,
            settled_direction: operationResearch?.direction ?? null,
          } : operationResearch;
          if (operationId && settledResearch) executionResearchRef.current.set(operationId, settledResearch);
          void recorderRef.current?.recordTradeSettlement({
            contractId,
            status: won ? "won" : (profit < 0 ? "lost" : "sold"),
            payout: Number.isFinite(payout) ? payout : 0,
            profitLoss: Number.isFinite(profit) ? profit : 0,
            details: {
              contract_id: contractId, operation_id: operationId ?? null,
              signal_id: operationResearch?.signal_id ?? null, candidate_id: operationResearch?.candidate_id ?? null,
              candidate_tick_sequence: operationResearch?.candidate_tick_sequence ?? null,
              candidate_observed_at: operationResearch?.candidate_observed_at ?? null,
              market_symbol: operationMarket, direction: operationResearch?.direction ?? null,
              contract_type: contract.contract_type ?? operationResearch?.selected_contract_type ?? null,
              barrier: contract.barrier ?? null, status: contract.status ?? null, profit, payout,
              currency: contract.currency ?? null, buy_price: contract.buy_price ?? null,
              entry_spot: contract.entry_spot ?? null, exit_spot: contract.exit_spot ?? null,
              entry_tick: contract.entry_tick ?? null, exit_tick: contract.exit_tick ?? null,
              ...(isEvenOddResearch ? {
                lifecycle_timing: settledResearch,
                settlement_snapshot: settlementSnapshot,
                contract_market_timeline: operationId ? contractResearchTimelineRef.current.get(operationId) ?? [] : [],
              } : {}),
            },
          });
          recorderRef.current?.recordEvent("contract_settled", {
            contract_id: contractId, operation_id: operationId ?? null,
            signal_id: operationResearch?.signal_id ?? null,
            candidate_id: operationResearch?.candidate_id ?? null,
            candidate_tick_sequence: operationResearch?.candidate_tick_sequence ?? null,
            candidate_observed_at: operationResearch?.candidate_observed_at ?? null,
            market_symbol: operationMarket,
            direction: operationResearch?.direction ?? null,
            settled_at: settlementAt,
            status: won ? "won" : (profit < 0 ? "lost" : "sold"),
            deriv_status: contract.status ?? null, contract_type: contract.contract_type ?? null,
            barrier: contract.barrier ?? null, buy_price: contract.buy_price ?? null, payout,
            profit_loss: profit, currency: contract.currency ?? null, entry_spot: contract.entry_spot ?? null,
            exit_spot: contract.exit_spot ?? null, entry_tick: contract.entry_tick ?? null, exit_tick: contract.exit_tick ?? null,
            ...(isEvenOddResearch ? {
              lifecycle_timing: settledResearch ?? operationResearch ?? {},
              market_snapshot: settlementSnapshot,
              settlement_snapshot: settlementSnapshot,
              contract_market_timeline: operationId ? contractResearchTimelineRef.current.get(operationId) ?? [] : [],
            } : {}),
          });
          if (operationId) {
            executionResearchRef.current.delete(operationId);
            contractResearchTimelineRef.current.delete(operationId);
          }
        }
        if (!isManualContract && !isSwiContract) runProfitRef.current += Number.isFinite(profit) ? profit : 0;
        const settings = executionSettingsRef.current;
        const reachedTarget = !isManualContract && !isSwiContract && settings.profitTarget > 0 && runProfitRef.current >= settings.profitTarget;
        const reachedLossLimit = !isManualContract && !isSwiContract && settings.lossLimit > 0 && runProfitRef.current <= -settings.lossLimit;
        setTradeStats(previous => ({
          ...previous,
          totalPayout: previous.totalPayout + (Number.isFinite(payout) ? payout : 0),
          wins: previous.wins + (won ? 1 : 0),
          losses: previous.losses + (won ? 0 : 1),
          netProfit: previous.netProfit + (Number.isFinite(profit) ? profit : 0),
        }));
        if (reachedTarget || reachedLossLimit) {
          setPurchaseControl(false, false);
          setAccountNotice(reachedTarget ? "Profit target reached · Run stopped." : "Loss limit reached · Run stopped.");
          void recorderRef.current?.finishSession("completed");
        } else {
          setAccountNotice("Contract settled · " + (won ? "Won" : "Lost") + " · " + (profit >= 0 ? "+" : "") + profit.toFixed(2));
        }
        setTradeRecords(previous => previous.map(record => record.contractId === contractId
          ? { ...record, status: won ? ("WON" as const) : ("LOST" as const), profit }
          : record));
      },
    });
    tradingRef.current = client;
    const handleAccountSession = (event: Event) => {
      const detail = (event as CustomEvent<{ token: string; accountId: string; currency: string; accountType: string }>).detail;
      if (!detail?.token || !detail.accountId) return;
      accountTypeRef.current = detail.accountType;
      setAccountNotice("Connecting your selected Deriv account...");
      setAccountBalance(null);
      void client.connect(detail.token, { accountId: detail.accountId, currency: detail.currency, accountType: detail.accountType })
        .catch((error) => setAccountNotice(error instanceof Error ? error.message : "Deriv account connection failed."));
    };
    const handleAccountLogout = () => {
      stopSwi();
      setAutoRunEnabled(false);
      client.disconnect();
      accountTypeRef.current = null;
      setAccountBalance(null);
      tradingStatusRef.current = "DISCONNECTED";
      setTradingStatus("DISCONNECTED");
      setAccountNotice("Signed out · Market analysis continues");
    };
    window.addEventListener("tricker:account-session", handleAccountSession);
    window.addEventListener("tricker:account-logout", handleAccountLogout);
    return () => {
      window.removeEventListener("tricker:account-session", handleAccountSession);
      window.removeEventListener("tricker:account-logout", handleAccountLogout);
      swiEnabledRef.current = false;
      swiGenerationRef.current += 1;
      swiDirectionRef.current = null;
      client.disconnect();
      tradingRef.current = null;
    };
  }, []);

  useEffect(() => {
    // Start the public tick feed independently of account authentication and trade execution.
    feedWantedRef.current = true;
    connectFeed();
    return () => {
      feedWantedRef.current = false;
      if (feedStatusTimerRef.current) clearTimeout(feedStatusTimerRef.current);
      feedStatusTimerRef.current = null;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setMarketsLoading(true);
    discoverVolatilityMarkets()
      .then(found => {
        if (cancelled) return;
        setMarkets(found);
        setMarketDiscoveryError("");
        setMarket(current => current && found.some(item => item.symbol === current)
          ? current
          : (found[0]?.symbol ?? ""));
      })
      .catch(error => {
        if (cancelled) return;
        setMarketDiscoveryError(error instanceof Error ? error.message : "Could not retrieve Deriv markets.");
      })
      .finally(() => { if (!cancelled) setMarketsLoading(false); });
    return () => { cancelled = true; };
  }, []);

  const selectedMarket = markets.find((item) => item.symbol === market) ?? { label: marketsLoading ? "Discovering markets..." : "No market selected", symbol: market };
  const changeWindowSize = (value: number) => {
    const next = Math.max(10, Math.min(100_000, Math.floor(Number.isFinite(value) && value > 0 ? value : 1_000)));
    digitComparisonHistoryRef.current = [];
    digitComparisonSelectionRef.current = null;
    digitComparisonScanStartedRef.current = false;
    digitComparisonPurchaseStartedRef.current = false;
    setDigitComparisonSelection(null);
    setWindowSizeInput(String(next));
    disconnectFeed(); setWindowSize(next); runtimesRef.current.clear();
    const runtime = createRuntime(next); runtimesRef.current.set(market, runtime);
    setTickCount(0); setLastDigit(null); setLastQuote("—"); setRecentParity([]); setRecentThreshold([]); setRecentMatch([]); showRuntime(runtime);
  };
  const dispatchDigitComparisonPurchases = async (
    selection: DigitComparisonQuote,
    settings: ExecutionSettings,
    client: DerivTradingClient,
    digitCounts: number[],
    feedGeneration: number,
  ) => {
    const quantity = Math.max(1, Math.min(100, Math.floor(settings.purchasesPerSignal || 1)));
    const mode = executionModeRef.current;
    const ensureFeedHealthy = () => {
      if (!feedHealthyRef.current || marketFeedGenerationRef.current !== feedGeneration) {
        throw new Error("Market data changed during recovery. Waiting for a fresh signal.");
      }
    };
    const buyFreshPositiveQuote = async () => {
      ensureFeedHealthy();
      const fresh = await client.rankDigitComparisonQuotes(settings.stake, market, digitCounts, [
        { side: selection.side, digit: selection.digit },
      ]);
      ensureFeedHealthy();
      const quote = fresh[0];
      if (!quote || quote.expectedProfit <= 0) {
        throw new Error("The locked Matches/Differs candidate no longer has positive expected value at the refreshed Deriv quote.");
      }
      return client.buyDigitComparisonFromQuote(quote);
    };
    const buyOne = async (index: number) => {
      ensureFeedHealthy();
      if (index === 0) {
        try { return await client.buyDigitComparisonFromQuote(selection); }
        catch (error) {
          if (error instanceof Error && error.name === "PurchaseOutcomeUnknownError") throw error;
          return buyFreshPositiveQuote();
        }
      }
      return buyFreshPositiveQuote();
    };
    if (mode === "FAST") {
      setPendingPurchaseRequests(previous => previous + quantity);
      const requests = Array.from({ length: quantity }, async (_, index) => {
        try { await buyOne(index); }
        catch (error) {
          const message = error instanceof Error ? error.message : "Deriv purchase could not be confirmed.";
          setAccountNotice("FAST comparison purchase " + (index + 1) + "/" + quantity + " failed: " + message);
        } finally {
          setPendingPurchaseRequests(previous => Math.max(0, previous - 1));
        }
      });
      void Promise.all(requests);
      return;
    }
    for (let index = 0; index < quantity; index += 1) {
      if (!runningRef.current || pausedRef.current) break;
      try {
        const contractId = await buyOne(index);
        await client.waitForContractSettlement(contractId);
      } catch (error) {
        setAccountNotice(error instanceof Error ? error.message : "Comparison purchase could not be completed.");
        break;
      }
    }
  };

  const dispatchEvenOddPurchases = async (
    side: DigitSide,
    settings: ExecutionSettings,
    client: DerivTradingClient,
    values: readonly number[],
    generation: number,
    source: "AUTO" | "SWI" = "AUTO",
    signalId?: string,
  ) => {
    const canContinue = () => runningRef.current || swiEnabledRef.current;
    const quantity = Math.max(1, Math.min(100, Math.floor(settings.purchasesPerSignal || 1)));
    const mode = executionModeRef.current;
    const getEligibleQuote = async (entryCount: 2 | 3 | 4, purchaseIndex: number) => {
      if (generation !== evenOddRunGenerationRef.current || !feedHealthyRef.current ||
          !canContinue() || pausedRef.current || evenOddDirectionLockRef.current !== side) {
        throw new Error("Even/Odd direction changed or purchases were paused before quote authorization.");
      }
      let ranked = await client.rankEvenOddQuotes(settings.stake, market, values, entryCount, [side], source, signalId, purchaseIndex, quantity);
      if (generation !== evenOddRunGenerationRef.current || !feedHealthyRef.current) {
        throw new Error("Market data changed during recovery. Waiting for a fresh signal.");
      }
      let quote = ranked[0];
      if (!quote) {
        const signalContext = signalId ? signalOpportunityRef.current.get(signalId) : undefined;
        recorderRef.current?.recordEvent("opportunity_evaluated", {
          candidate_id: signalContext?.candidateId ?? null, signal_id: signalId,
          research_stage: "quote_assessment", bot_signal_detected: true, decision_status: "BLOCK",
          reason_code: "insufficient_historical_sample",
          reason_title: "Quote assessment blocked · insufficient historical sample",
          reason_detail: "No usable quote estimate was returned for this trigger length; the live purchase was not sent.",
          trigger_count: entryCount, direction: side,
          quote_assessment: { minimum_samples_required: 30, estimate_available: false },
          market_snapshot: researchMarketSnapshot(marketRef.current),
        });
        recordDecision({ title: "Opportunity rejected", detail: "Insufficient historical examples for this exact " + entryCount + "-tick opposite-streak pattern. At least 30 examples are currently required by the quote estimator.", status: "BLOCK", metrics: ["Historical sample: insufficient", "Purchase: not sent"] });
        throw new Error("Insufficient historical examples for this exact opposite-streak pattern. No purchase was placed.");
      }
      recordDecision({ title: "Conditional probability calculated", detail: quote.side + " · " + quote.samples + " non-overlapping historical examples were evaluated.", status: "INFO", metrics: ["Observed: " + (quote.estimatedWinProbability * 100).toFixed(1) + "%", "95% lower bound: " + (quote.lowerBound95 * 100).toFixed(1) + "%"] });

      // Compare the observed expected net with the configured stake-relative tolerance.
      // The Wilson lower-bound estimate is diagnostic and is not a separate veto.
      const negativeEvLimit = settings.stake * (settings.negativeEvTolerancePercent / 100);
      const breakEvenProbability = quote.payout > 0 ? quote.askPrice / quote.payout : 1;
      const quoteMetrics = [
        "Observed win: " + (quote.estimatedWinProbability * 100).toFixed(1) + "%",
        "Break-even win: " + (breakEvenProbability * 100).toFixed(1) + "%",
        "Samples: " + quote.samples,
        "Expected net: " + (quote.expectedProfit >= 0 ? "+" : "") + quote.expectedProfit.toFixed(3),
        "Allowed negative net: -" + negativeEvLimit.toFixed(3),
      ];
      const signalContext = signalId ? signalOpportunityRef.current.get(signalId) : undefined;
      const quoteBlocked = quote.expectedProfit < -negativeEvLimit;
      recorderRef.current?.recordEvent("opportunity_evaluated", {
        candidate_id: signalContext?.candidateId ?? null, signal_id: signalId,
        research_stage: "quote_assessment", bot_signal_detected: true,
        decision_status: quoteBlocked ? "BLOCK" : "PASS",
        reason_code: quoteBlocked ? "negative_expected_value_outside_tolerance"
          : quote.expectedProfit < 0 ? "negative_expected_value_within_tolerance" : "positive_expected_value",
        reason_title: quoteBlocked ? "Quote blocked · outside configured negative-EV tolerance"
          : quote.expectedProfit < 0 ? "Quote allowed · negative estimate within configured tolerance" : "Quote allowed · positive expected value",
        reason_detail: "Historical pattern estimate compared with the live Deriv quote break-even probability and configured stake-relative tolerance.",
        direction: side, trigger_count: entryCount,
        quote_assessment: {
          estimated_win_probability: quote.estimatedWinProbability,
          lower_bound_95: quote.lowerBound95,
          break_even_probability: breakEvenProbability,
          samples: quote.samples, ask_price: quote.askPrice, payout: quote.payout,
          expected_profit: quote.expectedProfit, stake: settings.stake,
          negative_ev_tolerance_percent: settings.negativeEvTolerancePercent,
          negative_ev_limit: negativeEvLimit, blocked: quoteBlocked,
        },
        market_snapshot: researchMarketSnapshot(marketRef.current),
      });
      if (quote.expectedProfit < -negativeEvLimit) {
        recordDecision({ title: "Opportunity rejected · outside configured tolerance", detail: "The estimated loss exceeds the configured negative-EV allowance. This is a payout assessment, not an account-connection problem.", status: "BLOCK", metrics: quoteMetrics });
        throw new Error("Estimated payout is outside your configured tolerance. " + quote.side + " · " + (quote.estimatedWinProbability * 100).toFixed(1) + "% observed · break-even " + (breakEvenProbability * 100).toFixed(1) + "% · " + quote.samples + " examples · " + quote.expectedProfit.toFixed(3) + " expected net. No purchase.");
      }
      if (quote.expectedProfit < 0) {
        recordDecision({ title: "Slightly negative estimate · within tolerance", detail: "This quote is below estimated break-even but falls within your configured allowance. It is not evidence of a profitable edge; the configured stake will be used.", status: "PASS", metrics: quoteMetrics });
      } else {
        recordDecision({ title: "Positive expected value", detail: "The estimated win probability exceeds the live quote's break-even probability.", status: "PASS", metrics: quoteMetrics });
      }
      return quote;
    };

    const selectedEntryCount = settings.entryCount;
    const ensureParityMomentumAuthorization = (stage: string) => {
      if (source !== "AUTO") return;
      const latestValues = runtimeFor(marketRef.current).window.values;
      const assessment = assessParityPurchaseMomentum(latestValues, side);
      if (!assessment.ready) {
        throw new Error("Even/Odd momentum recheck unavailable; waiting for a complete 1,000-tick sample. No purchase sent.");
      }
      if (assessment.blocked) {
        const detail = "Opposing parity is above 50% and gaining in BOTH the latest 20- and 30-tick windows at the final " + stage +
          " check. Longer windows cannot override this safety block.";
        recordDecision({
          title: "Purchase blocked · momentum changed before buy",
          detail,
          status: "BLOCK",
          metrics: [
            "Direction: " + side,
            ...assessment.windows.map(item =>
              item.size + " ticks · selected " + (item.selectedShare * 100).toFixed(1) +
              "% · opposite " + (item.oppositeShare * 100).toFixed(1) +
              "% · selected change " + (item.selectedChangePp >= 0 ? "+" : "") +
              item.selectedChangePp.toFixed(1) + " pp"
            ),
            "Purchase: not sent",
          ],
        });
        throw new Error(detail + " Purchase not sent.");
      }
    };

    if (mode === "FAST") {
      setAccountNotice("FAST Even/Odd · requesting " + quantity + " independent live quotes concurrently. Each purchase will be sent as soon as its own quote arrives.");
      setPendingPurchaseRequests(previous => previous + quantity);
      const requests = Array.from({ length: quantity }, async (_, index) => {
        try {
          const quote = await getEligibleQuote(selectedEntryCount, index);
          if (generation !== evenOddRunGenerationRef.current || !feedHealthyRef.current ||
              !canContinue() || pausedRef.current || evenOddDirectionLockRef.current !== side) {
            throw new Error("Run changed, paused or direction changed; purchase cancelled.");
          }
          ensureParityMomentumAuthorization("FAST pre-buy");
          await client.buyEvenOddFromQuote(quote, source);
        } catch (error) {
          const message = error instanceof Error ? error.message : "Deriv purchase could not be confirmed.";
          setAccountNotice("FAST Even/Odd purchase " + (index + 1) + "/" + quantity + " failed: " + message);
        } finally {
          setPendingPurchaseRequests(previous => Math.max(0, previous - 1));
        }
      });
      await Promise.all(requests);
      return;
    }

    const firstQuote = await getEligibleQuote(selectedEntryCount, 0);
    if (generation !== evenOddRunGenerationRef.current || !feedHealthyRef.current ||
        !canContinue() || pausedRef.current || evenOddDirectionLockRef.current !== side) return;
    setAccountNotice(
      "Even/Odd edge passed · " + side + " · " +
      (firstQuote.estimatedWinProbability * 100).toFixed(1) + "% observed · " +
      (firstQuote.lowerBound95 * 100).toFixed(1) + "% lower confidence bound · " +
      firstQuote.samples + " examples · +" +
      firstQuote.expectedProfit.toFixed(3) + " observed expected net. Sending " +
      quantity + " purchase(s)."
    );

    const buyOne = async (index: number) => {
      const quote = index === 0 ? firstQuote : await getEligibleQuote(selectedEntryCount, index);
      if (generation !== evenOddRunGenerationRef.current || !feedHealthyRef.current ||
          !canContinue() || pausedRef.current || evenOddDirectionLockRef.current !== side) {
        throw new Error("Run changed, paused or direction changed; remaining purchases cancelled.");
      }
      ensureParityMomentumAuthorization("NORMAL pre-buy");
      return client.buyEvenOddFromQuote(quote, source);
    };

    for (let index = 0; index < quantity; index += 1) {
      if (generation !== evenOddRunGenerationRef.current || !feedHealthyRef.current ||
          !canContinue() || pausedRef.current || evenOddDirectionLockRef.current !== side) break;
      try {
        const contractId = await buyOne(index);
        await client.waitForContractSettlement(contractId);
      } catch (error) {
        setAccountNotice(error instanceof Error ? error.message : "Even/Odd purchase could not be completed.");
        break;
      }
    }
  };

  const prepareDigitComparisonRun = async () => {
    if (!feedHealthyRef.current || !runningRef.current || pausedRef.current || digitComparisonPurchaseStartedRef.current) return;
    const feedGeneration = marketFeedGenerationRef.current;
    const existing = digitComparisonSelectionRef.current;
    const client = tradingRef.current;
    if (existing) {
      if (!digitComparisonScanStartedRef.current && client) return;
      if (!digitComparisonPurchaseStartedRef.current && client && runningRef.current && !pausedRef.current) {
        digitComparisonPurchaseStartedRef.current = true;
        await dispatchDigitComparisonPurchases(existing, executionSettingsRef.current, client, digitComparisonHistoryRef.current.slice(-1_000).reduce((counts, digit) => { counts[digit] += 1; return counts; }, Array(10).fill(0) as number[]), feedGeneration);
      }
      return;
    }
    if (digitComparisonScanStartedRef.current) return;
    const sample = digitComparisonHistoryRef.current.slice(-1_000);
    if (sample.length !== 1_000) return;
    if (!client) {
      setAccountNotice("Sign in to Deriv before running automatic Matches/Differs selection. Market analysis continues.");
      return;
    }
    digitComparisonScanStartedRef.current = true;
    try {
      const counts = Array(10).fill(0) as number[];
      sample.forEach(value => { counts[value] += 1; });
      const settings = executionSettingsRef.current;
      const candidates = settings.contractSide === "Both"
        ? undefined
        : [{ side: settings.contractSide === "Matches" ? "MATCHES" as const : "DIFFERS" as const, digit: settings.comparisonDigit }];
      setAccountNotice("Comparing all available Matches/Differs quotes against the latest 1,000 ticks...");
      const ranked = await client.rankDigitComparisonQuotes(settings.stake, market, counts, candidates);
      if (!runningRef.current || !feedHealthyRef.current || feedGeneration !== marketFeedGenerationRef.current) return;
      const best = ranked[0];
      if (!best) throw new Error("Deriv did not return a usable Matches/Differs quote.");
      digitComparisonSelectionRef.current = best;
      setDigitComparisonSelection(best);
      if (best.expectedProfit <= 0) {
        digitComparisonPurchaseStartedRef.current = true;
        setAccountNotice("No positive expected-value Matches/Differs quote was found. No purchase was placed. Best estimate: " +
          best.side + " digit " + best.digit + " · " + (best.estimatedWinProbability * 100).toFixed(1) +
          "% estimated win · " + best.expectedProfit.toFixed(2) + " expected net per contract.");
        return;
      }
      if (pausedRef.current) {
        setAccountNotice("Selected " + best.side + " digit " + best.digit + ". Purchases are waiting while paused.");
        return;
      }
      digitComparisonPurchaseStartedRef.current = true;
      setAccountNotice("Auto-selected " + best.side + " digit " + best.digit + " · estimated win " +
        (best.estimatedWinProbability * 100).toFixed(1) + "% · expected net " +
        best.expectedProfit.toFixed(2) + " per contract. Sending configured purchase batch.");
      await dispatchDigitComparisonPurchases(best, settings, client, counts, feedGeneration);
    } catch (error) {
      digitComparisonScanStartedRef.current = false;
      setAccountNotice(error instanceof Error ? error.message : "Automatic Matches/Differs selection failed.");
    }
  };

  const considerEntry = (digit: number, runtime: Runtime) => {
    if (!feedHealthyRef.current || (!runningRef.current && !swiEnabledRef.current) || pausedRef.current) return;
    const settings = executionSettingsRef.current;
    if (swiEnabledRef.current && swiEntryReadyRef.current) return;
    // SWI uses the shared entry-pattern evaluator with adaptive direction changes disabled; runSwiBatches owns SWI purchase sequencing.

    if (settings.tradeType !== "Digits" || !["Even / Odd", "Over / Under", "Matches / Differs"].includes(settings.digitContract)) {
      if (!unsupportedModeNoticeRef.current) {
        unsupportedModeNoticeRef.current = true;
        setAccountNotice("Live execution supports Digits · Even/Odd, Over/Under, and Matches/Differs. Other strategy types remain analysis-only.");
      }
      return;
    }
    if (!LIVE_EXECUTION_VERIFIED) {
      if (!unsupportedModeNoticeRef.current) {
        unsupportedModeNoticeRef.current = true;
        setAccountNotice("Live purchases are temporarily disabled while Even/Odd and Over/Under execution are independently verified.");
      }
      return;
    }
    const isOverUnder = settings.digitContract === "Over / Under";
    const isDigitComparison = settings.digitContract === "Matches / Differs";
    if (isDigitComparison) {
      void prepareDigitComparisonRun();
      return;
    }
    if (!isOverUnder && runtime.window.values.length < 1_000) {
      if (!unsupportedModeNoticeRef.current) {
        unsupportedModeNoticeRef.current = true;
        setAccountNotice("Even/Odd entries are waiting for the complete 1,000-tick probability sample.");
      }
      return;
    }
    let lockedSide: TradeSide | null = null;
    let selectedEntryCount: 2 | 3 | 4 = settings.entryCount;
    if (isOverUnder) {
      const selectedSide: OverUnderSide | null = settings.contractSide === "Over 4" ? "OVER_4" : settings.contractSide === "Under 5" ? "UNDER_5" : null;
      if (!["Both", "Over 4", "Under 5"].includes(settings.contractSide)) return;
      const previousDirection = overUnderDirectionLockRef.current;
      const previousStreak = overUnderStreakRef.current;
      const entryCandidates: Array<2 | 3 | 4> = settings.entryMode === "AUTO" ? [2, 3, 4] : [Number(settings.entryMode) as 2 | 3 | 4];
      const evaluated = entryCandidates.map(entryCount => ({
        entryCount,
        decision: evaluateOverUnderEntry({
          digit, entryCount, selectedSide,
          lockedSide: overUnderDirectionLockRef.current, streak: previousStreak,
          ready: runtime.window.ready, leader: runtime.window.snapshot().overUnder?.leader,
          values: runtime.window.values,
        }, !swiEnabledRef.current),
      }));
      const qualified = evaluated.find(item => item.decision.shouldBuy);
      const chosen = qualified ?? evaluated[0];
      const decision = chosen.decision;
      selectedEntryCount = chosen.entryCount;
      currentOpportunityTriggerRef.current = selectedEntryCount;
      currentOpportunityEvaluatedDirectionRef.current = decision.lockedSide;
      currentOpportunityEvaluatedStrategyRef.current = "OVER_UNDER";
      overUnderDirectionLockRef.current = decision.lockedSide;
      overUnderStreakRef.current = decision.streak;
      setDisplayDirection(decision.lockedSide);
      setDisplayStreak(decision.streak);
      if (decision.lockedSide && decision.lockedSide !== previousDirection) recordDecision({
        title: swiEnabledRef.current ? "SWI direction locked" : "Over/Under direction updated",
        detail: swiEnabledRef.current
          ? "SWI keeps this initially selected direction fixed for the entire session."
          : "The automatic direction changed after the opposite side showed confirmed momentum.",
        status: "INFO",
        metrics: swiEnabledRef.current ? ["No automatic direction switching during SWI"] : ["40/50/100/200-tick windows are not direction-switch gates; the separate Even/Odd 40% and Over/Under 42% purchase floors still check all six windows", "1,000-tick baseline retained"],
      });
      if (decision.streak.count > 0 && decision.streak.count !== previousStreak.count) recordDecision({
        title: "Opposite streak progressing",
        detail: decision.streak.count + " consecutive " + (decision.streak.side ?? "—") + " digits observed.",
        status: "INFO",
        metrics: ["Selected direction: " + (decision.lockedSide ?? "waiting"), "Entry mode: " + settings.entryMode, "Latest digit: " + digit],
      });
      const returnedToLockedSide = previousDirection && previousStreak.side !== null &&
        previousStreak.side !== previousDirection &&
        (digit > 4 ? "OVER_4" : "UNDER_5") === previousDirection;
      if (decision.shouldBuy && decision.lockedSide && returnedToLockedSide) {
        const greenBlue = getGreenBlueMomentum(runtime.window.values);
        if (greenBlue.status === "CONFLICT") {
          recordDecision({
            title: "Entry avoided · Green/Blue conflict",
            detail: "The two strongest digits are both gaining, but they belong to opposite Over/Under sides. Conflicting strong-digit momentum: no purchase was sent for this candidate.",
            status: "BLOCK",
            metrics: [
              "Green: digit " + greenBlue.green.digit + " · " + greenBlue.green.side + " · " + (greenBlue.green.changePp >= 0 ? "+" : "") + greenBlue.green.changePp.toFixed(1) + " pp",
              "Blue: digit " + greenBlue.blue.digit + " · " + greenBlue.blue.side + " · " + (greenBlue.blue.changePp >= 0 ? "+" : "") + greenBlue.blue.changePp.toFixed(1) + " pp",
              "Compared latest 50 ticks with preceding 50",
            ],
          });
          return;
        }
      }
      if (decision.shouldBuy && decision.lockedSide && returnedToLockedSide) {
        const momentum = getOverUnderMomentum(runtime.window.values, decision.lockedSide);
        recordDecision({
          title: "Over/Under entry candidate qualified",
          detail: "The configured opposite streak completed and the first return digit arrived. The candidate passed the Green/Blue conflict check; other momentum readings are context.",
          status: "PASS",
          metrics: [
            "Direction: " + decision.lockedSide,
            "Opposite streak: " + selectedEntryCount + " ticks",
            ...(momentum ? [
              "20 ticks · primary: " + (momentum.window20Share * 100).toFixed(1) + "%",
              "30 ticks · support: " + (momentum.window30Share * 100).toFixed(1) + "%",
              "40 ticks · context: " + (momentum.window40Share * 100).toFixed(1) + "%",
              "Acceleration: " + (momentum.changePp >= 0 ? "+" : "") + momentum.changePp.toFixed(1) + " pp",
              "50 ticks · context only: " + (momentum.window50Share * 100).toFixed(1) + "%",
            ] : ["Momentum evidence: collecting 50 ticks"]),
          ],
        });
      }
      if (!decision.shouldBuy || !decision.lockedSide) return;
      lockedSide = decision.lockedSide;
    } else {
      const selectedSide: DigitSide | null = settings.contractSide === "Even" ? "EVEN" : settings.contractSide === "Odd" ? "ODD" : null;
      if (!["Both", "Even", "Odd"].includes(settings.contractSide)) return;
      const previousDirection = evenOddDirectionLockRef.current;
      const previousStreak = evenOddStreakRef.current;
      const previousStreakCount = previousStreak.count;
      const entryCandidates: Array<2 | 3 | 4> = settings.entryMode === "AUTO"
        ? [2, 3, 4]
        : [Number(settings.entryMode) as 2 | 3 | 4];
      const priorStreak = evenOddStreakRef.current;
      const evaluated = entryCandidates.map(entryCount => ({
        entryCount,
        decision: evaluateEvenOddEntry({
          digit, entryCount, selectedSide,
          lockedSide: evenOddDirectionLockRef.current, streak: priorStreak,
          ready: runtime.window.ready, leader: runtime.window.snapshot().evenOdd?.leader,
          values: runtime.window.values,
        }, !swiEnabledRef.current),
      }));
      const qualified = evaluated.find(item => item.decision.shouldBuy);
      const chosen = qualified ?? evaluated[0];
      const decision = chosen.decision;
      selectedEntryCount = chosen.entryCount;
      currentOpportunityTriggerRef.current = selectedEntryCount;
      currentOpportunityEvaluatedDirectionRef.current = decision.lockedSide;
      currentOpportunityEvaluatedStrategyRef.current = "EVEN_ODD";
      evenOddDirectionLockRef.current = decision.lockedSide;
      evenOddStreakRef.current = decision.streak;
      setDisplayDirection(decision.lockedSide);
      setDisplayStreak(decision.streak);
      if (decision.lockedSide && decision.lockedSide !== previousDirection) recordDecision({
        title: swiEnabledRef.current ? "SWI direction locked" : "Direction updated",
        detail: swiEnabledRef.current
          ? "SWI keeps this initially selected direction fixed for the entire session."
          : "Automatic direction changed to " + decision.lockedSide + " after the adaptive reversal check.",
        status: "INFO",
        metrics: swiEnabledRef.current ? ["No automatic direction switching during SWI"] : ["Opposite side above 50% in 20 and 30 ticks + non-negative newest-20 change", "40/50/100/200 windows are not direction-switch gates; the separate Even/Odd 40% and Over/Under 42% purchase floors check all six windows", "1,000-tick context retained"],
      });
      if (decision.streak.count > 0 && decision.streak.count <= (settings.entryMode === "AUTO" ? 4 : selectedEntryCount) && decision.streak.count !== previousStreakCount) recordDecision({ title: decision.shouldBuy ? "Entry pattern qualified" : "Opposite streak progressing", detail: decision.streak.count + " consecutive " + (decision.streak.side ?? "—") + " digits observed.", status: decision.shouldBuy ? "PASS" : "INFO", metrics: ["Entry configured: " + settings.entryMode, "Latest digit: " + digit] });
      const returnedToLockedSide = previousDirection && previousStreak.side !== null &&
        previousStreak.side !== previousDirection &&
        (digit % 2 === 0 ? "EVEN" : "ODD") === previousDirection;
      if (!decision.shouldBuy && decision.lockedSide && returnedToLockedSide) {
        const momentum = getParityMomentum(runtime.window.values, decision.lockedSide);
        if (momentum && !momentum.gaining) {
          const failedChecks = [
            ...(momentum.window20Share <= 0.5 ? ["20-tick share is " + (momentum.window20Share * 100).toFixed(1) + "% (must be above 50.0%)"] : []),
            ...(momentum.window30Share <= 0.5 ? ["30-tick share is " + (momentum.window30Share * 100).toFixed(1) + "% (must be above 50.0%)"] : []),
            ...(momentum.window40Share <= 0.5 ? ["40-tick share is " + (momentum.window40Share * 100).toFixed(1) + "% (must be above 50.0%)"] : []),
            ...(momentum.changePp < 0 ? ["newest 20 is " + Math.abs(momentum.changePp).toFixed(1) + " percentage points below the preceding 30"] : []),
          ];
          recordDecision({
            title: "Return touch blocked · " + failedChecks.length + " momentum check" + (failedChecks.length === 1 ? "" : "s") + " failed",
            detail: decision.lockedSide + " return digit arrived after the opposite streak, but this gate rejected it because: " + failedChecks.join("; ") + ".",
            status: "BLOCK",
            metrics: [
              "20 ticks: " + (momentum.window20Share * 100).toFixed(1) + "% · " + (momentum.window20Share > 0.5 ? "PASS" : "FAIL"),
              "30 ticks: " + (momentum.window30Share * 100).toFixed(1) + "% · " + (momentum.window30Share > 0.5 ? "PASS" : "FAIL"),
              "40 ticks: " + (momentum.window40Share * 100).toFixed(1) + "% · " + (momentum.window40Share > 0.5 ? "PASS" : "FAIL"),
              "Newest 20 vs preceding 30: " + (momentum.changePp >= 0 ? "+" : "") + momentum.changePp.toFixed(1) + " pp · " + (momentum.changePp >= 0 ? "PASS" : "FAIL"),
              "50 ticks: " + (momentum.window50Share * 100).toFixed(1) + "% · context only, not a gate",
            ],
          });
        }
      }
      if (!decision.shouldBuy || !decision.lockedSide) return;
      lockedSide = decision.lockedSide;
    }
    unsupportedModeNoticeRef.current = false;
    if (!lockedSide) return;

    // Normal Run only: immediately block when BOTH the newest 20- and
    // 30-tick windows show opposing parity above 50% and gaining.
    // Longer windows are diagnostic only and cannot override this veto.
    // SWI and Over/Under retain their existing independent execution paths.
    if (!swiEnabledRef.current && (lockedSide === "EVEN" || lockedSide === "ODD")) {
      const protection = assessParityPurchaseMomentum(runtime.window.values, lockedSide);
      if (protection.ready && protection.blocked) {
        const metrics = protection.windows.map(item =>
          item.size + " ticks · selected " + (item.selectedShare * 100).toFixed(1) +
          "% · opposite " + (item.oppositeShare * 100).toFixed(1) +
          "% · selected change " + (item.selectedChangePp >= 0 ? "+" : "") +
          item.selectedChangePp.toFixed(1) + " pp"
        );
        recordDecision({
          title: "Entry skipped · opposing parity gaining across windows",
          detail: "The opposing parity is above 50% and gaining in BOTH the latest 20- and 30-tick windows. Longer windows cannot override this safety block. No Even/Odd purchase was sent.",
          status: "BLOCK",
          metrics: ["Intended direction: " + lockedSide, "Opposing direction: " + (lockedSide === "EVEN" ? "ODD" : "EVEN"), ...metrics, "Purchase: not sent"],
        });
        setAccountNotice("Entry skipped · opposing parity is gaining across short and longer windows. Waiting for momentum to improve.");
        return;
      }
    }

    // Entry-pattern qualification is necessary but not sufficient: every
    // Every monitored window must meet the strategy-specific floor before an automatic purchase:
    // Even/Odd = 40%; Over/Under remains 42%. This also applies to the first SWI batch.
    const minimumMomentumPercent = lockedSide === "EVEN" || lockedSide === "ODD" ? 40 : 42;
    const momentumFloor = assessEntryMomentumFloor(runtime.window.values, lockedSide as DigitSide | OverUnderSide, minimumMomentumPercent);
    if (!momentumFloor.ready || momentumFloor.failures.length > 0) {
      const unavailable = momentumFloor.unavailableWindows;
      const failures = momentumFloor.failures;
      if (unavailable.length > 0) {
        recordDecision({
          title: "Entry blocked · momentum windows not ready",
          detail: "The entry pattern qualified, but the 1,000-tick baseline and all six rolling momentum windows must be available before a purchase can be considered.",
          status: "BLOCK",
          metrics: ["Selected side: " + lockedSide, "Waiting for windows: " + unavailable.map(size => size + " ticks").join(", "), "Minimum required: " + minimumMomentumPercent.toFixed(1) + "% in every window", "Purchase: not sent"],
        });
        setAccountNotice("Entry blocked · waiting for the complete 1,000/200/100/50/40/30/20-tick windows. No purchase sent.");
      } else {
        recordDecision({
          title: "Entry blocked · below minimum momentum floor",
          detail: lockedSide + " fell below " + minimumMomentumPercent + "% in " + failures.map(item => item.window + "-tick (" + item.percent.toFixed(1) + "%)").join(", ") + ". Every monitored window must be at least " + minimumMomentumPercent + "%.",
          status: "BLOCK",
          metrics: [
            "Selected side: " + lockedSide,
            ...ENTRY_MOMENTUM_WINDOWS.map(size => {
              const sample = runtime.window.values.slice(-size);
              const count = sample.filter(value => lockedSide === "EVEN" || lockedSide === "ODD"
                ? (value % 2 === 0 ? "EVEN" : "ODD") === lockedSide
                : (value > 4 ? "OVER_4" : "UNDER_5") === lockedSide).length;
              return size + " ticks: " + (count / size * 100).toFixed(1) + "%";
            }),
            "Required: at least 42.0% in every window",
            "Purchase: not sent",
          ],
        });
        setAccountNotice("Entry blocked · " + failures.map(item => item.window + "-tick " + item.percent.toFixed(1) + "%").join(", ") + " · selected side must be at least " + minimumMomentumPercent + "% in the 1,000-tick baseline and every rolling window.");
      }
      return;
    }
    if (swiEnabledRef.current) {
      const fixedDirection = swiDirectionRef.current;
      if (fixedDirection && fixedDirection !== lockedSide) {
        if (fixedDirection === "EVEN" || fixedDirection === "ODD") {
          evenOddDirectionLockRef.current = fixedDirection;
          evenOddStreakRef.current = { side: null, count: 0 };
        } else if (fixedDirection === "OVER_4" || fixedDirection === "UNDER_5") {
          overUnderDirectionLockRef.current = fixedDirection;
          overUnderStreakRef.current = { side: null, count: 0 };
        } else {
          recordDecision({ title: "SWI stopped · Unsupported direction", detail: "SWI only accepts Even/Odd and Over/Under directions.", status: "BLOCK" });
          stopSwi();
          setAutoRunEnabled(false);
          return;
        }
        setDisplayDirection(fixedDirection);
        setDisplayStreak({ side: null, count: 0 });
        recordDecision({ title: "SWI direction change blocked", detail: "A direction change was rejected. SWI remains locked to its starting direction.", status: "BLOCK", metrics: ["No direction switch", "No purchase sent for this mismatched signal"] });
        setAccountNotice("SWI direction lock blocked a changed entry side. The original direction remains active.");
        return;
      }
      swiDirectionRef.current ??= lockedSide;
      swiEntryCountRef.current = selectedEntryCount;
      swiEntryReadyRef.current = true;
      setAccountNotice("SWI · Entry trigger qualified for " + (lockedSide === "EVEN" ? "Even" : lockedSide === "ODD" ? "Odd" : lockedSide === "OVER_4" ? "Over 4" : "Under 5") + ". Preparing the first batch.");
      return;
    }
    const signalId = crypto.randomUUID();
    const opportunityCandidate = currentOpportunityCandidatesRef.current.find(candidate =>
      candidate.strategy === (isOverUnder ? "OVER_UNDER" : "EVEN_ODD") &&
      candidate.direction === lockedSide && candidate.trigger_count === selectedEntryCount);
    if (opportunityCandidate) detectedOpportunityIdsRef.current.add(opportunityCandidate.candidate_id);
    signalOpportunityRef.current.set(signalId, {
      candidateId: opportunityCandidate?.candidate_id ?? null,
      strategy: executionSettingsRef.current.digitContract === "Even / Odd" ? "EVEN_ODD"
        : executionSettingsRef.current.digitContract === "Over / Under" ? "OVER_UNDER" : null,
      direction: lockedSide,
      triggerCount: selectedEntryCount,
      candidateTickSequence: opportunityCandidate?.tick_sequence ?? null,
      candidateObservedAt: opportunityCandidate?.observed_at ?? null,
    });
    if (signalOpportunityRef.current.size > 5_000) signalOpportunityRef.current.delete(signalOpportunityRef.current.keys().next().value as string);
    recorderRef.current?.recordEvent("signal_detected", {
      signal_id: signalId,
      opportunity_candidate_id: opportunityCandidate?.candidate_id ?? null,
      candidate_tick_sequence: opportunityCandidate?.tick_sequence ?? null,
      candidate_observed_at: opportunityCandidate?.observed_at ?? null,
      market_symbol: marketRef.current,
      strategy: isOverUnder ? "OVER_UNDER" : "EVEN_ODD",
      direction: lockedSide,
      entry_streak: selectedEntryCount,
      entry_mode: executionSettingsRef.current.entryMode,
      latest_digit: digit,
      tick_sequence: runTickSequenceRef.current,
      window_sample_size: runtime.window.size,
      execution_mode: executionModeRef.current,
      purchases_per_signal: executionSettingsRef.current.purchasesPerSignal,
      account_connected: tradingStatusRef.current === "CONNECTED",
      account_type: accountTypeRef.current,
      feed_status: feedHealthyRef.current ? "CONNECTED" : "NOT_CONNECTED",
      ...(isOverUnder ? {} : { market_snapshot: researchMarketSnapshot(marketRef.current) }),
      windows: Object.fromEntries([20, 30, 40, 50, 100, 200, 1000].map(size => {
        const sample = runtime.window.values.slice(-size);
        const selected = sample.filter(value => lockedSide === "EVEN" || lockedSide === "ODD"
          ? (value % 2 === 0 ? "EVEN" : "ODD") === lockedSide
          : (value > 4 ? "OVER_4" : "UNDER_5") === lockedSide).length;
        return [String(size), { sample_size: sample.length, selected_count: selected, selected_pct: sample.length ? Number((selected / sample.length * 100).toFixed(3)) : null }];
      })),
    });
    if (!isOverUnder) {
      if (evenOddPurchasePendingRef.current) {
        recorderRef.current?.recordEvent("opportunity_evaluated", {
          candidate_id: opportunityCandidate?.candidate_id ?? null,
          signal_id: signalId,
          research_stage: "pre_purchase_gate", bot_signal_detected: true,
          decision_status: "BLOCK",
          reason_code: "purchase_already_pending",
          reason_title: "Signal not dispatched · another purchase batch is pending",
          reason_detail: "The live purchase-pending guard was already active when this signal arrived.",
          market_snapshot: researchMarketSnapshot(marketRef.current),
          execution_mode: executionModeRef.current,
        });
        return;
      }
      const client = tradingRef.current;
      if (!client) {
        recorderRef.current?.recordEvent("opportunity_evaluated", {
          candidate_id: opportunityCandidate?.candidate_id ?? null,
          signal_id: signalId,
          research_stage: "pre_purchase_gate", bot_signal_detected: true,
          decision_status: "BLOCK",
          reason_code: "deriv_not_connected",
          reason_title: "Signal qualified · Deriv account not connected",
          reason_detail: "The entry signal was generated, but no Deriv trading client was connected, so no proposal or purchase request could be sent.",
          market_snapshot: researchMarketSnapshot(marketRef.current),
          account_connected: false,
          execution_mode: executionModeRef.current,
        });
        setAccountNotice("Sign in to Deriv to place purchases. Your live analysis is continuing.");
        return;
      }
      const probabilitySample = runtime.window.values.slice(-1_000);
      if (probabilitySample.length !== 1_000) {
        recorderRef.current?.recordEvent("opportunity_evaluated", {
          candidate_id: opportunityCandidate?.candidate_id ?? null,
          signal_id: signalId,
          research_stage: "pre_purchase_gate", bot_signal_detected: true,
          decision_status: "BLOCK",
          reason_code: "probability_sample_incomplete",
          reason_title: "Signal qualified · 1,000-tick sample incomplete",
          reason_detail: "The signal was observed, but the purchase estimator did not receive a complete 1,000-tick sample.",
          sample_size: probabilitySample.length,
          required_sample_size: 1_000,
          market_snapshot: researchMarketSnapshot(marketRef.current),
        });
        setAccountNotice("Even/Odd purchase is waiting for a complete 1,000-tick probability sample.");
        return;
      }
      evenOddPurchasePendingRef.current = true;
      const signalGeneration = evenOddRunGenerationRef.current;
      void dispatchEvenOddPurchases(lockedSide as DigitSide, { ...executionSettingsRef.current, entryCount: selectedEntryCount }, client, probabilitySample, signalGeneration, swiEnabledRef.current ? "SWI" : "AUTO", signalId)
        .catch(error => {
          const message = error instanceof Error ? error.message : "Even/Odd edge assessment failed.";
          const signalContext = signalId ? signalOpportunityRef.current.get(signalId) : undefined;
          recorderRef.current?.recordEvent("opportunity_evaluated", {
            candidate_id: signalContext?.candidateId ?? null, signal_id: signalId,
            research_stage: "purchase_assessment_failed", bot_signal_detected: true,
            decision_status: "BLOCK", reason_code: "purchase_assessment_failed",
            reason_title: "Purchase assessment failed",
            reason_detail: message, direction: lockedSide, trigger_count: selectedEntryCount,
            market_snapshot: researchMarketSnapshot(marketRef.current),
          });
          recordDecision({ title: "Purchase not taken", detail: message, status: "BLOCK" });
          setAccountNotice(message);
        })
        .finally(() => {
          if (signalGeneration === evenOddRunGenerationRef.current) evenOddPurchasePendingRef.current = false;
        });
      return;
    }
    const client = tradingRef.current;
    if (!client) {
      setAccountNotice("Sign in to Deriv to place purchases. Your live analysis is continuing.");
      return;
    }
    const signalSettings = executionSettingsRef.current;
    const quantity = Math.max(1, Math.min(100, Math.floor(signalSettings.purchasesPerSignal || 1)));
    const mode = executionModeRef.current;
    const placePurchase = (purchaseIndex: number) => {
      if (!feedHealthyRef.current) throw new Error("Market data is recovering. Waiting for fresh ticks.");
      return isOverUnder
        ? client.buyOverUnder(lockedSide as OverUnderSide, signalSettings.stake, market, swiEnabledRef.current ? "SWI" : "AUTO", signalId, purchaseIndex, quantity)
        : client.buyEvenOdd(lockedSide as DigitSide, signalSettings.stake, market, swiEnabledRef.current ? "SWI" : "AUTO", signalId, purchaseIndex, quantity);
    };
    const runSignalPurchases = async () => {
      if (mode === "FAST") {
        setPendingPurchaseRequests(previous => previous + quantity);
        const requests = Array.from({ length: quantity }, async (_, index) => {
          try { await placePurchase(index); }
          catch (error) {
            const message = error instanceof Error ? error.message : "Deriv purchase could not be confirmed.";
            setAccountNotice("FAST purchase " + (index + 1) + "/" + quantity + " failed: " + message);
          } finally { setPendingPurchaseRequests(previous => Math.max(0, previous - 1)); }
        });
        void Promise.all(requests);
      } else {
        for (let index = 0; index < quantity; index += 1) {
          if (!feedHealthyRef.current || !runningRef.current || pausedRef.current) break;
          try {
            const contractId = await placePurchase(index);
            await client.waitForContractSettlement(contractId);
          } catch (error) {
            setAccountNotice(error instanceof Error ? error.message : "Deriv purchase could not be completed.");
            break;
          }
        }
      }
    };
    void runSignalPurchases().catch(error => setAccountNotice(error instanceof Error ? error.message : "Purchase batch failed."));
  };

  const manualBuyOverUnder = (side: OverUnderSide) => {
    if (manualPurchasePendingRef.current) return;
    const client = tradingRef.current;
    if (!client || tradingStatusRef.current !== "CONNECTED") {
      setAccountNotice("Sign in to Deriv before placing a manual purchase.");
      return;
    }
    const settings = executionSettingsRef.current;
    const stake = settings.stake;
    const quantity = Math.max(1, Math.min(100, Math.floor(settings.purchasesPerSignal || 1)));
    const label = side === "OVER_4" ? "Over 4" : "Under 5";
    manualPurchasePendingRef.current = true;
    setManualPurchasePending(true);
    setPendingPurchaseRequests(previous => previous + quantity);
    setAccountNotice("Sending " + quantity + " manual " + label + " purchase(s)...");
    // Launch the configured manual Over/Under requests without blocking the UI.
    // Each request still waits for its own proposal and buy confirmation.
    const requests = Array.from({ length: quantity }, async (_, index) => {
      try {
        await client.buyOverUnder(side, stake, market, "MANUAL");
      } catch (error) {
        const message = error instanceof Error ? error.message : "Manual purchase could not be confirmed.";
        setAccountNotice("Manual " + label + " purchase " + (index + 1) + "/" + quantity + " failed: " + message);
      } finally {
        setPendingPurchaseRequests(previous => Math.max(0, previous - 1));
      }
    });
    void Promise.all(requests).finally(() => {
      manualPurchasePendingRef.current = false;
      setManualPurchasePending(false);
    });
  };

  const showRuntime = (runtime: Runtime) => {
    const next = runtime.window.snapshot();
    setSnapshot(next);
    setTickCount(runtime.window.size);
    const digitTotals = Array(10).fill(0) as number[];
    runtime.window.values.forEach((digit) => { digitTotals[digit] += 1; });
    setDigitCounts(digitTotals);
  };
  const reportFeedStatus = (status: FeedStatus, message?: string) => {
    const wasHealthy = feedHealthyRef.current;
    feedHealthyRef.current = status === "CONNECTED";
    if (status === "CONNECTED" || status === "CONNECTING" || status === "DISCONNECTED") {
      feedPersistentErrorRef.current = false;
    }
    if (status === "ERROR") feedPersistentErrorRef.current = true;
    if (wasHealthy && status !== "CONNECTED") {
      // Invalidate quote work while the public feed is unavailable. Preserve run/SWI
      // state and open contracts so eligible processing can resume on recovered ticks.
      marketFeedGenerationRef.current += 1;
      evenOddRunGenerationRef.current += 1;
    }
    if (feedStatusTimerRef.current) clearTimeout(feedStatusTimerRef.current);
    feedStatusTimerRef.current = null;
    if (status === "RECONNECTING") {
      if (feedPersistentErrorRef.current) {
        setDisplayFeedStatus("ERROR");
        return;
      }
      setFeedMessage("");
      setDisplayFeedStatus(null);
      feedStatusTimerRef.current = setTimeout(() => {
        feedStatusTimerRef.current = null;
        setFeedMessage(message ?? "");
        setDisplayFeedStatus("RECONNECTING");
      }, 3_000);
    } else {
      setFeedMessage(message ?? "");
      setDisplayFeedStatus(status);
    }
  };

  // SWI uses the configured entry trigger and dispatches each configured batch.
  // Every confirmed contract is monitored independently; the next batch waits
  // until all contracts in the current batch have settled.
  const stopSwi = () => {
    swiEnabledRef.current = false;
    swiGenerationRef.current += 1;
    swiDirectionRef.current = null;
    swiEntryReadyRef.current = false;
    swiLossControlRef.current = { state: "NORMAL", warningStreak: 0, sustainedPauseStreak: 0, suddenPauseStreak: 0, recoveryStreak: 0 };
  };

  // SWI-only Even/Odd exposure control. This observes rolling parity windows;
  // it never changes the configured 2/3/4/AUTO entry trigger or locked direction.
  const updateSwiLossControl = (runtime: Runtime) => {
    if (!swiEnabledRef.current || (swiDirectionRef.current !== "EVEN" && swiDirectionRef.current !== "ODD")) return;
    const selectedEven = swiDirectionRef.current === "EVEN";
    const values = runtime.window.values;
    const selectedShare = (size: number): number | null => {
      const sample = values.slice(-size);
      if (sample.length < size) return null;
      const selectedCount = sample.filter(digit => selectedEven ? digit % 2 === 0 : digit % 2 !== 0).length;
      return selectedCount / size * 100;
    };
    const shares = new Map<number, number | null>([5, 10, 15, 20, 30, 40, 50].map(size => [size, selectedShare(size)] as [number, number | null]));
    if ([...shares.values()].some(value => value === null)) return;
    const pct = (size: number) => shares.get(size)! as number;
    const opposite = (size: number) => 100 - pct(size);
    const control = swiLossControlRef.current;

    if (control.state === "PAUSED") {
      const recoveryReady =
        pct(5) > 50 && pct(10) > 50 && pct(15) > 50 && pct(20) > 50 && pct(30) > 50 &&
        pct(40) >= 45 && pct(50) >= 45 &&
        opposite(40) <= 55 && opposite(50) <= 55;
      control.recoveryStreak = recoveryReady ? control.recoveryStreak + 1 : 0;
      if (recoveryReady && control.recoveryStreak >= 5) {
        control.state = "NORMAL";
        control.warningStreak = 0;
        control.sustainedPauseStreak = 0;
        control.suddenPauseStreak = 0;
        control.recoveryStreak = 0;
        setAccountNotice("SWI loss control · Recovery confirmed across 5/10/15/20/30/40/50 windows for 5 consecutive tick updates. Resuming new batches in the original locked direction.");
      }
      return;
    }

    const microOpposition = opposite(5) > 50;
    const shortOpposition = opposite(10) > 50 && opposite(15) > 50;
    control.warningStreak = shortOpposition ? control.warningStreak + 1 : 0;
    const mediumOpposingWindows = [20, 30, 40, 50].filter(size => opposite(size) > 50).length;
    const sustainedOpposition = mediumOpposingWindows >= 3 && (opposite(40) > 50 || opposite(50) > 50);
    control.sustainedPauseStreak = sustainedOpposition ? control.sustainedPauseStreak + 1 : 0;
    const suddenOpposition = opposite(10) >= 60 && opposite(15) >= 60 && (opposite(20) > 50 || opposite(30) > 50);
    control.suddenPauseStreak = suddenOpposition ? control.suddenPauseStreak + 1 : 0;

    if (control.sustainedPauseStreak >= 3 || control.suddenPauseStreak >= 2) {
      control.state = "PAUSED";
      control.recoveryStreak = 0;
      setAccountNotice("SWI loss control · PAUSED. Opposing pressure confirmed across the rolling parity windows. No new batches or recovery purchases will be sent; already-purchased contracts continue to settle.");
    } else if ((microOpposition || control.warningStreak >= 2) && control.state !== "WARNING") {
      control.state = "WARNING";
      setAccountNotice(microOpposition
        ? "SWI loss control · " + (opposite(5) >= 60 ? "STRONG EARLY WARNING" : "EARLY WARNING") + ". The 5-tick window shows opposing parity " + opposite(5).toFixed(1) + "%. This window cannot pause SWI by itself; the 10/15 and medium windows remain the purchase-pause gates."
        : "SWI loss control · WARNING. Both 10- and 15-tick windows show opposing parity above 50% for two consecutive updates. SWI can continue for now.");
    } else if (!microOpposition && !shortOpposition && control.state === "WARNING") {
      control.state = "NORMAL";
      setAccountNotice("SWI loss control · NORMAL. The short-window opposing pressure warning has cleared.");
    }
  };

  const resolveSwiDirection = (settings: ExecutionSettings, runtime: Runtime): TradeSide | null => {
    if (settings.digitContract === "Over / Under") {
      if (settings.contractSide === "Over 4") return "OVER_4";
      if (settings.contractSide === "Under 5") return "UNDER_5";
      if (!runtime.window.ready) return null;
      const leader = runtime.window.snapshot().overUnder?.leader;
      return leader === "OVER_4" || leader === "UNDER_5" ? leader : null;
    }
    if (settings.digitContract === "Even / Odd") {
      if (settings.contractSide === "Even") return "EVEN";
      if (settings.contractSide === "Odd") return "ODD";
      if (!runtime.window.ready) return null;
      return getInitialParityLeader(runtime.window.values);
    }
    return null;
  };

  const runSwiBatches = async (generation: number, runtime: Runtime, settings: ExecutionSettings) => {
    while (swiBatchLoopRunningRef.current) await new Promise(resolve => window.setTimeout(resolve, 25));
    if (!swiEnabledRef.current || generation !== swiGenerationRef.current) return;
    swiBatchLoopRunningRef.current = true;
    try {
      const quantity = Math.max(1, Math.min(100, Math.floor(settings.purchasesPerSignal || 1)));
      const initialRuns = Math.max(1, Math.min(10, Math.floor(settings.swiRuns || 3)));
      const startingBalance = swiStartingBalanceRef.current;
      if (startingBalance === null || !Number.isFinite(startingBalance)) throw new Error("Starting account balance is unavailable.");
      setAccountNotice("SWI ON · Waiting for the selected " + settings.entryMode + " opposite-streak then return-touch entry. " + quantity + " purchases per batch · " + initialRuns + " initial batches.");
      while (swiEnabledRef.current && generation === swiGenerationRef.current && !swiEntryReadyRef.current) await new Promise(resolve => window.setTimeout(resolve, 100));
      if (!swiEnabledRef.current || generation !== swiGenerationRef.current) return;
      const side = swiDirectionRef.current;
      if (!side) throw new Error("Entry trigger qualified without a selected direction.");
      const label = side === "OVER_4" ? "Over 4" : side === "UNDER_5" ? "Under 5" : side === "EVEN" ? "Even" : "Odd";
      let completedInitialRuns = 0;
      while (swiEnabledRef.current && generation === swiGenerationRef.current) {
        // A loss-control pause blocks only the next batch. Any batch already
        // submitted is allowed to finish and settle before this gate is reached.
        while (swiEnabledRef.current && generation === swiGenerationRef.current && swiLossControlRef.current.state === "PAUSED") {
          await new Promise(resolve => window.setTimeout(resolve, 100));
        }
        if (!swiEnabledRef.current || generation !== swiGenerationRef.current) break;
        const client = tradingRef.current;
        if (!client || tradingStatusRef.current !== "CONNECTED") throw new Error("Trading session is not connected. No replacement batch was sent.");
        if (!feedHealthyRef.current) { await new Promise(resolve => window.setTimeout(resolve, 250)); continue; }
        setPendingPurchaseRequests(previous => previous + quantity);
        const results = await Promise.allSettled(Array.from({ length: quantity }, async (_, index) => {
          try {
            if (side === "EVEN" || side === "ODD") {
              const sample = runtime.window.values.slice(-1_000);
              const quotes = await client.rankEvenOddQuotes(settings.stake, market, sample, swiEntryCountRef.current, [side as DigitSide], "SWI");
              const quote = quotes[0];
              const allowedNegative = settings.stake * (settings.negativeEvTolerancePercent / 100);
              if (!quote || quote.expectedProfit < -allowedNegative) throw new Error("Even/Odd quote failed the existing historical probability and configured expected-net check.");
              return await client.buyEvenOddFromQuote(quote, "SWI");
            }
            return await client.buyOverUnder(side as OverUnderSide, settings.stake, market, "SWI");
          } catch (error) {
            setAccountNotice("SWI " + label + " purchase " + (index + 1) + "/" + quantity + " failed. No automatic retry will be made.");
            throw error;
          } finally { setPendingPurchaseRequests(previous => Math.max(0, previous - 1)); }
        }));
        const ids = results.filter((item): item is PromiseFulfilledResult<number> => item.status === "fulfilled").map(item => item.value);
        if (ids.length !== quantity) {
          if (ids.length) await Promise.all(ids.map(id => client.waitForContractSettlement(id)));
          throw new Error("Only " + ids.length + "/" + quantity + " purchases were confirmed. Check Transactions before restarting to avoid duplicates.");
        }
        setAccountNotice("SWI · " + label + " batch confirmed (" + quantity + "). Waiting for every contract to settle.");
        await Promise.all(ids.map(id => client.waitForContractSettlement(id)));
        if (!swiEnabledRef.current || generation !== swiGenerationRef.current) break;
        if (completedInitialRuns < initialRuns) completedInitialRuns += 1;
        const currentBalance = balanceRef.current;
        if (currentBalance === null || !Number.isFinite(currentBalance)) throw new Error("Current balance could not be verified after settlement.");
        const drawdown = startingBalance - currentBalance;
        if (settings.lossLimit > 0 && drawdown >= settings.lossLimit) {
          stopSwi(); setAutoRunEnabled(false);
          setAccountNotice("SWI stopped · Loss limit reached. Balance drawdown: " + drawdown.toFixed(2) + ".");
          break;
        }
        const growthTarget = Math.max(0, settings.profitTarget);
        const targetBalance = startingBalance + growthTarget;
        if (completedInitialRuns >= initialRuns && currentBalance >= targetBalance) {
          stopSwi(); setAutoRunEnabled(false);
          setAccountNotice("SWI complete · " + completedInitialRuns + " initial batches finished. Account growth target reached: " + currentBalance.toFixed(2) + " (starting balance " + startingBalance.toFixed(2) + " + target " + growthTarget.toFixed(2) + ").");
          break;
        }
        const nextStage = currentBalance < startingBalance ? "Recovery batch" : "Growth batch";
        setAccountNotice("SWI · " + (completedInitialRuns < initialRuns ? "Initial batch " + (completedInitialRuns + 1) + " of " + initialRuns : nextStage) + " · balance " + currentBalance.toFixed(2) + " / target " + targetBalance.toFixed(2) + " · previous batch settled. Sending next batch.");
      }
    } catch (error) {
      stopSwi(); setAutoRunEnabled(false);
      setAccountNotice("SWI stopped safely · " + (error instanceof Error ? error.message : "Batch execution failed.") + " No automatic retry was made.");
    } finally { swiBatchLoopRunningRef.current = false; }
  };

  const connectFeed = () => {
    feedWantedRef.current = true;
    if (!market) return;
    const existing = clientRef.current;
    if (existing?.isActiveFor(market)) return;
    disconnectFeed();
    const runtime = runtimeFor(market);
    showRuntime(runtime);
    const client = new DerivTickClient(
      market,
      (tick) => {
        const digit = extractFinalDigit(tick.quote);
        const tickObservedAt = Date.now();
        if (lastResearchTickAtRef.current && tickObservedAt > lastResearchTickAtRef.current) {
          lastResearchTickIntervalRef.current = tickObservedAt - lastResearchTickAtRef.current;
        }
        lastResearchTickAtRef.current = tickObservedAt;
        latestQuoteResearchRef.current = String(tick.quote);
        setLastQuote(tick.quote);
        setRecentParity(items => [...items, digit % 2 === 0 ? "E" : "O"].slice(-100));
        setRecentThreshold(items => [...items, digit < thresholdDigitRef.current ? "U" : digit === thresholdDigitRef.current ? "E" : "O"].slice(-100));
        setRecentMatch(items => [...items, digit === matchDigitRef.current ? "M" : "D"].slice(-100));
        runtime.window.pushDigit(digit);
        updateSwiLossControl(runtime);
        const observedAt = new Date().toISOString();
        if (runningRef.current && !swiEnabledRef.current) {
          runTickSequenceRef.current += 1;
          const tickSequence = runTickSequenceRef.current;
          recorderRef.current?.recordTick({
            marketSymbol: marketRef.current,
            ticks: [{ digit, quote: String(tick.quote), observedAt, tick_sequence: tickSequence }],
            windowDigits: [],
            windowSnapshot: {},
          });
          const observed = opportunityObserverRef.current.observe({ marketSymbol: marketRef.current, digit, quote: String(tick.quote), observedAt, tickSequence, values: runtime.window.values });
          observed.events.forEach(event => recorderRef.current?.recordEvent(event.eventType, {
            ...event.payload,
            live_settings: {
              entry_mode: executionSettingsRef.current.entryMode,
              entry_count: executionSettingsRef.current.entryCount,
              digit_contract: executionSettingsRef.current.digitContract,
              contract_side: executionSettingsRef.current.contractSide,
              execution_mode: executionModeRef.current,
              purchases_per_signal: executionSettingsRef.current.purchasesPerSignal,
            },
            run_paused: pausedRef.current,
          }, event.eventAt));
          currentOpportunityCandidatesRef.current = observed.candidates;
          currentOpportunityDecisionsRef.current = [];
          detectedOpportunityIdsRef.current.clear();
          currentOpportunityTriggerRef.current = null;
          currentOpportunityEvaluatedDirectionRef.current = null;
          currentOpportunityEvaluatedStrategyRef.current = null;
        }
        digitComparisonHistoryRef.current.push(digit);
        if (digitComparisonHistoryRef.current.length > 1_000) digitComparisonHistoryRef.current.shift();
        lastDigitRef.current = digit;
        considerEntry(digit, runtime);
        if (currentOpportunityCandidatesRef.current.length && runningRef.current && !swiEnabledRef.current) {
          for (const candidate of currentOpportunityCandidatesRef.current) {
            const appliesToCandidate =
              currentOpportunityEvaluatedStrategyRef.current === candidate.strategy &&
              currentOpportunityEvaluatedDirectionRef.current === candidate.direction &&
              currentOpportunityTriggerRef.current === candidate.trigger_count;
            const decision = appliesToCandidate ? currentOpportunityDecisionsRef.current[currentOpportunityDecisionsRef.current.length - 1] : undefined;
            const signalDetected = detectedOpportunityIdsRef.current.has(candidate.candidate_id);
            const reasonCode = signalDetected ? "signal_detected"
              : pausedRef.current ? "run_paused"
              : !appliesToCandidate ? "not_selected_by_live_entry_evaluator"
              : decision?.title.startsWith("Entry blocked · below minimum momentum floor") ? "below_minimum_momentum_floor"
              : decision?.title.startsWith("Entry blocked · momentum windows not ready") ? "momentum_windows_not_ready"
              : decision?.title.startsWith("Return touch skipped · momentum not confirmed") ? "momentum_not_confirmed"
              : decision ? decision.status.toLowerCase()
              : !feedHealthyRef.current ? "feed_not_ready" : "no_live_signal";
            const decisionMetrics = decision?.metrics ?? [];
            const parsedWindowReadings = decisionMetrics.flatMap(metric => {
              const match = metric.match(/^(\d+)\s*ticks?:\s*([0-9]+(?:\.[0-9]+)?)%$/i);
              return match ? [{ window: Number(match[1]), selected_pct: Number(match[2]) }] : [];
            });
            const thresholdMetric = decisionMetrics.find(metric =>
              /required: at least ([0-9]+(?:\.[0-9]+)?)%|minimum required: ([0-9]+(?:\.[0-9]+)?)%/i.test(metric));
            const thresholdMatch = thresholdMetric?.match(/required: at least ([0-9]+(?:\.[0-9]+)?)%|minimum required: ([0-9]+(?:\.[0-9]+)?)%/i);
            const blockingThreshold = thresholdMatch ? Number(thresholdMatch[1] ?? thresholdMatch[2]) : null;
            const unavailableMetric = decisionMetrics.find(metric => /waiting for windows:/i.test(metric));
            const unavailableWindows = unavailableMetric
              ? [...unavailableMetric.matchAll(/([0-9]+)\s*ticks?/gi)].map(match => Number(match[1]))
              : [];
            recorderRef.current?.recordEvent("opportunity_evaluated", {
              candidate_id: candidate.candidate_id,
              candidate_tick_sequence: candidate.tick_sequence,
              candidate_observed_at: candidate.observed_at,
              candidate_direction: candidate.direction,
              candidate_trigger_count: candidate.trigger_count,
              bot_signal_detected: signalDetected,
              decision_scope: appliesToCandidate ? "MATCHED_LIVE_EVALUATOR" : "NOT_SELECTED_BY_LIVE_EVALUATOR",
              evaluated_strategy: currentOpportunityEvaluatedStrategyRef.current,
              evaluated_direction: currentOpportunityEvaluatedDirectionRef.current,
              evaluated_trigger_count: currentOpportunityTriggerRef.current,
              reason_code: reasonCode,
              reason_title: decision?.title ?? (signalDetected ? "Signal detected" : "No live signal for this candidate"),
              reason_detail: decision?.detail ?? (signalDetected ? "The live entry evaluator generated a signal at this return touch." : "This candidate was observed for research but was not selected by the live entry evaluator."),
              decision_status: decision?.status ?? (signalDetected ? "PASS" : "INFO"),
              decision_metrics: decisionMetrics,
              blocking_window_readings: parsedWindowReadings,
              blocking_threshold_pct: blockingThreshold,
              blocking_failed_windows: blockingThreshold !== null
                ? parsedWindowReadings.filter(reading => reading.selected_pct < blockingThreshold)
                : [],
              blocking_unavailable_windows: unavailableWindows,
              live_entry_mode: executionSettingsRef.current.entryMode,
              live_digit_contract: executionSettingsRef.current.digitContract,
              live_contract_side: executionSettingsRef.current.contractSide,
              execution_mode: executionModeRef.current,
              run_paused: pausedRef.current,
              account_connected: tradingStatusRef.current === "CONNECTED",
              feed_connected: feedHealthyRef.current,
              decision_market_snapshot: researchMarketSnapshot(marketRef.current),
            }, observedAt);
          }
          currentOpportunityCandidatesRef.current = [];
          currentOpportunityDecisionsRef.current = [];
          detectedOpportunityIdsRef.current.clear();
          currentOpportunityTriggerRef.current = null;
          currentOpportunityEvaluatedDirectionRef.current = null;
          currentOpportunityEvaluatedStrategyRef.current = null;
        }
        setLastDigit(digit);
        showRuntime(runtime);
      },
      reportFeedStatus,
      windowSize,
      (history) => {
        // Initial history seeds the rolling window once. Reconnect history is
        // delivered incrementally by DerivTickClient and never replaces it.
        runtime.window.clear();
        const digits = history.map(tick => extractFinalDigit(tick.quote));
        digitComparisonHistoryRef.current = digits.slice(-1_000);
        digits.forEach(digit => runtime.window.pushDigit(digit));
        if (runningRef.current && runtime.window.ready) {
          const settings = executionSettingsRef.current;
          if (settings.tradeType === "Digits" && settings.digitContract === "Over / Under" && !overUnderDirectionLockRef.current && settings.contractSide === "Both") {
            const leader = runtime.window.snapshot().overUnder?.leader;
            if (leader === "OVER_4" || leader === "UNDER_5") { overUnderDirectionLockRef.current = leader; setDisplayDirection(leader); }
          } else if (settings.tradeType === "Digits" && settings.digitContract === "Even / Odd" && !evenOddDirectionLockRef.current && settings.contractSide === "Both") {
            const leader = getInitialParityLeader(runtime.window.values);
            if (leader) { evenOddDirectionLockRef.current = leader; setDisplayDirection(leader); }
          }
        }
        setRecentParity(digits.slice(-100).map(digit => digit % 2 === 0 ? "E" : "O"));
        setRecentThreshold(digits.slice(-100).map(digit => digit < thresholdDigitRef.current ? "U" : digit === thresholdDigitRef.current ? "E" : "O"));
        setRecentMatch(digits.slice(-100).map(digit => digit === matchDigitRef.current ? "M" : "D"));
        const latest = history[history.length - 1];
        if (latest) {
          setLastQuote(latest.quote);
          setLastDigit(digits[digits.length - 1] ?? null);
        }
        showRuntime(runtime);
      },
    );
    ownClient(client);
    client.connect();
  };
  const startRun = () => {
    if (!market) {
      setAccountNotice(marketsLoading ? "Waiting for Deriv market discovery to finish." : "No supported Volatility market is currently available.");
      return;
    }
    evenOddRunGenerationRef.current += 1;
    evenOddPurchasePendingRef.current = false;
    evenOddDirectionLockRef.current = null;
    evenOddStreakRef.current = { side: null, count: 0 };
    overUnderDirectionLockRef.current = null;
    overUnderStreakRef.current = { side: null, count: 0 };
    setDisplayDirection(null);
    setDisplayStreak({ side: null, count: 0 });
    runProfitRef.current = 0;
    digitComparisonSelectionRef.current = null;
    digitComparisonScanStartedRef.current = false;
    digitComparisonPurchaseStartedRef.current = false;
    setDigitComparisonSelection(null);
    unsupportedModeNoticeRef.current = false;
    const runtime = runtimeFor(market);
    opportunityObserverRef.current.reset(runtime.window.values);
    currentOpportunityCandidatesRef.current = [];
    currentOpportunityDecisionsRef.current = [];
    detectedOpportunityIdsRef.current.clear();
    currentOpportunityTriggerRef.current = null;
    currentOpportunityEvaluatedDirectionRef.current = null;
    currentOpportunityEvaluatedStrategyRef.current = null;
    runTickSequenceRef.current = runtime.window.values.length;
    const settings = executionSettingsRef.current;
    const sessionMode = tradingStatusRef.current !== "CONNECTED" ? "analysis" : (accountTypeRef.current ?? "").toLowerCase().includes("real") ? "real_trading" : "demo_trading";
    void recorderRef.current?.startSession({
      marketSymbol: market,
      sessionMode,
      settingsSnapshot: { ...settings, executionMode: executionModeRef.current, derivAccountType: accountTypeRef.current, tradingConnected: tradingStatusRef.current === "CONNECTED", startedAt: new Date().toISOString() },
      initialDigits: [...runtime.window.values],
    });
    if (settings.tradeType === "Digits" && settings.digitContract === "Over / Under") {
      if (settings.contractSide === "Over 4") overUnderDirectionLockRef.current = "OVER_4";
      else if (settings.contractSide === "Under 5") overUnderDirectionLockRef.current = "UNDER_5";
      else if (runtime.window.ready) {
        const leader = runtime.window.snapshot().overUnder?.leader;
        if (leader === "OVER_4" || leader === "UNDER_5") overUnderDirectionLockRef.current = leader;
      }
    } else if (settings.tradeType === "Digits" && settings.digitContract === "Even / Odd") {
      // Both starts from the latest 1,000-tick parity majority. During ordinary Run, auto direction can switch when the opposite side leads in both the latest 20 and 30 ticks and the newest-20 share is not below the preceding-30 share.
      if (settings.contractSide === "Even") evenOddDirectionLockRef.current = "EVEN";
      else if (settings.contractSide === "Odd") evenOddDirectionLockRef.current = "ODD";
      else if (runtime.window.ready) {
        const leader = getInitialParityLeader(runtime.window.values);
        if (leader) evenOddDirectionLockRef.current = leader;
      }
    }
    const initialDirection = settings.tradeType !== "Digits" ? null : settings.digitContract === "Over / Under" ? overUnderDirectionLockRef.current : settings.digitContract === "Even / Odd" ? evenOddDirectionLockRef.current : null;
    setDisplayDirection(initialDirection);
    setDisplayStreak({ side: null, count: 0 });
    setPurchaseControl(false, true);
    connectFeed();
    if (settings.tradeType === "Digits" && settings.digitContract === "Matches / Differs") {
      void prepareDigitComparisonRun();
    }
  };
  const pauseFeed = () => {
    setPurchaseControl(true, true);
    void recorderRef.current?.setStatus("paused");
  };
  const resumeFeed = () => {
    setPurchaseControl(false, true);
    void recorderRef.current?.setStatus("running");
  };
  // Stop ends the run and prevents new entry signals. Requests already in progress may still complete; confirmed contracts are not closed. Public market data remains connected.
  const stopFeed = () => {
    stopSwi();
    setAutoRunEnabled(false);
    evenOddRunGenerationRef.current += 1;
    evenOddPurchasePendingRef.current = false;
    setPurchaseControl(false, false);
    void recorderRef.current?.finishSession("stopped");
  };
  useEffect(() => {
    if (feedWantedRef.current) {
      connectFeed();
    }
  }, [market, windowSize]);
  const changeMarket = (symbol: string) => {
    if (symbol === market) return;
    if (runningRef.current && !swiEnabledRef.current) recorderRef.current?.recordEvent("market_changed", { from: market, to: symbol });
    evenOddRunGenerationRef.current += 1;
    evenOddPurchasePendingRef.current = false;
    evenOddDirectionLockRef.current = null;
    evenOddStreakRef.current = { side: null, count: 0 };
    overUnderDirectionLockRef.current = null;
    overUnderStreakRef.current = { side: null, count: 0 };
    setDisplayDirection(null);
    setDisplayStreak({ side: null, count: 0 });
    digitComparisonHistoryRef.current = [];
    digitComparisonSelectionRef.current = null;
    digitComparisonScanStartedRef.current = false;
    digitComparisonPurchaseStartedRef.current = false;
    setDigitComparisonSelection(null);
    opportunityObserverRef.current.reset(runtimeFor(symbol).window.values);
    lastResearchTickAtRef.current = 0;
    lastResearchTickIntervalRef.current = null;
    latestQuoteResearchRef.current = "";
    currentOpportunityCandidatesRef.current = [];
    currentOpportunityDecisionsRef.current = [];
    detectedOpportunityIdsRef.current.clear();
    currentOpportunityTriggerRef.current = null;
    currentOpportunityEvaluatedDirectionRef.current = null;
    currentOpportunityEvaluatedStrategyRef.current = null;
    disconnectFeed();
    setMarket(symbol);
    setLastDigit(null);
    setLastQuote("—"); setRecentParity([]); setRecentThreshold([]); setRecentMatch([]);
    showRuntime(runtimeFor(symbol));
  };
  const parity = snapshot.evenOdd;
  const underCount = digitCounts.slice(0, thresholdDigit).reduce((a,b)=>a+b,0);
  const equalCount = digitCounts[thresholdDigit] ?? 0;
  const overCount = digitCounts.slice(thresholdDigit+1).reduce((a,b)=>a+b,0);
  const displayedMatchDigit = digitComparisonSelection?.digit ?? matchDigit;
  const matchCount = digitCounts[displayedMatchDigit] ?? 0;
  const total = tickCount;

  return (
    <div className="app-layout relative min-h-dvh w-full min-w-0">
      <main className="shell workspace-main relative m-0 min-h-dvh min-w-0 w-full max-w-none px-3 py-6 md:px-4 xl:px-6">
      <div className="app-sticky-header">
      <header className="topbar flex w-full flex-wrap items-start justify-between gap-3 lg:items-center">
        <div className="brand"><span className="brand-mark">T</span><div><strong>TRICKER</strong><small>MAZIWA TRADERS · EXTREME DIGIT IMBALANCE</small></div></div>
        <div className="topbar-actions flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2"><span className="status" title={feedMessage}><i /> Market data{displayFeedStatus ? " · " + displayFeedStatus.replace("_", " ") : ""}</span><span className="status">Trading · {tradingStatus.replace("_", " ")}{accountBalance ? " · " + accountBalance.value.toFixed(2) + " " + accountBalance.currency : ""}</span>{accountNotice && <span className="deriv-auth-message" role="status">{accountNotice}</span>}<AuthControl /></div>
      </header>
      <nav className="main-tabs flex w-full min-w-0 flex-wrap items-stretch" aria-label="Main sections"><button className={`min-w-0 flex-1 whitespace-normal px-1 py-3 text-xs sm:min-w-[150px] sm:flex-none sm:px-5 sm:text-sm ${activeTab === "builder" ? "selected" : ""}`} onClick={() => setActiveTab("builder")}>Bot Builder</button><button className={`min-w-0 flex-1 whitespace-normal px-1 py-3 text-xs sm:min-w-[150px] sm:flex-none sm:px-5 sm:text-sm ${activeTab === "analyzer" ? "selected" : ""}`} onClick={() => setActiveTab("analyzer")}>Tool Analyzer</button><button className={`min-w-0 flex-1 whitespace-normal px-1 py-3 text-xs sm:min-w-[150px] sm:flex-none sm:px-5 sm:text-sm ${activeTab === "intelligence" ? "selected" : ""}`} onClick={() => setActiveTab("intelligence")}>Live Intelligence</button><button className={`min-w-0 flex-1 whitespace-normal px-1 py-3 text-xs sm:min-w-[150px] sm:flex-none sm:px-5 sm:text-sm ${activeTab === "strategy" ? "selected" : ""}`} onClick={() => setActiveTab("strategy")}>Strategy Builder</button></nav>
      {activeTab === "analyzer" && (
      <section className="analyzer-toolbar flex w-full min-w-0 flex-wrap items-end gap-3 sm:gap-4">
        <label>MARKET<select value={market} disabled={marketsLoading || markets.length === 0} onChange={(e) => changeMarket(e.target.value)}>{!market && <option value="">{marketsLoading ? "Discovering markets..." : "No markets available"}</option>}{markets.map(item => <option key={item.symbol} value={item.symbol}>{item.label}</option>)}</select></label>
        <label>TICK WINDOW<input type="number" min="10" max="100000" step="10" value={windowSizeInput} onChange={e => setWindowSizeInput(e.target.value)} onBlur={() => changeWindowSize(Number(windowSizeInput))} onKeyDown={e => { if (e.key === "Enter") changeWindowSize(Number(windowSizeInput)); }}/></label>
        <span className="analyzer-connection" title={marketDiscoveryError || feedMessage}>{marketsLoading ? "DISCOVERING MARKETS" : marketDiscoveryError ? "MARKET LIST ERROR" : (displayFeedStatus?.replace("_"," ") ?? "")}</span>
      </section>
      )}
      </div>
      <div className={`app-sticky-header-spacer ${activeTab === "analyzer" ? "has-analyzer-toolbar" : ""}`} aria-hidden="true" />
      {activeTab === "strategy" ? <StrategyBuilder client={supabaseReady ? supabase : null} initialError={supabaseInitializationError} /> : activeTab === "builder" ? <BotBuilder market={market} markets={markets} marketsLoading={marketsLoading} initialSettings={executionSettings} matchDigit={matchDigit} onMatchDigitChange={setMatchDigit} onMarketChange={changeMarket} onSaveSettings={(settings) => {
        evenOddRunGenerationRef.current += 1;
        evenOddPurchasePendingRef.current = false;
        setExecutionSettings(settings);
        executionSettingsRef.current = settings;
        evenOddDirectionLockRef.current = null;
        evenOddStreakRef.current = { side: null, count: 0 };
        overUnderDirectionLockRef.current = null;
        overUnderStreakRef.current = { side: null, count: 0 };
        setDisplayDirection(null);
        setDisplayStreak({ side: null, count: 0 });
        setDecisionEvents([]);
        digitComparisonSelectionRef.current = null;
        digitComparisonScanStartedRef.current = false;
        digitComparisonPurchaseStartedRef.current = false;
        setDigitComparisonSelection(null);
      }} /> : activeTab === "intelligence" ? <LiveIntelligence market={market} feedStatus={displayFeedStatus ?? "WAITING"} running={runActive} paused={paused} tickCount={tickCount} windowSize={windowSize} lastDigit={lastDigit} snapshot={snapshot} direction={displayDirection} streak={displayStreak} entryCount={executionSettings.entryMode === "AUTO" ? 4 : executionSettings.entryCount} entryMode={executionSettings.entryMode} events={decisionEvents} values={runtimeFor(market).window.values.slice()} digitContract={executionSettings.digitContract} contractSide={executionSettings.contractSide} swiEnabled={autoRunEnabled} /> : <>

      <section className="price-ticker"><div><small>LIVE PRICE</small><strong>{lastQuote}</strong></div><div className="ticker-digit"><small>LATEST DIGIT</small><strong>{lastDigit ?? "—"}</strong></div></section>
      <section className="analyzer-card digit-frequency">
        <div className="analyzer-heading"><div><small>DIGIT ANALYSIS</small><h2>Digit frequency</h2></div><span>{tickCount.toLocaleString()} / {windowSize.toLocaleString()} ticks</span></div>
        <div className="digit-row">{digitCounts.map((count,digit) => {
          const ranked=[...digitCounts.keys()].sort((a,b)=>digitCounts[b]-digitCounts[a] || a-b);
          const rank=ranked.indexOf(digit);
          const rankClass=rank===0?"rank-green":rank===1?"rank-blue":rank===9?"rank-red":rank===8?"rank-yellow":"";
          return <div className="digit-item" key={digit}><span className={"digit-circle "+rankClass+(lastDigit===digit?" current-digit":"")}>{digit}</span><b>{count}</b><small>{tickCount?(count/tickCount*100).toFixed(1):"0.0"}%</small><span className="digit-rank">{rank===0?"GREEN":rank===1?"BLUE":rank===9?"RED":rank===8?"YELLOW":""}</span><div className="digit-bar"><i style={{width:(count/Math.max(1,...digitCounts)*100)+"%"}}/></div></div>;
        })}</div>
        <div className="analyzer-legend"><span><i className="rank-green"/> Most frequent</span><span><i className="rank-blue"/> Second</span><span><i className="rank-yellow"/> Second least</span><span><i className="rank-red"/> Least frequent</span></div>
      </section>
      <section className="analyzer-card analysis-section">
        <div className="analysis-title"><div><small>EVEN / ODD</small><h2>Even/Odd</h2></div><button className="more-button" onClick={()=>setShowMoreParity(v=>!v)}>{showMoreParity?"Less":"More"}</button></div>
        <div className="analysis-pair">
          <div className="analysis-stat"><div><span>Even</span><b>{parity?.counts.EVEN.toLocaleString() ?? "—"} <small>{parity?parity.percentages.EVEN.toFixed(1)+"%":"—"}</small></b></div><div className="analysis-track"><i className="even-fill" style={{width:(parity?.percentages.EVEN ?? 0)+"%"}}/></div></div>
          <div className="analysis-stat"><div><span>Odd</span><b>{parity?.counts.ODD.toLocaleString() ?? "—"} <small>{parity?parity.percentages.ODD.toFixed(1)+"%":"—"}</small></b></div><div className="analysis-track"><i className="odd-fill" style={{width:(parity?.percentages.ODD ?? 0)+"%"}}/></div></div>
        </div>
        <div className="recent-line"><span>Recent E/O</span><div className="mini-circles">{recentParity.slice(showMoreParity?-100:-10).reverse().map((v,i)=><i key={i} className={v==="E"?"recent-even":"recent-odd"}>{v}</i>)}</div></div>
      </section>
      <section className="analyzer-card analysis-section">
        <div className="analysis-title"><div><small>THRESHOLD DISTRIBUTION</small><h2>Over/Under</h2></div><button className="more-button" onClick={()=>setShowMoreThreshold(v=>!v)}>{showMoreThreshold?"Less":"More"}</button><label className="threshold-control">Threshold <select value={thresholdDigit} onChange={e=>setThresholdDigit(Number(e.target.value))}>{[1,2,3,4,5,6,7,8].map(n=><option key={n} value={n}>{n}</option>)}</select></label></div>
        <div className="analysis-triple">
          {[{name:"Under",count:underCount,color:"even-fill"},{name:"Equal",count:equalCount,color:"equal-fill"},{name:"Over",count:overCount,color:"odd-fill"}].map(item=><div className="analysis-stat" key={item.name}><div><span>{item.name}</span><b>{item.count.toLocaleString()} <small>{total?(item.count/total*100).toFixed(1)+"%":"—"}</small></b></div><div className="analysis-track"><i className={item.color} style={{width:(total?item.count/total*100:0)+"%"}}/></div></div>)}
        </div>
        <div className="recent-line"><span>Recent U/E/O</span><div className="mini-circles">{recentThreshold.slice(showMoreThreshold?-100:-10).reverse().map((v,i)=><i key={i} className={v==="U"?"recent-even":v==="E"?"recent-equal":"recent-odd"}>{v}</i>)}</div></div>
      </section>
      <section className="analyzer-card analysis-section">
        <div className="analysis-title"><div><small>DIGIT COMPARISON</small><h2>Matches/Differs</h2></div><button className="more-button" onClick={()=>setShowMoreMatch(v=>!v)}>{showMoreMatch?"Less":"More"}</button><label className="threshold-control">Match digit <select value={matchDigit} onChange={e=>setMatchDigit(Number(e.target.value))}>{Array.from({length:10},(_,n)=><option key={n} value={n}>{n}</option>)}</select></label></div>
        <div className="analysis-pair">
          <div className="analysis-stat"><div><span>Matches · {displayedMatchDigit}</span><b>{matchCount.toLocaleString()} <small>{total?(matchCount/total*100).toFixed(1)+"%":"—"}</small></b></div><div className="analysis-track"><i className="even-fill" style={{width:(total?matchCount/total*100:0)+"%"}}/></div></div>
          <div className="analysis-stat"><div><span>Differs</span><b>{(total-matchCount).toLocaleString()} <small>{total?((total-matchCount)/total*100).toFixed(1)+"%":"—"}</small></b></div><div className="analysis-track"><i className="odd-fill" style={{width:(total?(total-matchCount)/total*100:0)+"%"}}/></div></div>
        </div>
        {digitComparisonSelection && <div className="builder-rule"><b>Last automatic selection</b><p>{digitComparisonSelection.side} · digit {digitComparisonSelection.digit} · estimated win {(digitComparisonSelection.estimatedWinProbability*100).toFixed(1)}% · quote {digitComparisonSelection.askPrice.toFixed(2)} → payout {digitComparisonSelection.payout.toFixed(2)} · expected net {digitComparisonSelection.expectedProfit.toFixed(2)} per contract.</p></div>}
        <div className="recent-line"><span>Recent M/D</span><div className="mini-circles">{recentMatch.slice(showMoreMatch?-100:-10).reverse().map((v,i)=><i key={i} className={v==="M"?"recent-even":"recent-odd"}>{v}</i>)}</div></div>
      </section>
      <footer><span>TRICKER · {selectedMarket.label}</span><span>{tickCount.toLocaleString()} / {windowSize.toLocaleString()} TICKS · ANALYSIS</span></footer>
      </>}
    </main>
    <TradingSidebar autoRunEnabled={autoRunEnabled} onAutoRunToggle={() => { if (autoRunEnabled) { stopSwi(); setAutoRunEnabled(false); setAccountNotice("SWI OFF · No new batches will be sent; existing contracts continue."); } else if (!market) { setAccountNotice("Select a market before enabling SWI."); } else if (tradingStatus !== "CONNECTED") { setAccountNotice("Sign in to Deriv before enabling SWI."); } else if (executionSettings.tradeType !== "Digits" || !["Even / Odd", "Over / Under"].includes(executionSettings.digitContract)) { setAccountNotice("SWI supports only Bot Builder Digits · Even/Odd and Over/Under."); } else if (accountBalance === null || !Number.isFinite(accountBalance.value)) { setAccountNotice("SWI cannot start until your Deriv account balance is available."); } else { const runtime = runtimeFor(market); const settings = { ...executionSettingsRef.current }; if (runtime.window.values.length < 1000) { setAccountNotice("SWI is waiting for the complete 1,000-tick market sample before evaluating the entry trigger."); } else { swiDirectionRef.current = resolveSwiDirection(settings, runtime); swiLossControlRef.current = { state: "NORMAL", warningStreak: 0, sustainedPauseStreak: 0, suddenPauseStreak: 0, recoveryStreak: 0 }; swiEntryReadyRef.current = false; swiStartingBalanceRef.current = accountBalance.value; balanceRef.current = accountBalance.value; evenOddDirectionLockRef.current = swiDirectionRef.current === "EVEN" || swiDirectionRef.current === "ODD" ? swiDirectionRef.current : null; evenOddStreakRef.current = { side: null, count: 0 }; overUnderDirectionLockRef.current = swiDirectionRef.current === "OVER_4" || swiDirectionRef.current === "UNDER_5" ? swiDirectionRef.current : null; overUnderStreakRef.current = { side: null, count: 0 }; setDisplayDirection(swiDirectionRef.current); setDisplayStreak({ side: null, count: 0 }); pausedRef.current = false; swiGenerationRef.current += 1; const generation = swiGenerationRef.current; swiEnabledRef.current = true; setAutoRunEnabled(true); connectFeed(); void runSwiBatches(generation, runtime, settings); } } }} executionMode={executionMode} onExecutionModeChange={mode => { setExecutionMode(mode); executionModeRef.current = mode; }} pendingPurchaseRequests={pendingPurchaseRequests} manualPurchasePending={manualPurchasePending} collapsed={sidebarCollapsed} onToggleCollapse={() => setSidebarCollapsed(value => !value)} feedStatus={displayFeedStatus} running={runActive} paused={paused} onRun={startRun} onPause={pauseFeed} onResume={resumeFeed} onStop={stopFeed} journal={journal} onReset={() => { setJournal([]); setTradeStats({ purchases: 0, totalStake: 0, totalPayout: 0, wins: 0, losses: 0, netProfit: 0 }); setTradeRecords([]); settledContractsRef.current.clear(); runProfitRef.current = 0; }} tradeStats={tradeStats} tradeRecords={tradeRecords} showManualOverUnder={executionSettings.tradeType === "Digits" && executionSettings.digitContract === "Over / Under"} tradingConnected={tradingStatus === "CONNECTED"} onManualBuy={manualBuyOverUnder} />
    </div>
  );
}

function BotBuilder({market,markets,marketsLoading,initialSettings,matchDigit,onMatchDigitChange,onMarketChange,onSaveSettings}:{market:string;markets:DerivMarket[];marketsLoading:boolean;initialSettings:ExecutionSettings;matchDigit:number;onMatchDigitChange:(digit:number)=>void;onMarketChange:(value:string)=>void;onSaveSettings:(settings:ExecutionSettings)=>void}) {
  const [studioMode,setStudioMode] = useState(true);
  const [section,setSection] = useState("Trade parameters");
  const [search,setSearch] = useState("");
  const [tradeType,setTradeType] = useState(initialSettings.tradeType);
  const [digitContract,setDigitContract] = useState(initialSettings.digitContract);
  const [contractSide,setContractSide] = useState(initialSettings.contractSide);
  const [sampleSize,setSampleSize] = useState("1,000 ticks");
  const [stake,setStake] = useState(String(initialSettings.stake));
  const [target,setTarget] = useState(String(initialSettings.profitTarget));
  const [stopLoss,setStopLoss] = useState(String(initialSettings.lossLimit));
  const [purchasesPerSignal,setPurchasesPerSignal] = useState(String(initialSettings.purchasesPerSignal));
  const [swiRuns,setSwiRuns] = useState(String(initialSettings.swiRuns));
  const [negativeEvTolerancePercent,setNegativeEvTolerancePercent] = useState(String(initialSettings.negativeEvTolerancePercent));
  const [entryRule,setEntryRule] = useState(initialSettings.entryMode === "AUTO" ? "AUTO" : initialSettings.entryMode === "2" ? "2 consecutive opposite results (strategy-specific confirmation)" : initialSettings.entryMode === "4" ? "4 consecutive opposite results" : "3 consecutive opposite results");
  const [sellRule,setSellRule] = useState("At contract expiry");
  const [restartRule,setRestartRule] = useState("Continue after result");
  const [saved,setSaved] = useState(false);
  const [wizardStep,setWizardStep] = useState(-1);
  const [templateName,setTemplateName] = useState("");
  const [selectedTemplate,setSelectedTemplate] = useState("");
  const [templates,setTemplates] = useState<Array<{name:string;settings:ExecutionSettings}>>(() => {
    try {
      const stored = window.localStorage.getItem("tricker-bot-builder-templates-v1");
      const parsed = stored ? JSON.parse(stored) : [];
      return Array.isArray(parsed) ? parsed.filter(item => item && typeof item.name === "string" && item.settings) : [];
    } catch { return []; }
  });
  useEffect(() => {
    try { window.localStorage.setItem("tricker-bot-builder-templates-v1", JSON.stringify(templates)); } catch { /* Browser storage may be unavailable. */ }
  }, [templates]);
  const sections = ["Trade parameters","Purchase conditions","Sell conditions (optional)","Restart trading conditions","Analysis","Utility"];
  const visibleSections = sections.filter(item=>item.toLowerCase().includes(search.toLowerCase()));
  const quickStrategy = () => {
    setTradeType("Digits"); setDigitContract("Even / Odd"); setContractSide("Both"); onMatchDigitChange(0);
    setSampleSize("1,000 ticks"); setEntryRule("3 consecutive opposite results");
    setSection("Trade parameters"); setSaved(false); setWizardStep(0);
  };
  const applyTemplate = (settings: ExecutionSettings) => {
    setStake(String(settings.stake)); setTarget(String(settings.profitTarget)); setStopLoss(String(settings.lossLimit));
    setPurchasesPerSignal(String(settings.purchasesPerSignal)); setSwiRuns(String(settings.swiRuns));
    setNegativeEvTolerancePercent(String(settings.negativeEvTolerancePercent));
    setTradeType(settings.tradeType); setDigitContract(settings.digitContract); setContractSide(settings.contractSide);
    onMatchDigitChange(settings.comparisonDigit);
    setEntryRule(settings.entryMode === "AUTO" ? "AUTO" : settings.entryMode === "2" ? "2 consecutive opposite results (strategy-specific confirmation)" : settings.entryMode === "4" ? "4 consecutive opposite results" : "3 consecutive opposite results");
    setSaved(false);
  };
  const currentSettings = (): ExecutionSettings => {
    const entryMode: "AUTO" | "2" | "3" | "4" = entryRule === "AUTO" ? "AUTO" : entryRule.startsWith("2") ? "2" : entryRule.startsWith("4") ? "4" : "3";
    return {stake:Number(stake),profitTarget:Number(target),lossLimit:Number(stopLoss),entryCount:entryMode === "AUTO" ? 2 : Number(entryMode) as 2|3|4,entryMode,tradeType,digitContract,contractSide,comparisonDigit:matchDigit,purchasesPerSignal:Number(purchasesPerSignal),swiRuns:Math.max(1,Math.min(10,Math.floor(Number(swiRuns)||3))),negativeEvTolerancePercent:Number(negativeEvTolerancePercent)};
  };
  const saveTemplate = () => {
    const name = templateName.trim();
    if (!name) return;
    const settings = currentSettings();
    setTemplates(previous => [...previous.filter(item => item.name.toLowerCase() !== name.toLowerCase()), {name,settings}]);
    setSelectedTemplate(name); setTemplateName("");
  };
  const nextWizardStep = () => {
    const next = wizardStep === 3 ? 0 : Math.min(3,wizardStep + 1);
    setWizardStep(next);
    setSection(next === 0 ? "Trade parameters" : next === 1 ? "Purchase conditions" : next === 2 ? "Trade parameters" : "Review strategy");
  };
  const previousWizardStep = () => {
    const previous = Math.max(0,wizardStep - 1);
    setWizardStep(previous);
    setSection(previous === 0 ? "Trade parameters" : previous === 1 ? "Purchase conditions" : "Trade parameters");
  };
  if (studioMode) return <BotBuilderStudio market={market} markets={markets} marketsLoading={marketsLoading} initialSettings={initialSettings} matchDigit={matchDigit} onMatchDigitChange={onMatchDigitChange} onMarketChange={onMarketChange} onSaveSettings={onSaveSettings} onAdvanced={() => setStudioMode(false)} />;
  return <section className="builder-workspace !grid w-full min-w-0 !grid-cols-1 gap-3 lg:!grid-cols-[220px_minmax(0,1fr)] xl:!grid-cols-[220px_minmax(0,1fr)]">
    <aside className="builder-blocks min-w-0 lg:max-h-none">
      <button className="quick-strategy" onClick={quickStrategy}>Quick Strategy · Guided setup</button>
      <h3>Strategy toolbox</h3>
      <input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search" aria-label="Search blocks" />
      {visibleSections.map(item=><button key={item} className={section===item?"block-group active":"block-group"} onClick={()=>setSection(item)}>{item}</button>)}
      {!visibleSections.length && <p className="builder-help">No matching section.</p>}
    </aside>
    <div className="builder-canvas !grid min-w-0 !grid-cols-1 gap-3 lg:!grid-cols-2">
      <div className="builder-tools"><button type="button" onClick={() => setStudioMode(true)} title="Return to visual designer">▦ Visual designer</button><span>Advanced settings</span><button onClick={()=>{setSaved(false);setWizardStep(-1);setSection("Trade parameters")}} title="Exit guided setup">Exit guide</button><button onClick={quickStrategy} title="Start guided setup">Quick setup</button><span className="builder-tool-hint">Configure, preview and save reusable strategies</span></div>
      <article className="builder-card builder-template-card">
        <h3>Saved strategy templates</h3>
        <div className="builder-template-controls">
          <input aria-label="Template name" placeholder="Name this strategy" value={templateName} onChange={event=>setTemplateName(event.target.value)} />
          <button type="button" onClick={saveTemplate} disabled={!templateName.trim()}>Save template</button>
          <select aria-label="Choose saved template" value={selectedTemplate} onChange={event=>setSelectedTemplate(event.target.value)}>
            <option value="">Choose a saved template</option>
            {templates.map(item=><option key={item.name} value={item.name}>{item.name}</option>)}
          </select>
          <button type="button" onClick={()=>{const item=templates.find(template=>template.name===selectedTemplate);if(item)applyTemplate(item.settings)}} disabled={!templates.some(item=>item.name===selectedTemplate)}>Load</button>
          <button type="button" className="template-delete" onClick={()=>{setTemplates(previous=>previous.filter(item=>item.name!==selectedTemplate));setSelectedTemplate("")}} disabled={!templates.some(item=>item.name===selectedTemplate)}>Delete</button>
        </div>
        <p className="builder-help">Templates are stored in this browser only. Loading one fills the builder; press Save setup to apply it to the current session.</p>
      </article>
      {wizardStep >= 0 && <article className="builder-card builder-wizard">
        <h3>Quick Strategy · Step {wizardStep+1} of 4</h3>
        <div className="builder-wizard-progress">{["Market & contract","Entry pattern","Risk & execution","Review"].map((label,index)=><button type="button" key={label} className={wizardStep===index?"active":wizardStep>index?"complete":""} onClick={()=>{setWizardStep(index);setSection(index===0?"Trade parameters":index===1?"Purchase conditions":index===2?"Trade parameters":"Review strategy")}}><b>{index+1}</b><span>{label}</span></button>)}</div>
        <p>{wizardStep===0?"Choose the market and contract type in Trade parameters.":wizardStep===1?"Choose your direction and entry pattern in Purchase conditions.":wizardStep===2?"Set stake, limits, purchase quantity and execution mode in Trade options.":"Review the selected configuration below. Saving applies the existing settings; it does not introduce new entry rules."}</p>
        <div className="builder-wizard-actions"><button type="button" onClick={previousWizardStep} disabled={wizardStep===0}>Back</button><button type="button" onClick={nextWizardStep}>{wizardStep===3?"Restart guide":"Next step"}</button></div>
      </article>}
      {section==="Review strategy" && <article className="builder-card wide-card builder-review">
        <h3>Strategy review</h3>
        <div className="builder-review-grid">
          <div><small>Market</small><b>{market || "Not selected"}</b></div>
          <div><small>Trade type</small><b>{tradeType} · {digitContract}</b></div>
          <div><small>Direction</small><b>{contractSide}</b></div>
          <div><small>Entry pattern</small><b>{entryRule}</b></div>
          <div><small>Stake</small><b>{stake} USD</b></div>
          <div><small>Profit / loss limits</small><b>{target} / {stopLoss} USD</b></div>
          <div><small>Purchases per signal</small><b>{purchasesPerSignal}</b></div>
          <div><small>Execution</small><b>Selected in the trading sidebar</b></div>
        </div>
        <p className="builder-help">This is a summary of your existing settings. FAST/NORMAL remains controlled by the trading sidebar. Review and save below to apply the configuration.</p>
        <button type="button" className="builder-action" onClick={()=>{setWizardStep(2);setSection("Trade parameters")}}>Edit risk and execution settings</button>
      </article>}
      {section==="Trade parameters" && <>
        <article className="builder-card"><h3>1. Trade parameters</h3>
          <label>Market <select value={market} disabled={marketsLoading || markets.length === 0} onChange={e=>{onMarketChange(e.target.value);setSaved(false)}}>{!market && <option value="">{marketsLoading ? "Discovering markets..." : "No markets available"}</option>}{markets.map(item=><option key={item.symbol} value={item.symbol}>{item.label}</option>)}</select></label>
          <label>Trade type <select value={tradeType} onChange={e=>{setTradeType(e.target.value);setSaved(false)}}><option>Digits</option><option>Rise / Fall</option></select></label>
          {tradeType==="Digits" && <label>Digit contract <select value={digitContract} onChange={e=>{const next=e.target.value;setDigitContract(next);setContractSide("Both");setSaved(false)}}><option>Even / Odd</option><option>Over / Under</option><option>Matches / Differs</option></select></label>}
          {tradeType==="Digits" && <label>Contract side <select value={contractSide} onChange={e=>{setContractSide(e.target.value);setSaved(false)}}>{digitContract==="Over / Under" ? <><option value="Both">Both</option><option value="Over 4">Over 4 (digits 5–9)</option><option value="Under 5">Under 5 (digits 0–4)</option></> : digitContract==="Matches / Differs" ? <><option value="Both">Both · Auto select</option><option value="Matches">Matches only</option><option value="Differs">Differs only</option></> : <><option value="Both">Both</option><option>Even</option><option>Odd</option></>}</select></label>}
          {tradeType==="Digits" && digitContract==="Matches / Differs" && contractSide!=="Both" && <label>Match digit <select value={matchDigit} onChange={e=>{onMatchDigitChange(Number(e.target.value));setSaved(false)}}>{Array.from({length:10},(_,digit)=><option key={digit} value={digit}>{digit}</option>)}</select></label>}
          <label>Analysis sample <select value={sampleSize} onChange={e=>setSampleSize(e.target.value)}><option>1,000 ticks</option></select></label>
          <p className="builder-help">{digitContract==="Matches / Differs" ? "Both automatically compares all 20 Matches/Differs contracts using the latest 1,000 ticks and live Deriv payouts, then locks the best positive expected-value side and digit for this run. Matches-only/Differs-only use your selected digit." : "Even/Odd and Over/Under use the latest 1,000 consecutive ticks for their starting market assessment. In Both mode, any non-tied 1,000-tick majority can establish the initial side; the bot does not wait for an unusually large parity imbalance. SWI fixes the manually selected side, or the initial 1,000-tick leader in Both mode, for the full session; adaptive direction changes are disabled during SWI. Ordinary Run can adapt an auto-selected side using the strategy-specific rules described under Purchase conditions. Even/Odd purchases require at least 30 non-overlapping historical examples of the exact opposite-streak pattern and are checked against the live Deriv quote. The configured negative expected-net tolerance is applied to observed expected net per contract. The 95% Wilson lower bound is displayed as an uncertainty measure, not used as a hard purchase veto."}</p>
        </article>
        <article className="builder-card"><h3>2. Run once at start</h3><div className="builder-rule"><b>Check market before starting</b><p>Wait for a complete 1,000-tick sample before showing parity and threshold percentages.</p><span className="rule-status">ON · REQUIRED</span></div></article>
        <article className="builder-card"><h3>3. Trade options</h3>
          <label>Stake (USD) <input type="number" min="0.35" step="0.01" value={stake} onChange={e=>{setStake(e.target.value);setSaved(false)}} /></label>
          <label>Profit target (USD) <input type="number" min="0" step="0.01" value={target} onChange={e=>{setTarget(e.target.value);setSaved(false)}} /></label>
          <label>Loss limit (USD) <input type="number" min="0" step="0.01" value={stopLoss} onChange={e=>{setStopLoss(e.target.value);setSaved(false)}} /></label>
          <label>Purchases per signal <select value={purchasesPerSignal} onChange={e=>{setPurchasesPerSignal(e.target.value);setSaved(false)}}>{[1,2,3,4,5,7,10,15,20].map(value=><option key={value} value={value}>{value} {value===1?"purchase":"purchases"}</option>)}</select></label>
          <label>SWI runs <select value={swiRuns} onChange={e=>{setSwiRuns(e.target.value);setSaved(false)}}>{Array.from({length:10},(_,index)=>index+1).map(value=><option key={value} value={value}>{value} {value===1?"initial batch":"initial batches"}</option>)}</select></label>
          <p className="builder-help">Choose 1–10 initial batches. SWI runs are batches, not individual contracts. Example: 4 purchases per signal × 3 SWI runs = 12 initial contracts. SWI waits for all contracts in each batch to settle before sending the next batch. If balance is still below its starting level after the initial runs, recovery batches continue until balance is restored or the Loss limit is reached.</p>
          {digitContract === "Even / Odd" && <label>Allowed negative expected net (% of stake) <input type="number" min="0" max="100" step="0.1" value={negativeEvTolerancePercent} onChange={e=>{setNegativeEvTolerancePercent(e.target.value);setSaved(false)}} /></label>}
          {digitContract === "Even / Odd" && <p className="builder-help">Default: 1.0%. A quote slightly below estimated break-even may proceed within this allowance. A quote beyond it is blocked. This setting does not create an edge or guarantee profit; it controls how much estimated negative net you are willing to tolerate per contract.</p>}
          <p className="builder-help">This quantity is used for each purchase batch. FAST starts the configured purchases concurrently and does not wait for their contracts to settle before ordinary Run processes later ticks. For Even/Odd, the signal guard lasts only until the quote/buy requests finish, not until settlement. Over/Under has no batch-wide pending guard, so later qualifying ticks can start overlapping batches. NORMAL sends purchases sequentially and waits for each contract in that dispatch sequence to settle before sending the next. A separate Over/Under signal can still start another sequence while an earlier sequence is active. Matches/Differs performs one scan and one configured batch per Run. For Matches/Differs, the selected side and digit are priced on Run and this batch is sent immediately once a positive expected-value quote is found. Each contract is confirmed and tracked individually.</p>
          <p className="builder-help">After saving, the stake is used for each new purchase. In ordinary Run, the profit target and loss limit stop new automatic purchases when settled Run P/L reaches the configured thresholds. SWI uses its starting-balance recovery check and loss limit; it does not use the profit target.</p>
        </article>
      </>}
      {section==="Purchase conditions" && <article className="builder-card wide-card"><h3>4. Purchase conditions</h3><p>{digitContract==="Matches / Differs" ? "Automatic quote ranking and the first purchase batch are handled when Run is clicked." : "Choose the pattern to watch before a possible entry."}</p>{digitContract!=="Matches / Differs" && <label>Entry pattern <select value={entryRule} onChange={e=>{setEntryRule(e.target.value);setSaved(false)}}><option>AUTO</option><option>2 consecutive opposite results (strategy-specific confirmation)</option><option>3 consecutive opposite results</option><option>4 consecutive opposite results</option></select></label>}<div className="builder-rule"><b>Market direction</b><p>Even/Odd and Over/Under each use their own 1,000-tick majority as the starting reference in Both mode; a manual selection starts from the selected side. During ordinary Run, an auto-selected Even/Odd direction can switch when the opposite side is above 50% in both the latest 20 and 30 ticks and the newest-20 share is not below the preceding-30 share. An auto-selected Over/Under direction can switch when the opposite side is above 50% in the latest 20 ticks. The 40/50/100/200 windows are displayed context, not additional direction-switch gates. Entry candidates use the configured opposite streak followed by the first return tick. Over/Under candidates are additionally blocked when Green and Blue are both gaining on different sides. SWI disables adaptive direction changes and keeps its starting direction for all batches.</p><span className="rule-status">ANALYSIS RULE</span></div><p className="builder-help">{digitContract==="Over / Under" ? "Over 4 buys DIGITOVER with barrier 4 (winning digits 5–9); Under 5 buys DIGITUNDER with barrier 5 (winning digits 0–4). Both starts from the latest 1,000-tick Over/Under majority; a manual side starts from the selected side. A 2-, 3- or 4-tick opposite-side run followed by the first return digit forms an entry candidate. In Both mode, the opposite side's latest-20 share above 50% is the direction-switch condition; the other displayed windows are context. A candidate is blocked if Green and Blue are both gaining on different Over/Under sides. AUTO tests 2, 3 and 4 ticks and takes the earliest qualifying return touch. Momentum statistics are descriptive evidence, not proof of a predictive edge." : digitContract==="Matches / Differs" ? "On Run, Both requests live quotes for all 10 DIGITMATCH and all 10 DIGITDIFF barriers. Matches-only or Differs-only requests quotes for the selected side and selected digit. It estimates each candidate's win probability from the latest 1,000 digits and calculates expected net using the actual Deriv quote. The highest positive expected-net candidate is locked for that Run and one configured purchase batch is sent. If no candidate has positive expected net, no purchase is sent. The scan is not repeated for later signals during the same Run." : "AUTO evaluates 2-, 3-, and 4-tick opposite-parity patterns and takes the earliest qualifying return touch; manual 2, 3, and 4 modes evaluate only the selected length. For a manual Even/Odd side, the return tick requires the selected side to exceed 25% in both the latest 20- and 30-tick windows. In Both mode, it must exceed 50% in both windows and the newest-20 share must not be below the preceding-30 share. A failed confirmation skips that return touch and waits for a fresh opposite streak. In Both mode, ordinary Run can change direction when the opposite side exceeds 50% in both the latest 20 and 30 ticks and the newest-20 share is not below the preceding-30 share. The 40/50/100/200 windows are context, not additional direction-switch gates. Example: EVEN direction + ODD, ODD, EVEN → evaluate the EVEN return tick. Before each Even/Odd purchase, at least 30 non-overlapping historical examples of the exact streak pattern are required; observed expected net is checked against the configured negative tolerance. The 95% lower bound is displayed but is not a hard veto. SWI locks its starting direction, checks the entry trigger before the first batch only, then sends subsequent batches after the prior batch settles; it does not adapt direction. Rise / Fall remains selectable but is not connected to live execution."}</p></article>}
      {section==="Sell conditions (optional)" && <article className="builder-card wide-card"><h3>5. Sell conditions</h3><label>Close rule <select value={sellRule} onChange={e=>{setSellRule(e.target.value);setSaved(false)}}><option>At contract expiry</option><option>When profit target is reached</option><option>When loss limit is reached</option></select></label><div className="builder-rule"><b>Important</b><p>Contract settlement and early selling depend on the contract type supported by Deriv. No sell request is sent from this setup yet.</p></div></article>}
      {section==="Restart trading conditions" && <article className="builder-card wide-card"><h3>6. Restart trading conditions</h3><label>After a result <select value={restartRule} onChange={e=>{setRestartRule(e.target.value);setSaved(false)}}><option>Continue after result</option><option>Pause after a loss</option><option>Stop after a loss</option><option>Stop after target is reached</option></select></label><div className="builder-rule"><b>Safety first</b><p>These restart choices are currently presentation-only: they are not included in the saved execution settings and do not change Run behavior. Ordinary Run stops when its configured settled-profit target or loss limit is reached; SWI follows its separate balance-recovery and loss-limit rules.</p></div></article>}
      {section==="Analysis" && <article className="builder-card wide-card"><h3>Analysis blocks</h3><div className="builder-rule"><b>1,000-tick digit frequency</b><p>Count each final digit from 0 to 9 in the latest 1,000 consecutive ticks.</p></div><div className="builder-rule"><b>Even / Odd balance</b><p>Compare even digits (0, 2, 4, 6, 8) with odd digits (1, 3, 5, 7, 9).</p></div><div className="builder-rule"><b>Over 4 / Under 5</b><p>Compare digits 5–9 with digits 0–4 using the same sample.</p></div><div className="builder-rule"><b>Digit Matches / Differs</b><p>Track how often the selected digit appears. Matches uses DIGITMATCH; Differs uses DIGITDIFF; both send the selected digit as the Deriv barrier.</p></div></article>}
      {section==="Utility" && <article className="builder-card wide-card"><h3>Utility</h3><div className="builder-rule"><b>Reset setup</b><p>Restore the recommended starting values for the Even / Odd strategy.</p><button className="builder-action" onClick={quickStrategy}>Reset to quick strategy</button></div></article>}
      <div className="builder-save-row"><div><b>{saved?"Setup saved":"Strategy setup"}</b><small>{saved?"Your choices are active for this session.":"Review your settings before saving."}</small></div><button className="builder-save" onClick={()=>{const stakeValue=Number(stake);const targetValue=Number(target);const lossValue=Number(stopLoss);const negativeEvToleranceValue=Number(negativeEvTolerancePercent);if(!Number.isFinite(stakeValue)||stakeValue<0.35||!Number.isFinite(targetValue)||targetValue<0||!Number.isFinite(lossValue)||lossValue<0||!Number.isFinite(negativeEvToleranceValue)||negativeEvToleranceValue<0||negativeEvToleranceValue>100)return;const quantity=Number(purchasesPerSignal);if(!Number.isInteger(quantity)||quantity<1||quantity>100)return;const entryMode: "AUTO" | "2" | "3" | "4" = entryRule === "AUTO" ? "AUTO" : entryRule.startsWith("2") ? "2" : entryRule.startsWith("4") ? "4" : "3";const entryCount:2|3|4=entryMode === "AUTO" ? 2 : Number(entryMode) as 2|3|4;const comparisonDigitValue=matchDigit;if(!Number.isInteger(comparisonDigitValue)||comparisonDigitValue<0||comparisonDigitValue>9)return;const nextSettings:ExecutionSettings={stake:stakeValue,profitTarget:targetValue,lossLimit:lossValue,entryCount,entryMode,tradeType,digitContract,contractSide,comparisonDigit:comparisonDigitValue,purchasesPerSignal:quantity,swiRuns:Math.max(1,Math.min(10,Math.floor(Number(swiRuns)||3))),negativeEvTolerancePercent:negativeEvToleranceValue};onSaveSettings(nextSettings);setSaved(true);}}>Save setup</button></div>
    </div>
  </section>;
}
export default App;


type SidebarProps = {
  executionMode: "FAST" | "NORMAL"; onExecutionModeChange: (mode: "FAST" | "NORMAL") => void;
  pendingPurchaseRequests: number; manualPurchasePending: boolean; autoRunEnabled: boolean; onAutoRunToggle: () => void;
  collapsed: boolean; onToggleCollapse: () => void;
  feedStatus: FeedStatus | null; running: boolean; paused: boolean; onRun: () => void; onPause: () => void;
  onResume: () => void; onStop: () => void; journal: JournalEntry[]; onReset: () => void;
  tradeStats: TradeStats; tradeRecords: TradeRecord[];
  showManualOverUnder: boolean; tradingConnected: boolean; onManualBuy: (side: OverUnderSide) => void;
};
function TradingSidebar({executionMode,onExecutionModeChange,pendingPurchaseRequests,manualPurchasePending,autoRunEnabled,onAutoRunToggle,collapsed,onToggleCollapse,feedStatus,running,paused,onRun,onPause,onResume,onStop,journal,onReset,tradeStats,tradeRecords,showManualOverUnder,tradingConnected,onManualBuy}:SidebarProps) {
  const [tab,setTab] = useState<"summary"|"transactions"|"journal">("summary");
  const active = running;
  return <aside className={`trade-sidebar fixed left-3 top-24 z-[1102] flex ${collapsed ? "h-auto w-[42px]" : "h-[min(72dvh,680px)] w-[250px]"} min-h-0 min-w-0 max-w-[calc(100vw_-_24px)] flex-col overflow-hidden${collapsed ? " is-collapsed" : ""}`}>
    <button className="sidebar-collapse-toggle" onClick={onToggleCollapse} aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} title={collapsed ? "Expand sidebar" : "Collapse sidebar"}>{collapsed ? "<<<" : ">>>"}{!collapsed && <span>Collapse</span>}</button>
    {!collapsed && <>
      <div className="sidebar-controls">
        <div className="sidebar-control-row">
          <button className="sidebar-run" onClick={onRun} disabled={active}><span>▶</span> Run</button>
          <button type="button" role="switch" aria-checked={autoRunEnabled} className={"sidebar-auto-run" + (autoRunEnabled ? " is-on" : "")} onClick={onAutoRunToggle}><span>SWI</span><i aria-hidden="true"><b /></i></button>
          <button className="execution-setting" onClick={()=>onExecutionModeChange(executionMode==="FAST"?"NORMAL":"FAST")} aria-label="Change execution speed"><small>Execution</small><b>{executionMode}</b><span className={"execution-switch "+(executionMode==="FAST"?"is-fast":"")}><i/></span></button>
        </div>
        <div className="sidebar-floating-status" role="status" aria-live="polite">
          <span>{pendingPurchaseRequests > 0 ? "Submitting purchases" : tradeRecords.some(record => record.status === "OPEN") ? "Monitoring contracts" : paused ? "Purchases paused" : autoRunEnabled ? "SWI is active" : active ? "Run is active" : "Bot is not running"}</span>
          <div className={"sidebar-status-track" + ((active || autoRunEnabled || pendingPurchaseRequests > 0 || tradeRecords.some(record => record.status === "OPEN")) ? " is-active" : "")}><i /></div>
        </div>
      </div>
      <div className="sidebar-tabs">
        <button className={tab==="summary"?"selected":""} onClick={()=>setTab("summary")}>Summary</button>
        <button className={tab==="transactions"?"selected":""} onClick={()=>setTab("transactions")}>Transactions</button>
        <button className={tab==="journal"?"selected":""} onClick={()=>setTab("journal")}>Journal</button>
      </div>
      {tab==="summary" && <div className="sidebar-summary">
        <div className="sidebar-empty"><strong>{paused ? "Purchases paused" : active ? "Run is active" : "When you're ready, hit Run."}</strong><p>{paused ? "No new purchases will be made. Live ticks and analysis continue." : active ? "Live ticks and analysis are running. Valid entries can be purchased when trading is enabled." : "You'll be able to follow your activity here."}</p></div>
        {showManualOverUnder && <div className="sidebar-manual-trades">
          <button className="manual-buy-over" onClick={() => onManualBuy("OVER_4")} disabled={!tradingConnected || manualPurchasePending}>{manualPurchasePending ? "Sending…" : "Buy Over 4"}</button>
          <button className="manual-buy-under" onClick={() => onManualBuy("UNDER_5")} disabled={!tradingConnected || manualPurchasePending}>{manualPurchasePending ? "Sending…" : "Buy Under 5"}</button>
        </div>}
        <div className="sidebar-stats">
          <div><b>Total stake</b><span>{tradeStats.totalStake.toFixed(2)} USD</span></div><div><b>Total payout</b><span>{tradeStats.totalPayout.toFixed(2)} USD</span></div><div><b>Purchases</b><span>{tradeStats.purchases}</span></div>
          <div><b>Contracts lost</b><span>{tradeStats.losses}</span></div><div><b>Contracts won</b><span>{tradeStats.wins}</span></div><div><b>Total profit/loss</b><span className={tradeStats.netProfit >= 0 ? "profit-positive" : "profit-negative"}>{tradeStats.netProfit >= 0 ? "+" : ""}{tradeStats.netProfit.toFixed(2)} USD</span></div>
        </div>
        <p className="sidebar-note">{pendingPurchaseRequests > 0 ? pendingPurchaseRequests + " purchase request(s) awaiting Deriv confirmation · " : ""}{tradeStats.purchases ? "Confirmed contracts · " + tradeStats.purchases : "No confirmed purchases yet"}</p>
      </div>}
      {tab==="transactions" && <div className="sidebar-tab-content">{tradeRecords.length ? tradeRecords.slice(0,30).map(record=><div className="sidebar-journal-item" key={record.contractId}><b>#{record.contractId} · {record.contractType}{record.barrier ? " · " + record.barrier : ""}</b><span>{record.stake.toFixed(2)} USD · {record.status}</span>{record.profit !== undefined && <small className={record.profit >= 0 ? "profit-positive" : "profit-negative"}>{record.profit >= 0 ? "+" : ""}{record.profit.toFixed(2)} USD</small>}</div>) : <><strong>No transactions yet</strong><p>Confirmed purchases and settled results will appear here.</p></>}</div>}
      {tab==="journal" && <div className="sidebar-tab-content sidebar-journal">{journal.length ? journal.slice(0,12).map((entry,index)=><div className="sidebar-journal-item" key={entry.time+index}><b>{new Date(entry.time).toLocaleString()}</b><span>{entry.market}</span><small>Even/Odd: {entry.parity}</small></div>) : <><strong>No journal entries yet</strong><p>Journal capture is not currently connected, so this panel does not receive observation entries. Confirmed purchases and settled results are shown in Transactions.</p></>}</div>}
      <div className="sidebar-bottom">
        {active && (paused ? <button className="sidebar-pause" onClick={onResume}>▶ Resume</button> : <button className="sidebar-pause" onClick={onPause}>Ⅱ Pause</button>)}
        <button className="sidebar-stop" onClick={onStop} disabled={!active && !autoRunEnabled}>■ Stop</button>
        <button className="sidebar-reset" onClick={onReset}>Reset</button>
        {feedStatus && <small>{feedStatus.replace("_"," ")}</small>}
      </div>
    </>}
  </aside>;
}
