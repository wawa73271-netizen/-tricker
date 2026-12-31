import { estimateConditionalParity } from "./even-odd-intelligence";
export type TradingStatus = "DISCONNECTED" | "AUTHENTICATING" | "CONNECTED" | "RECONNECTING" | "ERROR";
export type DigitSide = "EVEN" | "ODD";
export type OverUnderSide = "OVER_4" | "UNDER_5";
export type DigitComparisonSide = "MATCHES" | "DIFFERS";
export type TradeSide = DigitSide | OverUnderSide | DigitComparisonSide;
export type EvenOddQuote = {
  operationId?: string;
  signalId?: string;
  purchaseIndex?: number;
  purchaseCount?: number;
  side: DigitSide;
  proposalId: string;
  askPrice: number;
  payout: number;
  estimatedWinProbability: number;
  lowerBound95: number;
  expectedProfit: number;
  conservativeExpectedProfit: number;
  samples: number;
};

export type DigitComparisonQuote = {
  operationId?: string;
  side: DigitComparisonSide; digit: number; proposalId: string;
  askPrice: number; payout: number; estimatedWinProbability: number;
  expectedProfit: number; expectedReturn: number;
};

export function calculateDigitComparisonExpectedValue(
  side: DigitComparisonSide, matchingTicks: number, sampleSize: number,
  askPrice: number, payout: number,
): { estimatedWinProbability: number; expectedProfit: number; expectedReturn: number } {
  if (!Number.isFinite(matchingTicks) || !Number.isInteger(matchingTicks) || matchingTicks < 0 ||
      !Number.isFinite(sampleSize) || !Number.isInteger(sampleSize) || sampleSize <= 0 ||
      matchingTicks > sampleSize || !Number.isFinite(askPrice) || askPrice <= 0 ||
      !Number.isFinite(payout) || payout <= 0) {
    throw new RangeError("Invalid digit comparison probability or quote values.");
  }
  const matchProbability = matchingTicks / sampleSize;
  const estimatedWinProbability = side === "MATCHES" ? matchProbability : 1 - matchProbability;
  const expectedProfit = estimatedWinProbability * payout - askPrice;
  return { estimatedWinProbability, expectedProfit, expectedReturn: expectedProfit / askPrice };
}
export type TradingAccount = { accountId: string; currency: string; accountType: string };
export type DigitContractSpec = { side: TradeSide; contractType: "DIGITEVEN" | "DIGITODD" | "DIGITOVER" | "DIGITUNDER" | "DIGITMATCH" | "DIGITDIFF"; barrier?: string };
export function getDigitContractSpec(side: TradeSide, comparisonDigit?: number): DigitContractSpec {
  switch (side) {
    case "EVEN": return { side, contractType: "DIGITEVEN" };
    case "ODD": return { side, contractType: "DIGITODD" };
    case "OVER_4": return { side, contractType: "DIGITOVER", barrier: "4" };
    case "UNDER_5": return { side, contractType: "DIGITUNDER", barrier: "5" };
    case "MATCHES":
    case "DIFFERS":
      if (!Number.isInteger(comparisonDigit) || comparisonDigit! < 0 || comparisonDigit! > 9) {
        throw new RangeError("Comparison digit must be an integer from 0 to 9.");
      }
      return { side, contractType: side === "MATCHES" ? "DIGITMATCH" : "DIGITDIFF", barrier: String(comparisonDigit) };
  }
}

export class PurchaseOutcomeUnknownError extends Error {
  readonly code = "PURCHASE_OUTCOME_UNKNOWN";
  constructor(requestType: string) {
    super("Deriv did not confirm the " + requestType + " request before the connection or response timed out. The purchase outcome is unknown. Check Deriv Transactions/Open Positions before attempting another purchase.");
    this.name = "PurchaseOutcomeUnknownError";
  }
}

type ExecutionTrace = { source: "AUTO" | "MANUAL" | "SWI"; operationId: string; signalId?: string; purchaseIndex?: number; purchaseCount?: number };
type Pending = { resolve: (value: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout>; telemetry?: ExecutionTrace; sentAt?: number; requestType?: string };
type Message = { req_id?: number; msg_type?: string; error?: { message?: string; code?: string }; proposal?: { id?: string; ask_price?: number; payout?: number; contract_type?: string; barrier?: string | number }; buy?: { contract_id?: number; buy_price?: number; payout?: number }; balance?: { balance?: number; currency?: string }; subscription?: { id?: string | number }; proposal_open_contract?: Record<string, any> };
type QueuedRequest = { type: string; payload: Record<string, unknown>; resolve: (value: any) => void; reject: (error: Error) => void; telemetry?: ExecutionTrace; queuedAt: number };

export class DerivTradingClient {
  private socket: WebSocket | null = null;
  private token = "";
  private account: TradingAccount | null = null;
  private requestId = 0;
  private pending = new Map<number, Pending>();
  private requestQueue: QueuedRequest[] = [];
  private requestTimes: number[] = [];
  private requestQueueTimer: ReturnType<typeof setTimeout> | null = null;
  private contractSubscriptions = new Map<number, string>();
  private contractMonitoringRequests = new Set<number>();
  private contractMonitoringRetryTimers = new Map<number, ReturnType<typeof setTimeout>>();
  private contractMonitoringRetryAttempts = new Map<number, number>();
  private settledContracts = new Set<number>();
  private expectedContracts = new Map<number, { contractType: string; barrier?: string }>();
  private contractOperationIds = new Map<number, string>();
  private contractExecutionSources = new Map<number, "AUTO" | "MANUAL" | "SWI">();
  private settlementWaiters = new Map<number, Array<{ resolve: () => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>>();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private closedByUser = false;
  private connecting = false;
  private status: (status: TradingStatus, message?: string) => void;
  private onRequestError: (code: string | null, message: string) => void;
  private onBalance: (balance: number, currency: string) => void;
  private onContract: (contract: Record<string, any>, operationId?: string) => void;
  private onPurchase: (result: { contractId: number; buyPrice?: number; payout?: number; side: TradeSide; contractType: string; barrier?: string; source?: "AUTO" | "MANUAL" | "SWI"; operationId?: string; currency?: string }) => void;
  private onExecutionEvent: (eventType: string, payload: Record<string, unknown>, source: "AUTO" | "MANUAL" | "SWI") => void;

  constructor(handlers: {
    onStatus: (status: TradingStatus, message?: string) => void;
    onRequestError?: (code: string | null, message: string) => void;
    onBalance?: (balance: number, currency: string) => void;
    onContract?: (contract: Record<string, any>, operationId?: string) => void;
    onPurchase?: (result: { contractId: number; buyPrice?: number; payout?: number; side: TradeSide; contractType: string; barrier?: string; source?: "AUTO" | "MANUAL" | "SWI"; operationId?: string; currency?: string }) => void;
    onExecutionEvent?: (eventType: string, payload: Record<string, unknown>, source: "AUTO" | "MANUAL" | "SWI") => void;
  }) {
    this.status = handlers.onStatus;
    this.onRequestError = handlers.onRequestError ?? (() => undefined);
    this.onBalance = handlers.onBalance ?? (() => undefined);
    this.onContract = handlers.onContract ?? (() => undefined);
    this.onPurchase = handlers.onPurchase ?? (() => undefined);
    this.onExecutionEvent = handlers.onExecutionEvent ?? (() => undefined);
  }

  async connect(token: string, account: TradingAccount): Promise<void> {
    if (!token || !account.accountId) throw new Error("Sign in and select a Deriv account first.");
    if (this.account?.accountId === account.accountId && this.token === token && this.socket?.readyState === WebSocket.OPEN) return;
    this.disconnect();
    this.closedByUser = false;
    this.token = token;
    this.account = account;
    await this.openAuthenticatedSocket();
  }

  disconnect(): void {
    this.closedByUser = true;
    this.connecting = false;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    const socket = this.socket;
    this.socket = null;
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close(1000, "Account signed out or changed");
    this.rejectPendingRequests(new Error("Trading connection closed."));
    this.contractSubscriptions.clear();
    this.contractMonitoringRetryTimers.forEach(timer => clearTimeout(timer));
    this.contractMonitoringRetryTimers.clear();
    this.contractMonitoringRequests.clear();
    this.contractMonitoringRetryAttempts.clear();
    // Keep the rolling request history across logout/reconnect so a quick
    // re-authentication cannot accidentally reset the local rate budget.
    this.settlementWaiters.forEach(waiters => waiters.forEach(waiter => { clearTimeout(waiter.timer); waiter.reject(new Error("Trading connection closed before contract settlement.")); }));
    this.settlementWaiters.clear();
    this.token = "";
    this.account = null;
    this.status("DISCONNECTED");
  }

  async buyEvenOdd(side: DigitSide, stake: number, symbol: string, source: "AUTO" | "MANUAL" | "SWI" = "AUTO", signalId?: string, purchaseIndex?: number, purchaseCount?: number): Promise<number> {
    return this.buyDigitContract(side, stake, symbol, undefined, source, signalId, purchaseIndex, purchaseCount);
  }

  async buyOverUnder(side: OverUnderSide, stake: number, symbol: string, source: "AUTO" | "MANUAL" | "SWI" = "AUTO", signalId?: string, purchaseIndex?: number, purchaseCount?: number): Promise<number> {
    return this.buyDigitContract(side, stake, symbol, undefined, source, signalId, purchaseIndex, purchaseCount);
  }

  async buyDigitComparison(side: DigitComparisonSide, comparisonDigit: number, stake: number, symbol: string, source: "AUTO" | "MANUAL" | "SWI" = "AUTO"): Promise<number> {
    return this.buyDigitContract(side, stake, symbol, comparisonDigit, source);
  }

  /**
   * Estimate the triggered Even/Odd side from non-overlapping historical
   * outcomes after the configured opposite-parity streak, then attach live
   * Deriv proposal pricing. At least 30 historical examples are required.
   * Both observed expected net and the 95% Wilson-bound expected net are
   * returned; the purchase controller applies the configured observed-net
   * tolerance. The lower bound is not itself a hard purchase veto.
   */
  async rankEvenOddQuotes(
    stake: number,
    symbol: string,
    values: readonly number[],
    oppositeStreak: 2 | 3 | 4,
    candidates: readonly DigitSide[],
    source: "AUTO" | "SWI" = "AUTO",
    signalId?: string,
    purchaseIndex?: number,
    purchaseCount?: number,
  ): Promise<EvenOddQuote[]> {
    if (!Number.isFinite(stake) || stake <= 0) throw new Error("Stake must be greater than zero.");
    if (values.length !== 1_000 || values.some(value => !Number.isInteger(value) || value < 0 || value > 9)) {
      throw new Error("Even/Odd probability assessment requires exactly 1,000 valid consecutive ticks.");
    }
    if (!this.account || this.socket?.readyState !== WebSocket.OPEN) throw new Error("Your Deriv trading connection is not ready.");
    const requests = candidates.map(async (side): Promise<EvenOddQuote | null> => {
      const estimate = estimateConditionalParity(values, side, oppositeStreak);
      if (estimate.samples < 30) return null;
      const spec = getDigitContractSpec(side);
      const operationId = crypto.randomUUID();
      const response = await this.request("proposal", {
        proposal: 1, amount: stake, basis: "stake", contract_type: spec.contractType,
        currency: this.account!.currency, duration: 1, duration_unit: "t",
        underlying_symbol: symbol,
      }, { source, operationId, signalId, purchaseIndex, purchaseCount });
      const proposal = response?.proposal;
      if (!proposal?.id) throw new Error("Deriv did not return a valid " + side + " quote.");
      if (proposal.contract_type && proposal.contract_type !== spec.contractType) throw new Error("Deriv returned a mismatched Even/Odd contract type.");
      const askPrice = Number(proposal.ask_price);
      const payout = Number(proposal.payout);
      if (!Number.isFinite(askPrice) || askPrice <= 0 || !Number.isFinite(payout) || payout <= 0) {
        throw new Error("Deriv returned incomplete pricing for " + side + ".");
      }
      const expectedProfit = estimate.probability * payout - askPrice;
      const conservativeExpectedProfit = estimate.lowerBound95 * payout - askPrice;
      return {
        operationId, signalId, purchaseIndex, purchaseCount, side, proposalId: String(proposal.id), askPrice, payout,
        estimatedWinProbability: estimate.probability,
        lowerBound95: estimate.lowerBound95,
        expectedProfit, conservativeExpectedProfit, samples: estimate.samples,
      };
    });
    const quotes = (await Promise.all(requests)).filter((quote): quote is EvenOddQuote => quote !== null);
    return quotes.sort((a, b) => b.conservativeExpectedProfit - a.conservativeExpectedProfit);
  }

  /** Buy the exact live proposal selected by the Even/Odd purchase controller after its configured observed-net tolerance check. */
  async buyEvenOddFromQuote(quote: EvenOddQuote, source: "AUTO" | "SWI" = "AUTO"): Promise<number> {
    if (!quote?.proposalId || !Number.isFinite(quote.askPrice) || quote.askPrice <= 0) {
      throw new Error("The selected Even/Odd quote is invalid.");
    }
    if (!this.account || this.socket?.readyState !== WebSocket.OPEN) throw new Error("Your Deriv trading connection is not ready.");
    const spec = getDigitContractSpec(quote.side);
    const operationId = quote.operationId ?? crypto.randomUUID();
    const bought = await this.request("buy", { buy: quote.proposalId, price: quote.askPrice }, { source, operationId, signalId: quote.signalId, purchaseIndex: quote.purchaseIndex, purchaseCount: quote.purchaseCount });
    const contractId = Number(bought?.buy?.contract_id);
    if (!Number.isFinite(contractId)) throw new PurchaseOutcomeUnknownError("buy acknowledgement");
    this.expectedContracts.set(contractId, { contractType: spec.contractType });
    this.contractOperationIds.set(contractId, operationId);
    this.contractExecutionSources.set(contractId, source);
    this.onPurchase({
      contractId, buyPrice: bought.buy.buy_price, payout: bought.buy.payout,
      side: quote.side, contractType: spec.contractType, source, operationId, currency: this.account.currency,
    });
    this.watchContract(contractId);
    return contractId;
  }

  /** Rank candidate contracts using empirical probability from exactly 1,000 ticks and live Deriv quotes. */
  async rankDigitComparisonQuotes(
    stake: number, symbol: string, digitCounts: readonly number[],
    candidates: readonly { side: DigitComparisonSide; digit: number }[] =
      Array.from({ length: 10 }, (_, digit) => [
        { side: "MATCHES" as const, digit }, { side: "DIFFERS" as const, digit },
      ]).flat(),
    source: "AUTO" | "SWI" = "AUTO",
  ): Promise<DigitComparisonQuote[]> {
    if (!Number.isFinite(stake) || stake <= 0) throw new Error("Stake must be greater than zero.");
    if (digitCounts.length !== 10 || digitCounts.some(count => !Number.isFinite(count) || count < 0)) {
      throw new Error("Digit comparison requires ten valid digit counts.");
    }
    const sampleSize = digitCounts.reduce((sum, count) => sum + count, 0);
    if (sampleSize !== 1_000) throw new Error("Digit comparison requires exactly 1,000 consecutive ticks.");
    const account = this.account;
    if (!account || this.socket?.readyState !== WebSocket.OPEN) throw new Error("Your Deriv trading connection is not ready.");
    const requests = candidates.map(async ({ side, digit }): Promise<DigitComparisonQuote> => {
      const spec = getDigitContractSpec(side, digit);
      const operationId = crypto.randomUUID();
      const response = await this.request("proposal", {
        proposal: 1, amount: stake, basis: "stake", contract_type: spec.contractType,
        barrier: spec.barrier, currency: account.currency, duration: 1,
        duration_unit: "t", underlying_symbol: symbol,
      }, { source, operationId });
      const proposal = response?.proposal;
      if (!proposal?.id) throw new Error("Deriv did not return a valid quote for " + side + " digit " + digit + ".");
      if (proposal.contract_type && proposal.contract_type !== spec.contractType) throw new Error("Deriv returned a mismatched contract type.");
      if (proposal.barrier !== undefined && String(proposal.barrier) !== String(digit)) throw new Error("Deriv returned a mismatched barrier.");
      const askPrice = Number(proposal.ask_price);
      const payout = Number(proposal.payout);
      if (!Number.isFinite(askPrice) || askPrice <= 0 || !Number.isFinite(payout) || payout <= 0) {
        throw new Error("Deriv returned incomplete pricing for " + side + " digit " + digit + ".");
      }
      const estimate = calculateDigitComparisonExpectedValue(side, digitCounts[digit], sampleSize, askPrice, payout);
      return { operationId, side, digit, proposalId: String(proposal.id), askPrice, payout, ...estimate };
    });
    const quotes = await Promise.all(requests);
    return quotes.sort((a, b) => b.expectedProfit - a.expectedProfit);
  }

  /** Buy the exact quote chosen by the automatic comparison scan. */
  async buyDigitComparisonFromQuote(quote: DigitComparisonQuote, source: "AUTO" | "SWI" = "AUTO"): Promise<number> {
    if (!quote?.proposalId || !Number.isFinite(quote.askPrice) || quote.askPrice <= 0) throw new Error("The selected Matches/Differs quote is invalid.");
    if (!this.account || this.socket?.readyState !== WebSocket.OPEN) throw new Error("Your Deriv trading connection is not ready.");
    const spec = getDigitContractSpec(quote.side, quote.digit);
    const operationId = quote.operationId ?? crypto.randomUUID();
    const bought = await this.request("buy", { buy: quote.proposalId, price: quote.askPrice }, { source, operationId });
    const contractId = Number(bought?.buy?.contract_id);
    if (!Number.isFinite(contractId)) throw new PurchaseOutcomeUnknownError("buy acknowledgement");
    this.expectedContracts.set(contractId, { contractType: spec.contractType, barrier: spec.barrier });
    this.contractOperationIds.set(contractId, operationId);
    this.contractExecutionSources.set(contractId, source);
    this.onPurchase({ contractId, buyPrice: bought.buy.buy_price, payout: bought.buy.payout, side: quote.side, contractType: spec.contractType, barrier: spec.barrier, source, operationId, currency: this.account.currency });
    this.watchContract(contractId);
    return contractId;
  }

  private async buyDigitContract(side: TradeSide, stake: number, symbol: string, comparisonDigit?: number, source: "AUTO" | "MANUAL" | "SWI" = "AUTO", signalId?: string, purchaseIndex?: number, purchaseCount?: number): Promise<number> {
    const account = this.account;
    if (!account || this.socket?.readyState !== WebSocket.OPEN) throw new Error("Your Deriv trading connection is not ready.");
    if (!Number.isFinite(stake) || stake <= 0) throw new Error("Stake must be greater than zero.");
    const spec = getDigitContractSpec(side, comparisonDigit);
    const operationId = crypto.randomUUID();
    const trace = { source, operationId, signalId, purchaseIndex, purchaseCount } as const;
    const proposalRequest = {
      proposal: 1, amount: stake, basis: "stake",
      contract_type: spec.contractType,
      ...(spec.barrier ? { barrier: spec.barrier } : {}),
      currency: account.currency, duration: 1, duration_unit: "t",
      underlying_symbol: symbol,
    };
    const quote = await this.request("proposal", proposalRequest, trace);
    const proposal = quote?.proposal;
    const proposalId = proposal?.id;
    if (!proposalId) throw new Error("Deriv did not return a valid purchase quote.");
    if (proposal.contract_type && proposal.contract_type !== spec.contractType) {
      throw new Error("Deriv quote contract type mismatch: expected " + spec.contractType + ", received " + proposal.contract_type + ".");
    }
    if (spec.barrier && proposal.barrier !== undefined && String(proposal.barrier) !== spec.barrier) {
      throw new Error("Deriv quote barrier mismatch: expected " + spec.barrier + ", received " + String(proposal.barrier) + ".");
    }
    const maxPrice = Number(proposal.ask_price ?? stake);
    const bought = await this.request("buy", { buy: proposalId, price: maxPrice }, trace);
    const contractId = Number(bought?.buy?.contract_id);
    if (!Number.isFinite(contractId)) throw new PurchaseOutcomeUnknownError("buy acknowledgement");
    this.expectedContracts.set(contractId, { contractType: spec.contractType, barrier: spec.barrier });
    this.contractOperationIds.set(contractId, operationId);
    this.contractExecutionSources.set(contractId, source);
    this.onPurchase({
      contractId, buyPrice: bought.buy.buy_price, payout: bought.buy.payout,
      side, contractType: spec.contractType, barrier: spec.barrier, source, operationId, currency: account.currency,
    });
    this.watchContract(contractId);
    return contractId;
  }

  private verifyContractDetails(contract: Record<string, any>): void {
    const contractId = Number(contract.contract_id);
    const expected = this.expectedContracts.get(contractId);
    if (!expected) return;
    const actualType = contract.contract_type == null ? undefined : String(contract.contract_type);
    const actualBarrier = contract.barrier == null ? undefined : String(contract.barrier);
    if (actualType && actualType !== expected.contractType) {
      this.status("ERROR", "Contract #" + contractId + " type mismatch: requested " + expected.contractType + ", Deriv reports " + actualType + ".");
    } else if (expected.barrier && actualBarrier && actualBarrier !== expected.barrier) {
      this.status("ERROR", "Contract #" + contractId + " barrier mismatch: requested " + expected.barrier + ", Deriv reports " + actualBarrier + ".");
    }
    if (contract.is_sold) this.expectedContracts.delete(contractId);
  }

  waitForContractSettlement(contractId: number): Promise<void> {
    if (this.settledContracts.has(contractId)) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const waiters = this.settlementWaiters.get(contractId) ?? [];
        this.settlementWaiters.set(contractId, waiters.filter(waiter => waiter.timer !== timer));
        reject(new Error("Timed out waiting for contract #" + contractId + " to settle."));
      }, 120_000);
      const waiters = this.settlementWaiters.get(contractId) ?? [];
      waiters.push({ resolve, reject, timer });
      this.settlementWaiters.set(contractId, waiters);
    });
  }

  private resolveSettlement(contract: Record<string, any>): void {
    if (!contract.is_sold) return;
    const contractId = Number(contract.contract_id);
    if (!Number.isFinite(contractId)) return;
    this.settledContracts.add(contractId);
    this.expectedContracts.delete(contractId);
    this.contractOperationIds.delete(contractId);
    this.contractExecutionSources.delete(contractId);
    this.clearContractMonitoringRetry(contractId);
    const waiters = this.settlementWaiters.get(contractId) ?? [];
    this.settlementWaiters.delete(contractId);
    waiters.forEach(waiter => { clearTimeout(waiter.timer); waiter.resolve(); });
  }

  private async openAuthenticatedSocket(): Promise<void> {
    if (this.connecting || this.closedByUser || !this.token || !this.account) return;
    this.connecting = true;
    this.status("AUTHENTICATING", "Securing your Deriv trading connection.");
    try {
      const response = await fetch(`https://api.derivws.com/trading/v1/options/accounts/${encodeURIComponent(this.account.accountId)}/otp`, {
        method: "POST", headers: { Authorization: `Bearer ${this.token}`, Accept: "application/json" },
      });
      const body = await response.json();
      if (!response.ok || !body?.data?.url) throw new Error(body?.errors?.[0]?.message || "Could not authenticate the Deriv trading connection.");
      if (this.closedByUser) return;
      const socket = new WebSocket(body.data.url);
      this.socket = socket;
      socket.onopen = () => {
        if (this.socket !== socket || this.closedByUser) return;
        this.connecting = false;
        this.status("CONNECTED", "Deriv trading account connected.");
        this.send({ balance: 1, subscribe: 1 });
        // Re-establish monitoring for contracts that were still open when the
        // authenticated socket disconnected.
        for (const contractId of this.expectedContracts.keys()) this.watchContract(contractId);
      };
      socket.onmessage = (event) => {
        if (this.socket !== socket) return;
        let message: Message;
        try { message = JSON.parse(event.data) as Message; } catch { return; }
        if (message.req_id && this.pending.has(message.req_id)) {
          const pending = this.pending.get(message.req_id)!;
          this.pending.delete(message.req_id);
          clearTimeout(pending.timer);
          if (pending.telemetry) {
            const receivedAt = Date.now();
            const responsePayload = message.proposal ? { proposal_id: message.proposal.id ?? null, ask_price: message.proposal.ask_price ?? null, payout: message.proposal.payout ?? null, contract_type: message.proposal.contract_type ?? null, barrier: message.proposal.barrier ?? null } : message.buy ? { contract_id: message.buy.contract_id ?? null, buy_price: message.buy.buy_price ?? null, payout: message.buy.payout ?? null } : {};
            this.onExecutionEvent(message.error ? pending.requestType + "_request_failed" : pending.requestType + "_response_received", {
              operation_id: pending.telemetry.operationId, signal_id: pending.telemetry.signalId ?? null, purchase_index: pending.telemetry.purchaseIndex ?? null, purchase_count: pending.telemetry.purchaseCount ?? null, request_id: message.req_id, request_type: pending.requestType,
              sent_at: pending.sentAt ? new Date(pending.sentAt).toISOString() : null, received_at: new Date(receivedAt).toISOString(),
              latency_ms: pending.sentAt ? receivedAt - pending.sentAt : null, ...responsePayload,
              ...(message.error ? { error_code: message.error.code ?? null, error: message.error.message ?? "Deriv rejected the request." } : {}),
            }, pending.telemetry.source);
          }
          if (message.error) pending.reject(new Error(message.error.message || "Deriv rejected the request."));
          else pending.resolve(message);
        }
        if (message.error) this.onRequestError(message.error.code ?? null, message.error.message || "Deriv rejected a trading request.");
        if (message.balance && Number.isFinite(message.balance.balance)) this.onBalance(message.balance.balance!, message.balance.currency || this.account?.currency || "");
        if (message.proposal_open_contract) {
          const contractId = Number(message.proposal_open_contract.contract_id);
          const subscriptionId = message.subscription?.id;
          if (Number.isFinite(contractId) && subscriptionId !== undefined) {
            this.contractSubscriptions.set(contractId, String(subscriptionId));
            this.clearContractMonitoringRetry(contractId);
          }
          this.verifyContractDetails(message.proposal_open_contract);
          this.onContract(message.proposal_open_contract, this.contractOperationIds.get(contractId));
          this.resolveSettlement(message.proposal_open_contract);
          if (message.proposal_open_contract.is_sold) this.forgetContractSubscription(contractId);
        }
      };
      socket.onerror = () => { if (this.socket === socket) this.onRequestError(null, "Deriv WebSocket reported a transport error; checking connection state."); };
      socket.onclose = () => {
        if (this.socket !== socket) return;
        this.socket = null;
        this.connecting = false;
        this.rejectPendingRequests(new Error("Deriv trading connection closed; pending requests were cancelled before reconnecting."));
        this.contractSubscriptions.clear();
        this.contractMonitoringRequests.clear();
        this.contractMonitoringRetryTimers.forEach(timer => clearTimeout(timer));
        this.contractMonitoringRetryTimers.clear();
        if (this.closedByUser || !this.token || !this.account) return;
        this.status("RECONNECTING", "Restoring your Deriv trading connection.");
        this.reconnectTimer = setTimeout(() => {
          this.reconnectTimer = null;
          void this.openAuthenticatedSocket().catch((error) => this.status("ERROR", error instanceof Error ? error.message : "Reconnect failed."));
        }, 1500);
      };
    } catch (error) {
      this.connecting = false;
      this.status("ERROR", error instanceof Error ? error.message : "Could not connect to Deriv.");
      throw error;
    }
  }

  private send(payload: Record<string, unknown>): number {
    if (this.socket?.readyState !== WebSocket.OPEN) throw new Error("Deriv trading connection is not open.");
    const req_id = ++this.requestId;
    this.socket.send(JSON.stringify({ ...payload, req_id }));
    return req_id;
  }

  private request(type: string, payload: Record<string, unknown>, telemetry?: ExecutionTrace): Promise<any> {
    return new Promise((resolve, reject) => {
      if (this.socket?.readyState !== WebSocket.OPEN) {
        if (telemetry) this.onExecutionEvent(type + "_request_failed", { operation_id: telemetry.operationId, signal_id: telemetry.signalId ?? null, purchase_index: telemetry.purchaseIndex ?? null, purchase_count: telemetry.purchaseCount ?? null, request_type: type, failed_at: new Date().toISOString(), error: "Deriv trading connection is not open." }, telemetry.source);
        reject(new Error("Deriv trading connection is not open."));
        return;
      }
      const queuedAt = Date.now();
      if (telemetry) this.onExecutionEvent(type + "_request_queued", { operation_id: telemetry.operationId, signal_id: telemetry.signalId ?? null, purchase_index: telemetry.purchaseIndex ?? null, purchase_count: telemetry.purchaseCount ?? null, request_type: type, request_payload: payload, queued_at: new Date(queuedAt).toISOString() }, telemetry.source);
      this.requestQueue.push({ type, payload, resolve, reject, telemetry, queuedAt });
      this.flushRequestQueue();
    });
  }

  /**
   * Deriv currently documents an 80/minute bucket for proposal, buy and
   * proposal_open_contract. These are the only request types routed through
   * this method. Requests are sent immediately while capacity is available;
   * the queue waits only when the documented rolling-minute budget is full.
   */
  private flushRequestQueue(): void {
    if (this.requestQueueTimer) {
      clearTimeout(this.requestQueueTimer);
      this.requestQueueTimer = null;
    }
    if (this.socket?.readyState !== WebSocket.OPEN) {
      this.rejectQueuedRequests(new Error("Deriv trading connection is not open."));
      return;
    }

    let now = Date.now();
    while (this.requestTimes.length && this.requestTimes[0] <= now - 60_000) {
      this.requestTimes.shift();
    }

    while (this.requestQueue.length && this.requestTimes.length < 80) {
      const item = this.requestQueue.shift()!;
      try {
        const req_id = this.send(item.payload);
        const sentAt = Date.now();
        this.requestTimes.push(sentAt);
        if (item.telemetry) this.onExecutionEvent(item.type + "_request_sent", {
          operation_id: item.telemetry.operationId, signal_id: item.telemetry.signalId ?? null, purchase_index: item.telemetry.purchaseIndex ?? null, purchase_count: item.telemetry.purchaseCount ?? null, request_id: req_id, request_type: item.type,
          request_payload: item.payload, queued_at: new Date(item.queuedAt).toISOString(), sent_at: new Date(sentAt).toISOString(), queue_wait_ms: sentAt - item.queuedAt,
        }, item.telemetry.source);
        const timer = setTimeout(() => {
          const pending = this.pending.get(req_id);
          this.pending.delete(req_id);
          if (pending?.telemetry) this.onExecutionEvent(pending.requestType + "_request_failed", {
            operation_id: pending.telemetry.operationId, signal_id: pending.telemetry.signalId ?? null, purchase_index: pending.telemetry.purchaseIndex ?? null, purchase_count: pending.telemetry.purchaseCount ?? null, request_id: req_id, sent_at: pending.sentAt ? new Date(pending.sentAt).toISOString() : null,
            failed_at: new Date().toISOString(), error: "Request timed out",
          }, pending.telemetry.source);
          item.reject(item.type === "buy"
            ? new PurchaseOutcomeUnknownError("buy")
            : new Error(`Deriv ${item.type} request timed out.`));
        }, 12_000);
        this.pending.set(req_id, { resolve: item.resolve, reject: item.reject, timer, telemetry: item.telemetry, sentAt, requestType: item.type });
      } catch (error) {
        if (item.telemetry) this.onExecutionEvent(item.type + "_request_failed", { operation_id: item.telemetry.operationId, signal_id: item.telemetry.signalId ?? null, purchase_index: item.telemetry.purchaseIndex ?? null, purchase_count: item.telemetry.purchaseCount ?? null, request_type: item.type, queued_at: new Date(item.queuedAt).toISOString(), failed_at: new Date().toISOString(), error: error instanceof Error ? error.message : "Could not send Deriv request." }, item.telemetry.source);
        item.reject(error instanceof Error ? error : new Error("Could not send Deriv request."));
      }
      now = Date.now();
      while (this.requestTimes.length && this.requestTimes[0] <= now - 60_000) {
        this.requestTimes.shift();
      }
    }

    if (this.requestQueue.length && this.requestTimes.length) {
      const wait = Math.max(1, 60_000 - (Date.now() - this.requestTimes[0]));
      this.requestQueueTimer = setTimeout(() => {
        this.requestQueueTimer = null;
        this.flushRequestQueue();
      }, wait);
    }
  }

  private rejectQueuedRequests(error: Error): void {
    if (this.requestQueueTimer) clearTimeout(this.requestQueueTimer);
    this.requestQueueTimer = null;
    const queued = this.requestQueue;
    this.requestQueue = [];
    queued.forEach(item => {
      if (item.telemetry) this.onExecutionEvent(item.type + "_request_failed", { operation_id: item.telemetry.operationId, signal_id: item.telemetry.signalId ?? null, purchase_index: item.telemetry.purchaseIndex ?? null, purchase_count: item.telemetry.purchaseCount ?? null, request_type: item.type, queued_at: new Date(item.queuedAt).toISOString(), failed_at: new Date().toISOString(), error: error.message }, item.telemetry.source);
      item.reject(error);
    });
  }

  private rejectPendingRequests(error: Error): void {
    this.pending.forEach(item => {
      clearTimeout(item.timer);
      item.reject(item.requestType === "buy" ? new PurchaseOutcomeUnknownError("buy") : error);
    });
    this.pending.clear();
    this.rejectQueuedRequests(error);
  }

  private clearContractMonitoringRetry(contractId: number): void {
    const timer = this.contractMonitoringRetryTimers.get(contractId);
    if (timer) clearTimeout(timer);
    this.contractMonitoringRetryTimers.delete(contractId);
    this.contractMonitoringRetryAttempts.delete(contractId);
  }

  private scheduleContractMonitoringRetry(contractId: number, error: unknown): void {
    if (this.closedByUser || this.socket?.readyState !== WebSocket.OPEN ||
        !this.expectedContracts.has(contractId) || this.settledContracts.has(contractId) ||
        this.contractMonitoringRetryTimers.has(contractId)) return;
    const attempt = (this.contractMonitoringRetryAttempts.get(contractId) ?? 0) + 1;
    this.contractMonitoringRetryAttempts.set(contractId, attempt);
    const delay = Math.min(30_000, 1_000 * (2 ** Math.min(attempt - 1, 5)));
    const source = this.contractExecutionSources.get(contractId) ?? "AUTO";
    this.onExecutionEvent("contract_monitoring_retry_scheduled", {
      contract_id: contractId, retry_attempt: attempt, retry_delay_ms: delay,
      error: error instanceof Error ? error.message : "Contract monitoring request failed.",
    }, source);
    const timer = setTimeout(() => {
      this.contractMonitoringRetryTimers.delete(contractId);
      this.watchContract(contractId);
    }, delay);
    this.contractMonitoringRetryTimers.set(contractId, timer);
  }

  private watchContract(contractId: number): void {
    if (!Number.isFinite(contractId) || this.contractSubscriptions.has(contractId) ||
        this.contractMonitoringRequests.has(contractId) || this.settledContracts.has(contractId)) return;
    this.contractMonitoringRequests.add(contractId);
    void this.request("proposal_open_contract", {
      proposal_open_contract: 1, contract_id: contractId, subscribe: 1,
    }).then(result => {
      const subscriptionId = result?.subscription?.id;
      if (subscriptionId !== undefined) {
        this.contractSubscriptions.set(contractId, String(subscriptionId));
        this.clearContractMonitoringRetry(contractId);
      }
      if (result?.proposal_open_contract) {
        this.verifyContractDetails(result.proposal_open_contract);
        this.onContract(result.proposal_open_contract, this.contractOperationIds.get(contractId));
        this.resolveSettlement(result.proposal_open_contract);
        if (result.proposal_open_contract.is_sold) this.forgetContractSubscription(contractId);
      }
      if (subscriptionId === undefined && !result?.proposal_open_contract?.is_sold) {
        this.scheduleContractMonitoringRetry(contractId, new Error("Deriv did not return a contract subscription ID."));
      }
    }).catch(error => {
      this.scheduleContractMonitoringRetry(contractId, error);
    }).finally(() => {
      this.contractMonitoringRequests.delete(contractId);
    });
  }

  private forgetContractSubscription(contractId: number): void {
    this.clearContractMonitoringRetry(contractId);
    const subscriptionId = this.contractSubscriptions.get(contractId);
    this.contractSubscriptions.delete(contractId);
    if (subscriptionId === undefined || this.socket?.readyState !== WebSocket.OPEN) return;
    try {
      // Deriv's forget request is exempt from the normal request-rate bucket.
      this.send({ forget: subscriptionId });
    } catch {
      // The socket may have closed between the state check and send.
    }
  }
}
