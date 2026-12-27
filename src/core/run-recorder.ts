import type { SupabaseClient } from "@supabase/supabase-js";

type SessionMode = "analysis" | "demo_trading" | "real_trading";
type SessionStatus = "running" | "paused" | "stopped" | "completed";
type TickSample = { digit: number; quote: string; observedAt: string };
type RecorderSnapshot = {
  marketSymbol: string;
  ticks: TickSample[];
  windowDigits: number[];
  windowSnapshot: Record<string, unknown>;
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
  private lastSnapshot: RecorderSnapshot | null = null;
  private marketSymbol = "";
  private tickBuffer: TickSample[] = [];
  private observationQueue: Record<string, unknown>[] = [];
  private eventQueue: Record<string, unknown>[] = [];
  private tradeWrites = new Map<number, { sessionId: string; userId: string; write: Promise<void> }>();
  private sessionActive = false;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private flushing = false;
  private closed = false;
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
  }): Promise<void> {
    if (this.sessionId) await this.finishSession("stopped");
    this.tickBuffer = [];
    this.lastSnapshot = null;
    this.starting = true;
    const pending = this.createSession(input);
    this.startingPromise = pending;
    await pending;
  }

  private async createSession(input: {
    marketSymbol: string;
    sessionMode: SessionMode;
    settingsSnapshot: Record<string, unknown>;
  }): Promise<void> {
    await this.identityPromise;
    if (!this.client || !this.userId || this.closed) { this.starting = false; return; }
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
    this.notice("Research recording active · Run session saved.");
    const snapshot = this.lastSnapshot;
    while (this.tickBuffer.length >= 25 && snapshot) this.queueObservation(snapshot);
    if (this.tickBuffer.length) this.scheduleFlush();
  }

  recordTick(input: RecorderSnapshot): void {
    if ((!this.sessionId && !this.starting) || (!this.sessionActive && !this.starting) || this.closed) return;
    this.lastSnapshot = input;
    const latest = input.ticks[input.ticks.length - 1];
    if (latest) this.tickBuffer.push(latest);
    if (this.tickBuffer.length >= 25) this.queueObservation(input);
    if (!this.flushTimer) {
      this.flushTimer = setTimeout(() => {
        this.flushTimer = null;
        if (this.sessionId) {
          while (this.tickBuffer.length) {
            const latest = this.lastSnapshot ?? input;
            this.queueObservation(latest);
          }
          void this.flush();
        }
      }, 2_000);
    }
  }

  private queueObservation(input: RecorderSnapshot): void {
    if (!this.sessionId || !this.userId || !this.tickBuffer.length) return;
    const ticks = this.tickBuffer.splice(0, 25);
    const digits = input.windowDigits.slice(-1_000);
    const counts = Array(10).fill(0) as number[];
    for (const digit of digits) if (Number.isInteger(digit) && digit >= 0 && digit <= 9) counts[digit] += 1;
    const even = digits.filter(digit => digit % 2 === 0).length;
    const under = digits.filter(digit => digit <= 4).length;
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
        recorder_version: 1,
        tick_batch: ticks,
        window_snapshot: input.windowSnapshot,
      },
    });
    this.scheduleFlush();
  }

  recordEvent(eventType: string, payload: Record<string, unknown>): void {
    if (!this.sessionId || !this.userId || !this.sessionActive || this.closed) return;
    this.eventQueue.push({
      user_id: this.userId,
      session_id: this.sessionId,
      event_type: eventType.slice(0, 80),
      event_at: new Date().toISOString(),
      payload,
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
    const write = this.client.from("trades").insert({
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
      details: input.details ?? {},
    }).then(({ error }) => {
      if (error) this.notice("Research trade recording failed · #" + input.contractId + " · " + error.message);
    }).catch(error => {
      this.notice("Research trade recording failed · #" + input.contractId + " · " + this.message(error));
    });
    this.tradeWrites.set(input.contractId, { sessionId, userId, write });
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
      details: input.details ?? {},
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
      const finalSnapshot = this.lastSnapshot ?? {
        marketSymbol: this.marketSymbol,
        ticks: [],
        windowDigits: [],
        windowSnapshot: {},
      };
      this.queueObservation(finalSnapshot);
    }
    await this.flush();
    const { error } = await this.client.from("trading_sessions").update({
      status,
      stopped_at: new Date().toISOString(),
    }).eq("id", sessionId).eq("user_id", this.userId);
    if (error) this.notice("Research session could not be closed · " + error.message);
    if (this.sessionId === sessionId && this.observationQueue.length === 0 && this.eventQueue.length === 0 && this.tradeWrites.size === 0) this.sessionId = null;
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
    if (this.flushing || !this.client || !this.sessionId || this.closed) return;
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
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    if (this.flushTimer) clearTimeout(this.flushTimer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.flushTimer = null;
    this.retryTimer = null;
    await this.flush();
    this.closed = true;
  }

  private message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
