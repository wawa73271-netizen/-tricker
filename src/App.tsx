import { useEffect, useRef, useState } from "react";
import AuthControl from "./components/AuthControl";
import LiveIntelligence, { type DecisionEvent } from "./components/LiveIntelligence";
import { extractFinalDigit, TickWindow, type ImbalanceSnapshot } from "./core/imbalance";
import { DerivTickClient, type FeedStatus } from "./core/deriv-feed";
import { DerivTradingClient, type TradingStatus, type TradeSide, type DigitSide, type OverUnderSide, type DigitComparisonQuote } from "./core/deriv-trading";
import { evaluateEvenOddEntry, evaluateOverUnderEntry, getOverUnderMomentum, getGreenBlueMomentum } from "./core/digit-strategies";
import { getInitialParityLeader, getParityMomentum } from "./core/even-odd-intelligence";
import { discoverVolatilityMarkets, type DerivMarket } from "./core/deriv-markets";
import { buildParityResearchMetrics, buildRunResearchObservation } from "./core/run-research";
import { RunResearchRecorder } from "./lib/run-research-recorder";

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

function buildRunResearchSettings(settings: ExecutionSettings, mode: "FAST" | "NORMAL", windowSize: number, thresholdDigit: number, matchDigit: number) {
  return {
    trade_type: settings.tradeType, digit_contract: settings.digitContract, contract_side: settings.contractSide,
    comparison_digit: settings.comparisonDigit, entry_count: settings.entryCount, entry_mode: settings.entryMode,
    stake: settings.stake, profit_target: settings.profitTarget, loss_limit: settings.lossLimit,
    purchases_per_signal: settings.purchasesPerSignal, negative_ev_tolerance_percent: settings.negativeEvTolerancePercent,
    execution_mode: mode, analysis_window_size: windowSize, threshold_digit_display: thresholdDigit,
    match_digit_display: matchDigit, live_execution_verified: LIVE_EXECUTION_VERIFIED,
    market_precheck_ui_label: "ON · REQUIRED",
    market_precheck_behavior: "No separate Run-start gate; the selected contract branch applies its own sample-readiness checks.",
  };
}

function createRuntime(windowSize = 1_000): Runtime {
  return {
    window: new TickWindow(windowSize),
  };
}
function App() {
  const [activeTab, setActiveTab] = useState<"builder" | "analyzer" | "intelligence">("builder");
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
  const runningRef = useRef(false);
  const pausedRef = useRef(false);
  const [paused, setPaused] = useState(false);
  const [runActive, setRunActive] = useState(false);
  const feedWantedRef = useRef(false);
  const [tickCount, setTickCount] = useState(0);
  const [lastDigit, setLastDigit] = useState<number | null>(null);
  const [digitCounts, setDigitCounts] = useState<number[]>(Array(10).fill(0));
  const [snapshot, setSnapshot] = useState<ImbalanceSnapshot>(() => new TickWindow().snapshot());
  const [journal, setJournal] = useState<JournalEntry[]>([]);
  const [decisionEvents, setDecisionEvents] = useState<DecisionEvent[]>([]);
  const decisionEventIdRef = useRef(0);
  const researchRecorderRef = useRef<RunResearchRecorder | null>(null);
  if (!researchRecorderRef.current) researchRecorderRef.current = new RunResearchRecorder();
  const researchSessionIdRef = useRef<string | null>(null);
  const researchSessionByContractRef = useRef(new Map<number, { sessionId: string; purchase: Record<string, unknown> }>());
  const accountIdentityRef = useRef<{ accountId: string; accountType: string; currency: string } | null>(null);
  const latestResearchEvaluationRef = useRef<Record<string, unknown> | null>(null);
  const lastResearchTickEpochRef = useRef<number | null>(null);
  const recordDecision = (event: Omit<DecisionEvent, "id" | "time">) => {
    const item: DecisionEvent = { ...event, id: ++decisionEventIdRef.current, time: Date.now() };
    setDecisionEvents(previous => [item, ...previous].slice(0, 150));
    if (runningRef.current && !swiEnabledRef.current && event.status !== "BUY") {
      researchRecorderRef.current?.recordEvent("decision_event", { title: event.title, detail: event.detail, status: event.status, metrics: event.metrics ?? [], decision_time: new Date(item.time).toISOString() });
    }
  };
  const clientRef = useRef<DerivTickClient | null>(null);
  const runtimesRef = useRef(new Map<string, Runtime>());

  const runtimeFor = (symbol: string) => {
    let runtime = runtimesRef.current.get(symbol);
    if (!runtime) {
      runtime = createRuntime(windowSize);
      runtimesRef.current.set(symbol, runtime);
    }
    return runtime;
  };
  useEffect(() => {
    const client = new DerivTradingClient({
      onStatus: (status, message) => {
        tradingStatusRef.current = status;
        setTradingStatus(status);
        if (researchSessionIdRef.current && !swiEnabledRef.current) researchRecorderRef.current?.recordEvent("trading_connection_status", { status, message: message ?? null });
        if (message) setAccountNotice(message);
      },
      onBalance: (value, currency) => {
        balanceRef.current = value;
        setAccountBalance({ value, currency });
        if (researchSessionIdRef.current && !swiEnabledRef.current) researchRecorderRef.current?.recordEvent("account_balance", { balance: value, currency });
      },
      onPurchase: ({ contractId, buyPrice, payout, side, contractType, barrier, source }) => {
        if (source === "MANUAL") manualContractIdsRef.current.add(contractId);
        if (source === "SWI") swiContractIdsRef.current.add(contractId);
        const stakeValue = Number(buyPrice ?? executionSettingsRef.current.stake);
        if (source === "AUTO" && researchSessionIdRef.current && !swiEnabledRef.current) {
          const sessionId = researchSessionIdRef.current;
          const purchaseRecord: Record<string, unknown> = {
            contract_id: String(contractId), market_symbol: marketRef.current, contract_type: contractType,
            direction: side, barrier: barrier ?? null, stake: executionSettingsRef.current.stake,
            buy_price: stakeValue, payout: payout ?? null, status: "open", purchased_at: new Date().toISOString(),
            details: { source: "AUTO", currency: accountIdentityRef.current?.currency ?? null, selected_account_id: accountIdentityRef.current?.accountId ?? null, account_type: accountIdentityRef.current?.accountType ?? null },
          };
          researchSessionByContractRef.current.set(contractId, { sessionId, purchase: purchaseRecord });
          researchRecorderRef.current?.recordContract(sessionId, purchaseRecord);
        }
        setTradeStats(previous => ({ ...previous, purchases: previous.purchases + 1, totalStake: previous.totalStake + stakeValue }));
        setTradeRecords(previous => [{ contractId, side, contractType, barrier, stake: stakeValue, status: "OPEN" as const }, ...previous].slice(0, 100));
        recordDecision({ title: "Purchase confirmed · #" + contractId, detail: side + " contract accepted by Deriv at " + stakeValue.toFixed(2) + " " + (accountBalance?.currency ?? "") + ".", status: "BUY", metrics: [contractType, barrier ? "Barrier " + barrier : "Digit contract"] });
        setAccountNotice("Purchase confirmed · #" + contractId + " · " + contractType + (barrier ? " barrier " + barrier : ""));
      },
      onContract: (contract) => {
        if (!contract.is_sold) return;
        const contractId = Number(contract.contract_id);
        if (!Number.isFinite(contractId) || settledContractsRef.current.has(contractId)) return;
        settledContractsRef.current.add(contractId);
        const profit = Number(contract.profit ?? 0);
        const payout = Number(contract.payout ?? 0);
        const won = profit > 0;
        const researchContractContext = researchSessionByContractRef.current.get(contractId);
        const researchSessionId = researchContractContext?.sessionId ?? null;
        if (researchContractContext) {
          const purchaseDetails = researchContractContext.purchase.details && typeof researchContractContext.purchase.details === "object"
            ? researchContractContext.purchase.details as Record<string, unknown> : {};
          researchRecorderRef.current?.recordContract(researchContractContext.sessionId, {
            ...researchContractContext.purchase,
            status: won ? "won" : "lost", profit, payout, settled_at: new Date().toISOString(),
            details: { ...purchaseDetails, settlement: contract },
          });
          researchSessionByContractRef.current.delete(contractId);
        }
        const isManualContract = manualContractIdsRef.current.has(contractId);
        const isSwiContract = swiContractIdsRef.current.has(contractId);
        if (isManualContract) manualContractIdsRef.current.delete(contractId);
        if (isSwiContract) swiContractIdsRef.current.delete(contractId);
        if (!isManualContract && !isSwiContract) runProfitRef.current += Number.isFinite(profit) ? profit : 0;
        if (researchSessionId && researchSessionIdRef.current && researchSessionId !== researchSessionIdRef.current && !isManualContract) {
          researchRecorderRef.current?.recordEvent("prior_run_contract_settled_during_current_run", { contract_id: contractId, origin_run_session_id: researchSessionId, profit, current_run_profit_after_settlement: runProfitRef.current });
        }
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
          researchRecorderRef.current?.finishSession("stopped", reachedTarget ? "profit_target_reached" : "loss_limit_reached");
          researchSessionIdRef.current = null;
          runningRef.current = false;
          pausedRef.current = false;
          setRunActive(false);
          setPaused(false);
          window.dispatchEvent(new CustomEvent("tricker:purchase-control", {
            detail: { paused: false, running: false, purchasesAllowed: false },
          }));
          setAccountNotice(reachedTarget ? "Profit target reached · Run stopped." : "Loss limit reached · Run stopped.");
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
      const previousAccount = accountIdentityRef.current;
      if (researchSessionIdRef.current && !swiEnabledRef.current && previousAccount?.accountId !== detail.accountId) researchRecorderRef.current?.recordEvent("trading_account_changed", { previous_account_id: previousAccount?.accountId ?? null, next_account_id: detail.accountId, next_account_type: detail.accountType, next_currency: detail.currency });
      accountIdentityRef.current = { accountId: detail.accountId, accountType: detail.accountType, currency: detail.currency };
      setAccountNotice("Connecting your selected Deriv account...");
      setAccountBalance(null);
      void client.connect(detail.token, { accountId: detail.accountId, currency: detail.currency, accountType: detail.accountType })
        .catch((error) => setAccountNotice(error instanceof Error ? error.message : "Deriv account connection failed."));
    };
    const handleAccountLogout = () => {
      if (researchSessionIdRef.current && !swiEnabledRef.current) researchRecorderRef.current?.recordEvent("trading_account_logout", { market_symbol: marketRef.current });
      accountIdentityRef.current = null;
      stopSwi();
      setAutoRunEnabled(false);
      client.disconnect();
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
      clientRef.current?.disconnect();
      clientRef.current = null;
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
    lastResearchTickEpochRef.current = null;
    if (researchSessionIdRef.current && !swiEnabledRef.current) researchRecorderRef.current?.recordEvent("analysis_window_size_changed", { previous_window_size: windowSize, next_window_size: next });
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
  const disconnectFeed = () => {
    clientRef.current?.disconnect();
    clientRef.current = null;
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
        catch { return buyFreshPositiveQuote(); }
      }
      return buyFreshPositiveQuote();
    };
    if (mode === "FAST") {
      setPendingPurchaseRequests(previous => previous + quantity);
      const requests = Array.from({ length: quantity }, async (_, index) => {
        try { await buyOne(index); }
        catch (error) {
          const message = error instanceof Error ? error.message : "Deriv purchase could not be confirmed.";
          if (researchSessionIdRef.current && !swiEnabledRef.current) researchRecorderRef.current?.recordEvent("purchase_request_failed", { strategy: "matches_differs", execution_mode: "FAST", purchase_index: index + 1, quantity, error: message });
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
        const message = error instanceof Error ? error.message : "Comparison purchase could not be completed.";
        if (researchSessionIdRef.current && !swiEnabledRef.current) researchRecorderRef.current?.recordEvent("purchase_request_failed", { strategy: "matches_differs", execution_mode: "NORMAL", purchase_index: index + 1, quantity, error: message });
        setAccountNotice(message);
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
  ) => {
    const canContinue = () => runningRef.current || swiEnabledRef.current;
    const quantity = Math.max(1, Math.min(100, Math.floor(settings.purchasesPerSignal || 1)));
    const mode = executionModeRef.current;
    const getEligibleQuote = async (entryCount: 2 | 3 | 4) => {
      if (generation !== evenOddRunGenerationRef.current || !feedHealthyRef.current ||
          !canContinue() || pausedRef.current || evenOddDirectionLockRef.current !== side) {
        throw new Error("Even/Odd direction changed or purchases were paused before quote authorization.");
      }
      let ranked = await client.rankEvenOddQuotes(settings.stake, market, values, entryCount, [side]);
      if (generation !== evenOddRunGenerationRef.current || !feedHealthyRef.current) {
        throw new Error("Market data changed during recovery. Waiting for a fresh signal.");
      }
      let quote = ranked[0];
      if (!quote) {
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
    const firstQuote = await getEligibleQuote(selectedEntryCount);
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
      const quote = index === 0 ? firstQuote : await getEligibleQuote(selectedEntryCount);
      if (generation !== evenOddRunGenerationRef.current || !feedHealthyRef.current ||
          !canContinue() || pausedRef.current || evenOddDirectionLockRef.current !== side) {
        throw new Error("Run changed, paused or direction changed; remaining purchases cancelled.");
      }
      return client.buyEvenOddFromQuote(quote, source);
    };

    if (mode === "FAST") {
      setPendingPurchaseRequests(previous => previous + quantity);
      const requests = Array.from({ length: quantity }, async (_, index) => {
        try { await buyOne(index); }
        catch (error) {
          const message = error instanceof Error ? error.message : "Deriv purchase could not be confirmed.";
          if (researchSessionIdRef.current && !swiEnabledRef.current) researchRecorderRef.current?.recordEvent("purchase_request_failed", { strategy: "even_odd", execution_mode: "FAST", purchase_index: index + 1, quantity, error: message });
          setAccountNotice("FAST Even/Odd purchase " + (index + 1) + "/" + quantity + " failed: " + message);
        } finally {
          setPendingPurchaseRequests(previous => Math.max(0, previous - 1));
        }
      });
      await Promise.all(requests);
      return;
    }

    for (let index = 0; index < quantity; index += 1) {
      if (generation !== evenOddRunGenerationRef.current || !feedHealthyRef.current ||
          !canContinue() || pausedRef.current || evenOddDirectionLockRef.current !== side) break;
      try {
        const contractId = await buyOne(index);
        await client.waitForContractSettlement(contractId);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Even/Odd purchase could not be completed.";
        if (researchSessionIdRef.current && !swiEnabledRef.current) researchRecorderRef.current?.recordEvent("purchase_request_failed", { strategy: "even_odd", execution_mode: "NORMAL", purchase_index: index + 1, quantity, error: message });
        setAccountNotice(message);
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
    if (researchSessionIdRef.current && !swiEnabledRef.current) researchRecorderRef.current?.recordEvent("matches_differs_scan_started", { market_symbol: marketRef.current, sample_ticks: sample.length, settings: buildRunResearchSettings(executionSettingsRef.current, executionModeRef.current, windowSize, thresholdDigitRef.current, matchDigitRef.current) });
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
      if (researchSessionIdRef.current && !swiEnabledRef.current) researchRecorderRef.current?.recordEvent("matches_differs_quote_selected", { side: best.side, digit: best.digit, estimated_win_probability: best.estimatedWinProbability, expected_profit: best.expectedProfit, ask_price: best.askPrice, payout: best.payout, ranked_candidate_count: ranked.length });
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
      latestResearchEvaluationRef.current = { strategy: "over_under", digit, entry_mode: settings.entryMode, previous_direction: previousDirection, previous_streak: previousStreak, candidates: evaluated.map(item => ({ entry_count: item.entryCount, should_buy: item.decision.shouldBuy, locked_side: item.decision.lockedSide, streak: item.decision.streak })), chosen_entry_count: chosen.entryCount, signal_qualified: decision.shouldBuy };
      if (researchSessionIdRef.current && !swiEnabledRef.current) researchRecorderRef.current?.recordEvent("entry_evaluation", latestResearchEvaluationRef.current ?? {});
      selectedEntryCount = chosen.entryCount;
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
        metrics: swiEnabledRef.current ? ["No automatic direction switching during SWI"] : ["40/50/100/200-tick windows are context, not direction-switch gates", "1,000-tick baseline retained"],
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
      latestResearchEvaluationRef.current = { strategy: "even_odd", digit, entry_mode: settings.entryMode, previous_direction: previousDirection, previous_streak: priorStreak, candidates: evaluated.map(item => ({ entry_count: item.entryCount, should_buy: item.decision.shouldBuy, locked_side: item.decision.lockedSide, streak: item.decision.streak })), chosen_entry_count: chosen.entryCount, signal_qualified: decision.shouldBuy };
      if (researchSessionIdRef.current && !swiEnabledRef.current) researchRecorderRef.current?.recordEvent("entry_evaluation", latestResearchEvaluationRef.current);
      selectedEntryCount = chosen.entryCount;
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
        metrics: swiEnabledRef.current ? ["No automatic direction switching during SWI"] : ["Opposite side above 50% in 20 and 30 ticks + non-negative newest-20 change", "40/50/100/200 windows are context only", "1,000-tick context retained"],
      });
      if (decision.streak.count > 0 && decision.streak.count <= (settings.entryMode === "AUTO" ? 4 : selectedEntryCount) && decision.streak.count !== previousStreakCount) recordDecision({ title: decision.shouldBuy ? "Entry pattern qualified" : "Opposite streak progressing", detail: decision.streak.count + " consecutive " + (decision.streak.side ?? "—") + " digits observed.", status: decision.shouldBuy ? "PASS" : "INFO", metrics: ["Entry configured: " + settings.entryMode, "Latest digit: " + digit] });
      const returnedToLockedSide = previousDirection && previousStreak.side !== null &&
        previousStreak.side !== previousDirection &&
        (digit % 2 === 0 ? "EVEN" : "ODD") === previousDirection;
      if (!decision.shouldBuy && decision.lockedSide && returnedToLockedSide) {
        const momentum = getParityMomentum(runtime.window.values, decision.lockedSide);
        if (momentum && !momentum.gaining) recordDecision({
          title: "Return touch skipped · momentum not confirmed",
          detail: "The opposite streak completed, but " + decision.lockedSide + " was not gaining at the return touch. Waiting for a fresh qualifying pattern.",
          status: "BLOCK",
          metrics: [
            "20 ticks: " + (momentum.window20Share * 100).toFixed(1) + "%",
            "30 ticks: " + (momentum.window30Share * 100).toFixed(1) + "%",
            "40 ticks: " + (momentum.window40Share * 100).toFixed(1) + "%",
            "Newest 20 vs preceding 30: " + (momentum.changePp >= 0 ? "+" : "") + momentum.changePp.toFixed(1) + " pp",
            "50 ticks: " + (momentum.window50Share * 100).toFixed(1) + "% · context only",
          ],
        });
      }
      if (!decision.shouldBuy || !decision.lockedSide) return;
      lockedSide = decision.lockedSide;
    }
    unsupportedModeNoticeRef.current = false;
    if (!lockedSide) return;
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
    if (!isOverUnder) {
      if (evenOddPurchasePendingRef.current) return;
      const client = tradingRef.current;
      if (!client) {
        setAccountNotice("Sign in to Deriv to place purchases. Your live analysis is continuing.");
        return;
      }
      const probabilitySample = runtime.window.values.slice(-1_000);
      if (probabilitySample.length !== 1_000) {
        setAccountNotice("Even/Odd purchase is waiting for a complete 1,000-tick probability sample.");
        return;
      }
      evenOddPurchasePendingRef.current = true;
      const signalGeneration = evenOddRunGenerationRef.current;
      void dispatchEvenOddPurchases(lockedSide as DigitSide, { ...executionSettingsRef.current, entryCount: selectedEntryCount }, client, probabilitySample, signalGeneration, swiEnabledRef.current ? "SWI" : "AUTO")
        .catch(error => {
          const message = error instanceof Error ? error.message : "Even/Odd edge assessment failed.";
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
    const placePurchase = () => {
      if (!feedHealthyRef.current) throw new Error("Market data is recovering. Waiting for fresh ticks.");
      return isOverUnder
        ? client.buyOverUnder(lockedSide as OverUnderSide, signalSettings.stake, market, swiEnabledRef.current ? "SWI" : "AUTO")
        : client.buyEvenOdd(lockedSide as DigitSide, signalSettings.stake, market, swiEnabledRef.current ? "SWI" : "AUTO");
    };
    const runSignalPurchases = async () => {
      if (mode === "FAST") {
        setPendingPurchaseRequests(previous => previous + quantity);
        const requests = Array.from({ length: quantity }, async (_, index) => {
          try { await placePurchase(); }
          catch (error) {
            const message = error instanceof Error ? error.message : "Deriv purchase could not be confirmed.";
            if (researchSessionIdRef.current && !swiEnabledRef.current) researchRecorderRef.current?.recordEvent("purchase_request_failed", { strategy: isOverUnder ? "over_under" : "even_odd", execution_mode: "FAST", purchase_index: index + 1, quantity, error: message });
            setAccountNotice("FAST purchase " + (index + 1) + "/" + quantity + " failed: " + message);
          } finally { setPendingPurchaseRequests(previous => Math.max(0, previous - 1)); }
        });
        void Promise.all(requests);
      } else {
        for (let index = 0; index < quantity; index += 1) {
          if (!feedHealthyRef.current || !runningRef.current || pausedRef.current) break;
          try {
            const contractId = await placePurchase();
            await client.waitForContractSettlement(contractId);
          } catch (error) {
            const message = error instanceof Error ? error.message : "Deriv purchase could not be completed.";
            if (researchSessionIdRef.current && !swiEnabledRef.current) researchRecorderRef.current?.recordEvent("purchase_request_failed", { strategy: isOverUnder ? "over_under" : "even_odd", execution_mode: "NORMAL", purchase_index: index + 1, quantity, error: message });
            setAccountNotice(message);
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
    if (researchSessionIdRef.current && !swiEnabledRef.current) researchRecorderRef.current?.recordEvent("market_feed_status", { status, message: message ?? null, market_symbol: marketRef.current });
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
        const client = tradingRef.current;
        if (!client || tradingStatusRef.current !== "CONNECTED") throw new Error("Trading session is not connected. No replacement batch was sent.");
        if (!feedHealthyRef.current) { await new Promise(resolve => window.setTimeout(resolve, 250)); continue; }
        setPendingPurchaseRequests(previous => previous + quantity);
        const results = await Promise.allSettled(Array.from({ length: quantity }, async (_, index) => {
          try {
            if (side === "EVEN" || side === "ODD") {
              const sample = runtime.window.values.slice(-1_000);
              const quotes = await client.rankEvenOddQuotes(settings.stake, market, sample, swiEntryCountRef.current, [side as DigitSide]);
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
        if (completedInitialRuns >= initialRuns && currentBalance >= startingBalance) {
          stopSwi(); setAutoRunEnabled(false);
          setAccountNotice("SWI complete · " + completedInitialRuns + " initial batches finished and starting balance restored.");
          break;
        }
        setAccountNotice("SWI · " + (completedInitialRuns < initialRuns ? "Initial batch " + (completedInitialRuns + 1) + " of " + initialRuns : "Recovery batch") + " · previous batch settled. Sending next batch.");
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
        setLastQuote(tick.quote);
        setRecentParity(items => [...items, digit % 2 === 0 ? "E" : "O"].slice(-100));
        setRecentThreshold(items => [...items, digit < thresholdDigitRef.current ? "U" : digit === thresholdDigitRef.current ? "E" : "O"].slice(-100));
        setRecentMatch(items => [...items, digit === matchDigitRef.current ? "M" : "D"].slice(-100));
        runtime.window.pushDigit(digit);
        digitComparisonHistoryRef.current.push(digit);
        if (digitComparisonHistoryRef.current.length > 1_000) digitComparisonHistoryRef.current.shift();
        lastDigitRef.current = digit;
        latestResearchEvaluationRef.current = null;
        considerEntry(digit, runtime);
        if (runningRef.current && researchSessionIdRef.current && !swiEnabledRef.current) {
          const previousEpoch = lastResearchTickEpochRef.current;
          const tickIntervalSeconds = previousEpoch !== null && tick.epoch > previousEpoch ? tick.epoch - previousEpoch : null;
          lastResearchTickEpochRef.current = tick.epoch;
          const settings = executionSettingsRef.current;
          const direction = settings.digitContract === "Even / Odd" ? evenOddDirectionLockRef.current : settings.digitContract === "Over / Under" ? overUnderDirectionLockRef.current : digitComparisonSelectionRef.current?.side ?? null;
          const streak = settings.digitContract === "Even / Odd" ? evenOddStreakRef.current : settings.digitContract === "Over / Under" ? overUnderStreakRef.current : null;
          const researchValues = digitComparisonHistoryRef.current.slice(-1_000);
          const tickSnapshot = { ...tick };
          const runStateSnapshot = {
            run_active: runningRef.current, paused: pausedRef.current, market_feed_healthy: feedHealthyRef.current,
            trading_status: tradingStatusRef.current, selected_account_id: accountIdentityRef.current?.accountId ?? null, account_type: accountIdentityRef.current?.accountType ?? null, live_execution_verified: LIVE_EXECUTION_VERIFIED,
            execution_mode: executionModeRef.current, trade_type: settings.tradeType, digit_contract: settings.digitContract,
            contract_side: settings.contractSide, entry_mode: settings.entryMode, entry_count_setting: settings.entryCount,
            purchases_per_signal: settings.purchasesPerSignal, stake: settings.stake, comparison_digit: settings.comparisonDigit, negative_ev_tolerance_percent: settings.negativeEvTolerancePercent,
            profit_target: settings.profitTarget, loss_limit: settings.lossLimit, direction, streak,
            purchase_batch_pending: evenOddPurchasePendingRef.current, run_profit: runProfitRef.current,
            account_balance: balanceRef.current, window_size: windowSize, window_ready: runtime.window.ready,
            runtime_window_tick_count: runtime.window.size,
            market_feed_generation: marketFeedGenerationRef.current, run_generation: evenOddRunGenerationRef.current,
            latest_entry_evaluation: latestResearchEvaluationRef.current,
            telemetry_dropped_requests: researchRecorderRef.current?.getDroppedCount() ?? 0,
          };
          const recorder = researchRecorderRef.current;
          queueMicrotask(() => {
            const observation = buildRunResearchObservation({ values: researchValues, tick: tickSnapshot, tickIntervalSeconds, runState: runStateSnapshot });
            recorder?.recordObservation(observation);
          });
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
        if (runningRef.current && researchSessionIdRef.current && !swiEnabledRef.current) researchRecorderRef.current?.recordEvent("market_history_loaded", { market_symbol: marketRef.current, history_tick_count: digits.length, initial_tick_digits: digits.slice(-1_000), parity_metrics: buildParityResearchMetrics(digits.slice(-1_000)) });
      },
    );
    clientRef.current = client;
    client.connect();
  };
  // Run/Pause/Stop control purchases independently from the public market feed.
  // Publish the current purchase-control state. The in-app entry loop also checks these refs directly before authorizing new automatic purchases.
  const updatePurchaseControl = (nextPaused: boolean, nextRunning: boolean) => {
    if (researchSessionIdRef.current && !swiEnabledRef.current) {
      researchRecorderRef.current?.recordEvent("run_control", { action: nextRunning ? (nextPaused ? "pause" : (runningRef.current ? "resume" : "start")) : "stop", previous_paused: pausedRef.current, previous_running: runningRef.current, next_paused: nextPaused, next_running: nextRunning });
      if (nextRunning) researchRecorderRef.current?.setStatus(nextPaused ? "paused" : "running");
    }
    pausedRef.current = nextPaused;
    runningRef.current = nextRunning;
    setPaused(nextPaused);
    setRunActive(nextRunning);
    window.dispatchEvent(new CustomEvent("tricker:purchase-control", {
      detail: { paused: nextPaused, running: nextRunning, purchasesAllowed: nextRunning && !nextPaused },
    }));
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
    const settings = executionSettingsRef.current;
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
    researchSessionIdRef.current = null;
    lastResearchTickEpochRef.current = null;
    try {
      const identity = accountIdentityRef.current;
      if (identity?.accountId) {
        const sessionId = researchRecorderRef.current?.startSession({
          accountId: identity.accountId, marketSymbol: market,
          settingsSnapshot: { ...buildRunResearchSettings(settings, executionModeRef.current, windowSize, thresholdDigitRef.current, matchDigitRef.current), account_type: identity.accountType, account_currency: identity.currency },
          initialState: { ...buildParityResearchMetrics(digitComparisonHistoryRef.current.slice(-1_000)), tick_count: runtime.window.size, research_tick_count: digitComparisonHistoryRef.current.length, window_size: windowSize, window_ready: runtime.window.ready, initial_direction: initialDirection, market_feed_healthy: feedHealthyRef.current, trading_status: tradingStatusRef.current, account_balance: balanceRef.current, started_at: new Date().toISOString() },
          initialTickDigits: digitComparisonHistoryRef.current.slice(-1_000),
        });
        researchSessionIdRef.current = sessionId ?? null;
        if (sessionId) researchRecorderRef.current?.recordEvent("run_started", { market_symbol: market, initial_direction: initialDirection, settings: buildRunResearchSettings(settings, executionModeRef.current, windowSize, thresholdDigitRef.current, matchDigitRef.current) });
      } else {
        setAccountNotice("Research recording unavailable · Sign in to Deriv to save Run observations. Trading logic is unchanged.");
      }
    } catch {
      researchSessionIdRef.current = null;
    }
    updatePurchaseControl(false, true);
    connectFeed();
    if (settings.tradeType === "Digits" && settings.digitContract === "Matches / Differs") {
      void prepareDigitComparisonRun();
    }
  };
  const pauseFeed = () => updatePurchaseControl(true, true);
  const resumeFeed = () => updatePurchaseControl(false, true);
  // Stop ends the run and prevents new entry signals. Requests already in progress may still complete; confirmed contracts are not closed. Public market data remains connected.
  const stopFeed = () => {
    stopSwi();
    setAutoRunEnabled(false);
    evenOddRunGenerationRef.current += 1;
    evenOddPurchasePendingRef.current = false;
    updatePurchaseControl(false, false);
    researchRecorderRef.current?.finishSession("stopped", "user_stop");
    researchSessionIdRef.current = null;
  };
  useEffect(() => {
    if (feedWantedRef.current) {
      connectFeed();
    }
  }, [market, windowSize]);
  const changeMarket = (symbol: string) => {
    if (symbol === market) return;
    if (researchSessionIdRef.current && !swiEnabledRef.current) researchRecorderRef.current?.recordEvent("market_changed_during_run", { previous_market: market, next_market: symbol });
    lastResearchTickEpochRef.current = null;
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
      <nav className="main-tabs flex w-full min-w-0 flex-wrap items-stretch" aria-label="Main sections"><button className={`min-w-0 flex-1 whitespace-normal px-1 py-3 text-xs sm:min-w-[150px] sm:flex-none sm:px-5 sm:text-sm ${activeTab === "builder" ? "selected" : ""}`} onClick={() => setActiveTab("builder")}>Bot Builder</button><button className={`min-w-0 flex-1 whitespace-normal px-1 py-3 text-xs sm:min-w-[150px] sm:flex-none sm:px-5 sm:text-sm ${activeTab === "analyzer" ? "selected" : ""}`} onClick={() => setActiveTab("analyzer")}>Tool Analyzer</button><button className={`min-w-0 flex-1 whitespace-normal px-1 py-3 text-xs sm:min-w-[150px] sm:flex-none sm:px-5 sm:text-sm ${activeTab === "intelligence" ? "selected" : ""}`} onClick={() => setActiveTab("intelligence")}>Live Intelligence</button></nav>
      {activeTab === "analyzer" && (
      <section className="analyzer-toolbar flex w-full min-w-0 flex-wrap items-end gap-3 sm:gap-4">
        <label>MARKET<select value={market} disabled={marketsLoading || markets.length === 0} onChange={(e) => changeMarket(e.target.value)}>{!market && <option value="">{marketsLoading ? "Discovering markets..." : "No markets available"}</option>}{markets.map(item => <option key={item.symbol} value={item.symbol}>{item.label}</option>)}</select></label>
        <label>TICK WINDOW<input type="number" min="10" max="100000" step="10" value={windowSizeInput} onChange={e => setWindowSizeInput(e.target.value)} onBlur={() => changeWindowSize(Number(windowSizeInput))} onKeyDown={e => { if (e.key === "Enter") changeWindowSize(Number(windowSizeInput)); }}/></label>
        <span className="analyzer-connection" title={marketDiscoveryError || feedMessage}>{marketsLoading ? "DISCOVERING MARKETS" : marketDiscoveryError ? "MARKET LIST ERROR" : (displayFeedStatus?.replace("_"," ") ?? "")}</span>
      </section>
      )}
      </div>
      <div className={`app-sticky-header-spacer ${activeTab === "analyzer" ? "has-analyzer-toolbar" : ""}`} aria-hidden="true" />
      {activeTab === "builder" ? <BotBuilder market={market} markets={markets} marketsLoading={marketsLoading} initialSettings={executionSettings} matchDigit={matchDigit} onMatchDigitChange={setMatchDigit} onMarketChange={changeMarket} onSaveSettings={(settings) => {
        if (researchSessionIdRef.current && !swiEnabledRef.current) researchRecorderRef.current?.recordEvent("execution_settings_changed", { previous: buildRunResearchSettings(executionSettingsRef.current, executionModeRef.current, windowSize, thresholdDigitRef.current, matchDigitRef.current), next: buildRunResearchSettings(settings, executionModeRef.current, windowSize, thresholdDigitRef.current, matchDigitRef.current) });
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
        <div className="analysis-title"><div><small>THRESHOLD DISTRIBUTION</small><h2>Over/Under</h2></div><button className="more-button" onClick={()=>setShowMoreThreshold(v=>!v)}>{showMoreThreshold?"Less":"More"}</button><label className="threshold-control">Threshold <select value={thresholdDigit} onChange={e=>{const next=Number(e.target.value);if(researchSessionIdRef.current&&!swiEnabledRef.current)researchRecorderRef.current?.recordEvent("analysis_threshold_display_changed",{previous:thresholdDigitRef.current,next});setThresholdDigit(next)}}>{[1,2,3,4,5,6,7,8].map(n=><option key={n} value={n}>{n}</option>)}</select></label></div>
        <div className="analysis-triple">
          {[{name:"Under",count:underCount,color:"even-fill"},{name:"Equal",count:equalCount,color:"equal-fill"},{name:"Over",count:overCount,color:"odd-fill"}].map(item=><div className="analysis-stat" key={item.name}><div><span>{item.name}</span><b>{item.count.toLocaleString()} <small>{total?(item.count/total*100).toFixed(1)+"%":"—"}</small></b></div><div className="analysis-track"><i className={item.color} style={{width:(total?item.count/total*100:0)+"%"}}/></div></div>)}
        </div>
        <div className="recent-line"><span>Recent U/E/O</span><div className="mini-circles">{recentThreshold.slice(showMoreThreshold?-100:-10).reverse().map((v,i)=><i key={i} className={v==="U"?"recent-even":v==="E"?"recent-equal":"recent-odd"}>{v}</i>)}</div></div>
      </section>
      <section className="analyzer-card analysis-section">
        <div className="analysis-title"><div><small>DIGIT COMPARISON</small><h2>Matches/Differs</h2></div><button className="more-button" onClick={()=>setShowMoreMatch(v=>!v)}>{showMoreMatch?"Less":"More"}</button><label className="threshold-control">Match digit <select value={matchDigit} onChange={e=>{const next=Number(e.target.value);if(researchSessionIdRef.current&&!swiEnabledRef.current)researchRecorderRef.current?.recordEvent("analysis_match_digit_display_changed",{previous:matchDigitRef.current,next});setMatchDigit(next)}}>{Array.from({length:10},(_,n)=><option key={n} value={n}>{n}</option>)}</select></label></div>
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
    <TradingSidebar autoRunEnabled={autoRunEnabled} onAutoRunToggle={() => { if (autoRunEnabled) { stopSwi(); setAutoRunEnabled(false); setAccountNotice("SWI OFF · No new batches will be sent; existing contracts continue."); } else if (!market) { setAccountNotice("Select a market before enabling SWI."); } else if (tradingStatus !== "CONNECTED") { setAccountNotice("Sign in to Deriv before enabling SWI."); } else if (executionSettings.tradeType !== "Digits" || !["Even / Odd", "Over / Under"].includes(executionSettings.digitContract)) { setAccountNotice("SWI supports only Bot Builder Digits · Even/Odd and Over/Under."); } else if (accountBalance === null || !Number.isFinite(accountBalance.value)) { setAccountNotice("SWI cannot start until your Deriv account balance is available."); } else { const runtime = runtimeFor(market); const settings = { ...executionSettingsRef.current }; if (runtime.window.values.length < 1000) { setAccountNotice("SWI is waiting for the complete 1,000-tick market sample before evaluating the entry trigger."); } else { swiDirectionRef.current = resolveSwiDirection(settings, runtime); swiEntryReadyRef.current = false; swiStartingBalanceRef.current = accountBalance.value; balanceRef.current = accountBalance.value; evenOddDirectionLockRef.current = swiDirectionRef.current === "EVEN" || swiDirectionRef.current === "ODD" ? swiDirectionRef.current : null; evenOddStreakRef.current = { side: null, count: 0 }; overUnderDirectionLockRef.current = swiDirectionRef.current === "OVER_4" || swiDirectionRef.current === "UNDER_5" ? swiDirectionRef.current : null; overUnderStreakRef.current = { side: null, count: 0 }; setDisplayDirection(swiDirectionRef.current); setDisplayStreak({ side: null, count: 0 }); pausedRef.current = false; swiGenerationRef.current += 1; const generation = swiGenerationRef.current; swiEnabledRef.current = true; setAutoRunEnabled(true); connectFeed(); void runSwiBatches(generation, runtime, settings); } } }} executionMode={executionMode} onExecutionModeChange={mode => { if (researchSessionIdRef.current && !swiEnabledRef.current) researchRecorderRef.current?.recordEvent("execution_mode_changed", { previous: executionModeRef.current, next: mode }); setExecutionMode(mode); executionModeRef.current = mode; }} pendingPurchaseRequests={pendingPurchaseRequests} manualPurchasePending={manualPurchasePending} collapsed={sidebarCollapsed} onToggleCollapse={() => setSidebarCollapsed(value => !value)} feedStatus={displayFeedStatus} running={runActive} paused={paused} onRun={startRun} onPause={pauseFeed} onResume={resumeFeed} onStop={stopFeed} journal={journal} onReset={() => { setJournal([]); setTradeStats({ purchases: 0, totalStake: 0, totalPayout: 0, wins: 0, losses: 0, netProfit: 0 }); setTradeRecords([]); settledContractsRef.current.clear(); runProfitRef.current = 0; }} tradeStats={tradeStats} tradeRecords={tradeRecords} showManualOverUnder={executionSettings.tradeType === "Digits" && executionSettings.digitContract === "Over / Under"} tradingConnected={tradingStatus === "CONNECTED"} onManualBuy={manualBuyOverUnder} />
    </div>
  );
}

function BotBuilder({market,markets,marketsLoading,initialSettings,matchDigit,onMatchDigitChange,onMarketChange,onSaveSettings}:{market:string;markets:DerivMarket[];marketsLoading:boolean;initialSettings:ExecutionSettings;matchDigit:number;onMatchDigitChange:(digit:number)=>void;onMarketChange:(value:string)=>void;onSaveSettings:(settings:ExecutionSettings)=>void}) {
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
  const sections = ["Trade parameters","Purchase conditions","Sell conditions (optional)","Restart trading conditions","Analysis","Utility"];
  const visibleSections = sections.filter(item=>item.toLowerCase().includes(search.toLowerCase()));
  const quickStrategy = () => {
    setTradeType("Digits"); setDigitContract("Even / Odd"); setContractSide("Both"); onMatchDigitChange(0);
    setSampleSize("1,000 ticks"); setEntryRule("3 consecutive opposite results");
    setSection("Trade parameters"); setSaved(false);
  };
  return <section className="builder-workspace !grid w-full min-w-0 !grid-cols-1 gap-3 lg:!grid-cols-[220px_minmax(0,1fr)] xl:!grid-cols-[220px_minmax(0,1fr)]">
    <aside className="builder-blocks min-w-0 lg:max-h-none">
      <button className="quick-strategy" onClick={quickStrategy}>Quick strategy</button>
      <h3>Blocks menu</h3>
      <input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search" aria-label="Search blocks" />
      {visibleSections.map(item=><button key={item} className={section===item?"block-group active":"block-group"} onClick={()=>setSection(item)}>{item}</button>)}
      {!visibleSections.length && <p className="builder-help">No matching section.</p>}
    </aside>
    <div className="builder-canvas !grid min-w-0 !grid-cols-1 gap-3 lg:!grid-cols-2">
      <div className="builder-tools"><span>Strategy setup</span><button onClick={()=>setSaved(false)} title="Refresh setup">↻</button><button onClick={quickStrategy} title="Reset strategy">↶</button><span className="builder-tool-hint">Changes are saved in this session</span></div>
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
      <div className="builder-save-row"><div><b>{saved?"Setup saved":"Strategy setup"}</b><small>{saved?"Your choices are active for this session.":"Review your settings before saving."}</small></div><button className="builder-save" onClick={()=>{const stakeValue=Number(stake);const targetValue=Number(target);const lossValue=Number(stopLoss);const negativeEvToleranceValue=Number(negativeEvTolerancePercent);if(!Number.isFinite(stakeValue)||stakeValue<0.35||!Number.isFinite(targetValue)||targetValue<0||!Number.isFinite(lossValue)||lossValue<0||!Number.isFinite(negativeEvToleranceValue)||negativeEvToleranceValue<0||negativeEvToleranceValue>100)return;const quantity=Number(purchasesPerSignal);if(!Number.isInteger(quantity)||quantity<1||quantity>100)return;const entryMode: "AUTO" | "2" | "3" | "4" = entryRule === "AUTO" ? "AUTO" : entryRule.startsWith("2") ? "2" : entryRule.startsWith("4") ? "4" : "3";const entryCount:2|3|4=entryMode === "AUTO" ? 2 : Number(entryMode) as 2|3|4;const comparisonDigitValue=matchDigit;if(!Number.isInteger(comparisonDigitValue)||comparisonDigitValue<0||comparisonDigitValue>9)return;onSaveSettings({stake:stakeValue,profitTarget:targetValue,lossLimit:lossValue,entryCount,entryMode,tradeType,digitContract,contractSide,comparisonDigit:comparisonDigitValue,purchasesPerSignal:quantity,swiRuns:Math.max(1,Math.min(10,Math.floor(Number(swiRuns)||3))),negativeEvTolerancePercent:negativeEvToleranceValue});setSaved(true);}}>Save setup</button></div>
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
  return <aside className={`trade-sidebar fixed left-3 top-3 z-50 flex ${collapsed ? "h-[42px] w-[62px]" : "h-[calc(100dvh-24px)] w-[270px] xl:w-[330px]"} min-h-0 min-w-0 max-w-[calc(100vw_-_24px)] flex-col overflow-x-hidden overflow-y-auto overscroll-contain${collapsed ? " is-collapsed" : ""}`}>
    <button className="sidebar-collapse-toggle" onClick={onToggleCollapse} aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} title={collapsed ? "Expand sidebar" : "Collapse sidebar"}>{collapsed ? "‹" : "›"}<span>{collapsed ? "Expand" : "Collapse"}</span></button>
    <div className="sidebar-controls">
      <button className="sidebar-run" onClick={onRun} disabled={active}><span>▶</span> Run</button>
      <button type="button" role="switch" aria-checked={autoRunEnabled} className={"sidebar-auto-run" + (autoRunEnabled ? " is-on" : "")} onClick={onAutoRunToggle}><span>SWI</span><i aria-hidden="true"><b /></i></button>
      <button className="execution-setting" onClick={()=>onExecutionModeChange(executionMode==="FAST"?"NORMAL":"FAST")} aria-label="Change execution speed"><small>Execution</small><b>{executionMode}</b><span className={"execution-switch "+(executionMode==="FAST"?"is-fast":"")}><i/></span></button>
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
  </aside>;
}
