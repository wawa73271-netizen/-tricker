import type { SupabaseClient } from "@supabase/supabase-js";

type SessionMode = "analysis" | "demo_trading" | "real_trading";
type SessionStatus = "running" | "paused" | "stopped" | "completed";
type TickSample = { digit: number; quote: string; observedAt: string; tick_sequence?: number };
type RecorderSnapshot = {
  marketSymbol: string;
  ticks: TickSample[];
  windowDigits: number[];
  windowSnapshot: Record<string, unknown>;
  baseline?: boolean;
};

type RecorderNotice = (message: string) => void;

export class RunResearchRecorder {
  private readonly client: SupabaseClient | null;
  private readonly notice: RecorderNotice;
  private identityPromise: Promise<void>;
  private userId: string | null = null;
  private sessionId: string | null = null;
  private starting = false;
  private startingPromise: Promise<void> | null = null;
  private marketSymbol = "";
  private tickBuffer: TickSample[] = [];
  private rollingDigits: number[] = [];
  private totalTickCount = 0;
  private lastSnapshotTickCount = 0;
  private previousWindowStats: Record<string, { evenPct: number; oddPct: number; overPct: number; underPct: number }> = {};
  private previousTickAt = 0;
  private observationQueue: Record<string, unknown>[] = [];
  private eventQueue: Record<string, unknown>[] = [];
  private preSessionEvents: Array<{ eventType: string; payload: Record<string, unknown>; eventAt: string }> = [];
  private operationSessions = new Map<string, { sessionId: string; userId: string }>();
  private operationSignals = new Map<string, string>();
  private tradeWrites = new Map<number, { sessionId: string; userId: string; signalId: string | null; write: Promise<void> }>();
  private sessionActive = false;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private flushing = false;
  private closed = false;
  private closing = false;
  private droppedCount = 0;

  constructor(client: SupabaseClient | null, notice: RecorderNotice = () => undefined) {
    this.client = client;
    this.notice = notice;
    this.identityPromise = this.initializeIdentity();
  }

  private async initializeIdentity(): Promise<void> {
    if (!this.client) {
      this.notice("Research recording unavailable · Supabase client is not configured.");
      return;
    }
    try {
      const current = await this.client.auth.getSession();
      if (current.data.session?.user) {
        this.userId = current.data.session.user.id;
        return;
      }
      const created = await this.client.auth.signInAnonymously();
      if (created.error || !created.data.user) {
        throw created.error ?? new Error("Anonymous research identity was not created.");
      }
      this.userId = created.data.user.id;
    } catch (error) {
      this.notice("Research recording unavailable · " + this.message(error) +
        ". Trading remains independent; enable anonymous sign-ins in Supabase Auth.");
    }
  }

  async startSession(input: {
    marketSymbol: string;
    sessionMode: SessionMode;
    settingsSnapshot: Record<string, unknown>;
    initialDigits?: number[];
  }): Promise<void> {
    if (this.sessionId) await this.finishSession("stopped");
    this.tickBuffer = [];
    this.rollingDigits = (input.initialDigits ?? []).slice(-1_000);
    this.totalTickCount = this.rollingDigits.length;
    this.lastSnapshotTickCount = 0;
    this.previousWindowStats = {};
    this.previousTickAt = 0;
    this.starting = true;
    const pending = this.createSession(input);
    this.startingPromise = pending;
    await pending;
  }

  private async createSession(input: {
    marketSymbol: string;
    sessionMode: SessionMode;
    settingsSnapshot: Record<string, unknown>;
    initialDigits?: number[];
  }): Promise<void> {
    await this.identityPromise;
    if (!this.client || !this.userId || this.closed) { this.starting = false; this.tickBuffer = []; this.rollingDigits = []; return; }
    this.marketSymbol = input.marketSymbol;
    const { data, error } = await this.client.from("trading_sessions").insert({
      user_id: this.userId,
      market_symbol: input.marketSymbol,
      session_mode: input.sessionMode,
      status: "running",
      settings_snapshot: input.settingsSnapshot,
    }).select("id").single();
    if (error || !data?.id) {
      this.starting = false;
      this.tickBuffer = [];
      this.rollingDigits = [];
      this.notice("Research recording failed to start · " + (error?.message ?? "Session ID missing"));
      return;
    }
    this.sessionId = data.id as string;
    this.sessionActive = true;
    this.starting = false;
    this.recordEvent("run_started", {
      market_symbol: input.marketSymbol,
      session_mode: input.sessionMode,
      settings: input.settingsSnapshot,
    });
    const earlyEvents = this.preSessionEvents.splice(0);
    for (const event of earlyEvents) this.recordEvent(event.eventType, event.payload, event.eventAt);
    this.notice("Research recording active · Run session saved.");
    const batchInput: RecorderSnapshot = { marketSymbol: this.marketSymbol, ticks: [], windowDigits: [], windowSnapshot: {}, baseline: true };
    if (this.rollingDigits.length) this.queueObservation(batchInput, true);
    batchInput.baseline = false;
    while (this.tickBuffer.length >= 25) this.queueObservation(batchInput);
    if (this.tickBuffer.length) this.scheduleFlush();
  }

  recordTick(input: RecorderSnapshot): void {
    if ((!this.sessionId && !this.starting) || (!this.sessionActive && !this.starting) || this.closed) return;
    const latest = input.ticks[input.ticks.length - 1];
    if (latest) {
      this.tickBuffer.push(latest);
      if (this.tickBuffer.length > 10_000) { this.tickBuffer.shift(); this.droppedCount += 1; }
      this.rollingDigits.push(latest.digit);
      if (this.rollingDigits.length > 1_000) this.rollingDigits.shift();
      this.totalTickCount += 1;
    }
    if (!this.flushTimer) {
      const flushDelay = this.tickBuffer.length >= 25 ? 0 : 2_000;
      this.flushTimer = setTimeout(() => {
        this.flushTimer = null;
        if (this.sessionId) {
          while (this.tickBuffer.length) {
            this.queueObservation(input);
          }
          void this.flush();
        }
      }, flushDelay);
    }
  }

  private queueObservation(input: RecorderSnapshot, allowEmpty = false): void {
    if (!this.sessionId || !this.userId || (!this.tickBuffer.length && !allowEmpty)) return;
    const ticks = this.tickBuffer.splice(0, 25);
    const digits = this.rollingDigits.slice(-1_000);
    const counts = Array(10).fill(0) as number[];
    for (const digit of digits) if (Number.isInteger(digit) && digit >= 0 && digit <= 9) counts[digit] += 1;
    const even = digits.filter(digit => digit % 2 === 0).length;
    const under = digits.filter(digit => digit <= 4).length;
    const sizes = [5, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 150, 200, 1_000];
    const intelligenceWindows: Record<string, Record<string, number>> = {};
    const momentum: Record<string, Record<string, number>> = {};
    const ticksSinceSnapshot = Math.max(1, this.totalTickCount - this.lastSnapshotTickCount);
    for (const size of sizes) {
      const sample = digits.slice(-size);
      if (!sample.length) continue;
      const evenCount = sample.filter(digit => digit % 2 === 0).length;
      const underCount = sample.filter(digit => digit <= 4).length;
      const oddCount = sample.length - evenCount;
      const overCount = sample.length - underCount;
      const current = {
        evenPct: evenCount / sample.length * 100,
        oddPct: oddCount / sample.length * 100,
        overPct: overCount / sample.length * 100,
        underPct: underCount / sample.length * 100,
      };
      const key = String(size);
      intelligenceWindows[key] = {
        sample_size: sample.length,
        even_count: evenCount,
        odd_count: oddCount,
        even_pct: Number(current.evenPct.toFixed(3)),
        odd_pct: Number(current.oddPct.toFixed(3)),
        over_4_count: overCount,
        under_5_count: underCount,
        over_4_pct: Number(current.overPct.toFixed(3)),
        under_5_pct: Number(current.underPct.toFixed(3)),
      };
      const previous = this.previousWindowStats[key];
      if (previous) {
        momentum[key] = {
          ticks_elapsed: ticksSinceSnapshot,
          even_change_pp: Number((current.evenPct - previous.evenPct).toFixed(3)),
          odd_change_pp: Number((current.oddPct - previous.oddPct).toFixed(3)),
          over_4_change_pp: Number((current.overPct - previous.overPct).toFixed(3)),
          under_5_change_pp: Number((current.underPct - previous.underPct).toFixed(3)),
          even_rate_pp_per_tick: Number(((current.evenPct - previous.evenPct) / ticksSinceSnapshot).toFixed(5)),
          odd_rate_pp_per_tick: Number(((current.oddPct - previous.oddPct) / ticksSinceSnapshot).toFixed(5)),
          over_4_rate_pp_per_tick: Number(((current.overPct - previous.overPct) / ticksSinceSnapshot).toFixed(5)),
          under_5_rate_pp_per_tick: Number(((current.underPct - previous.underPct) / ticksSinceSnapshot).toFixed(5)),
        };
      }
      this.previousWindowStats[key] = current;
    }
    this.lastSnapshotTickCount = this.totalTickCount;
    const firstTickAt = ticks.length ? Date.parse(ticks[0].observedAt) : NaN;
    const lastTickAt = ticks.length ? Date.parse(ticks[ticks.length - 1].observedAt) : NaN;
    const elapsedSeconds = ticks.length > 1 ? (lastTickAt - firstTickAt) / 1_000 : 0;
    const tickRate = elapsedSeconds > 0 ? (ticks.length - 1) / elapsedSeconds : null;
    const lastObservedAt = ticks.length ? Date.parse(ticks[ticks.length - 1].observedAt) : 0;
    const interTickSeconds = this.previousTickAt && lastObservedAt > this.previousTickAt
      ? (lastObservedAt - this.previousTickAt) / 1_000 : null;
    if (lastObservedAt) this.previousTickAt = lastObservedAt;
    this.observationQueue.push({
      user_id: this.userId,
      session_id: this.sessionId,
      market_symbol: input.marketSymbol || this.marketSymbol,
      sample_size: digits.length,
      digit_counts: Object.fromEntries(counts.map((count, digit) => [String(digit), count])),
      even_count: even,
      odd_count: digits.length - even,
      under_5_count: under,
      over_4_count: digits.length - under,
      extra: {
        recorder_version: 2,
        tick_batch: ticks,
        ...(input.baseline ? { initial_baseline: true, baseline_digits: digits } : {}),
        total_ticks_seen: this.totalTickCount,
        intelligence_windows: intelligenceWindows,
        momentum,
        tick_rate_per_second: tickRate === null ? null : Number(tickRate.toFixed(4)),
        latest_inter_tick_seconds: interTickSeconds === null ? null : Number(interTickSeconds.toFixed(4)),
      },
    });
    if (this.observationQueue.length > 1_000) {
      this.observationQueue.shift();
      this.droppedCount += ticks.length;
    }
    this.scheduleFlush();
  }

  recordEvent(eventType: string, payload: Record<string, unknown>, eventAt = new Date().toISOString()): void {
    if (this.closed) return;
    const operationId = typeof payload.operation_id === "string" ? payload.operation_id : null;
    const suppliedSignalId = typeof payload.signal_id === "string" ? payload.signal_id : null;
    if (operationId && suppliedSignalId) {
      this.operationSignals.set(operationId, suppliedSignalId);
      if (this.operationSignals.size > 5_000) this.operationSignals.delete(this.operationSignals.keys().next().value as string);
    }
    const linkedSignalId = suppliedSignalId ?? (operationId ? this.operationSignals.get(operationId) ?? null : null);
    const linkedPayload = linkedSignalId && !suppliedSignalId ? { ...payload, signal_id: linkedSignalId } : payload;
    let target = operationId ? this.operationSessions.get(operationId) : undefined;
    if (!target && this.sessionId && this.userId && this.sessionActive) {
      target = { sessionId: this.sessionId, userId: this.userId };
      if (operationId) {
        this.operationSessions.set(operationId, target);
        if (this.operationSessions.size > 5_000) this.operationSessions.delete(this.operationSessions.keys().next().value as string);
      }
    }
    if (!target) {
      if (this.starting) {
        this.preSessionEvents.push({ eventType, payload, eventAt });
        if (this.preSessionEvents.length > 2_000) this.preSessionEvents.shift();
      }
      return;
    }
    this.eventQueue.push({
      user_id: target.userId,
      session_id: target.sessionId,
      event_type: eventType.slice(0, 80),
      event_at: eventAt,
      payload: linkedPayload,
    });
    if (this.eventQueue.length > 2_000) {
      this.eventQueue.shift();
      this.droppedCount += 1;
    }
    this.scheduleFlush();
  }

  recordTradePurchase(input: {
    contractId: number;
    marketSymbol: string;
    contractType: string;
    direction: string | null;
    stake: number;
    currency: string | null;
    purchasedAt?: string;
    details?: Record<string, unknown>;
  }): void {
    if (!this.client || !this.userId || !this.sessionId || this.closed) return;
    const sessionId = this.sessionId;
    const userId = this.userId;
    const operationId = typeof input.details?.operation_id === "string" ? input.details.operation_id : null;
    const signalId = operationId ? this.operationSignals.get(operationId) ?? null : null;
    const write = Promise.resolve(this.client.from("trades").insert({
      user_id: userId,
      session_id: sessionId,
      deriv_contract_id: String(input.contractId),
      market_symbol: input.marketSymbol,
      contract_type: input.contractType,
      direction: input.direction,
      stake: input.stake,
      currency: input.currency,
      status: "pending",
      purchased_at: input.purchasedAt ?? new Date().toISOString(),
      details: { ...(input.details ?? {}), ...(signalId ? { signal_id: signalId } : {}) },
    })).then(({ error }) => {
      if (error) this.notice("Research trade recording failed · #" + input.contractId + " · " + error.message);
    }).catch((error: unknown) => {
      this.notice("Research trade recording failed · #" + input.contractId + " · " + this.message(error));
    });
    this.tradeWrites.set(input.contractId, { sessionId, userId, signalId, write });
  }

  async recordTradeSettlement(input: {
    contractId: number;
    status: "won" | "lost" | "sold" | "void" | "error";
    payout: number;
    profitLoss: number;
    settledAt?: string;
    details?: Record<string, unknown>;
  }): Promise<void> {
    const pending = this.tradeWrites.get(input.contractId);
    if (!pending || !this.client || this.closed) return;
    await pending.write;
    const { error } = await this.client.from("trades").update({
      status: input.status,
      payout: input.payout,
      profit_loss: input.profitLoss,
      settled_at: input.settledAt ?? new Date().toISOString(),
      details: { ...(input.details ?? {}), ...(pending.signalId ? { signal_id: pending.signalId } : {}) },
    }).eq("user_id", pending.userId)
      .eq("session_id", pending.sessionId)
      .eq("deriv_contract_id", String(input.contractId));
    if (error) this.notice("Research settlement recording failed · #" + input.contractId + " · " + error.message);
    this.tradeWrites.delete(input.contractId);
  }

  async setStatus(status: Extract<SessionStatus, "running" | "paused">): Promise<void> {
    if (!this.client || !this.userId || !this.sessionId || !this.sessionActive) return;
    const { error } = await this.client.from("trading_sessions").update({
      status,
      paused_at: status === "paused" ? new Date().toISOString() : null,
    }).eq("id", this.sessionId).eq("user_id", this.userId);
    if (error) this.notice("Research session status update failed · " + error.message);
    this.recordEvent(status === "paused" ? "run_paused" : "run_resumed", {});
  }

  async finishSession(status: Extract<SessionStatus, "stopped" | "completed">): Promise<void> {
    if (this.startingPromise) await this.startingPromise;
    if (!this.sessionId || !this.client || !this.userId) return;
    const sessionId = this.sessionId;
    this.recordEvent("run_" + status, { pending_tick_samples: this.tickBuffer.length });
    this.sessionActive = false;
    while (this.tickBuffer.length) {
      this.queueObservation({ marketSymbol: this.marketSymbol, ticks: [], windowDigits: [], windowSnapshot: {} });
    }
    await this.flush();
    const { error } = await this.client.from("trading_sessions").update({
      status,
      stopped_at: new Date().toISOString(),
    }).eq("id", sessionId).eq("user_id", this.userId);
    if (error) this.notice("Research session could not be closed · " + error.message);
    if (this.sessionId === sessionId) this.sessionId = null;
    this.starting = false;
    this.startingPromise = null;
  }

  private scheduleFlush(): void {
    if (this.flushTimer || this.closed) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flush();
    }, 1_000);
  }

  private async flush(): Promise<void> {
    if (this.flushing || !this.client || this.closed) return;
    this.flushing = true;
    try {
      while (this.observationQueue.length) {
        const batch = this.observationQueue.slice(0, 20);
        const { error } = await this.client.from("market_observations").insert(batch);
        if (error) throw error;
        this.observationQueue.splice(0, batch.length);
      }
      while (this.eventQueue.length) {
        const batch = this.eventQueue.slice(0, 50);
        const { error } = await this.client.from("run_events").insert(batch);
        if (error) throw error;
        this.eventQueue.splice(0, batch.length);
      }
      if (this.droppedCount) {
        this.notice("Research recorder warning · " + this.droppedCount + " older event(s) exceeded the local queue limit.");
        this.droppedCount = 0;
      }
    } catch (error) {
      this.notice("Research recording delayed · " + this.message(error) + ". Pending data will be retried.");
      if (!this.retryTimer) {
        this.retryTimer = setTimeout(() => {
          this.retryTimer = null;
          void this.flush();
        }, 5_000);
      }
    } finally {
      this.flushing = false;
      if (this.closing && this.observationQueue.length === 0 && this.eventQueue.length === 0) this.closed = true;
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closing = true;
    if (this.flushTimer) clearTimeout(this.flushTimer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.flushTimer = null;
    this.retryTimer = null;
    await this.flush();
    if (this.observationQueue.length === 0 && this.eventQueue.length === 0 && !this.flushing) {
      this.closed = true;
    } else if (!this.retryTimer) {
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        void this.flush();
      }, 5_000);
    }
  }

  private message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
