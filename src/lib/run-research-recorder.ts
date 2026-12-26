type StoredDerivSession = { access_token?: string; expires_at?: number };
type CollectorConfig = { supabaseUrl: string; supabasePublishableKey: string };
type QueuedRequest = { action: string; payload: Record<string, unknown>; attempts: number };

export type StartResearchSession = {
  accountId: string;
  marketSymbol: string;
  settingsSnapshot: Record<string, unknown>;
  initialState: Record<string, unknown>;
  initialTickDigits: number[];
};

export class RunResearchRecorder {
  private activeSessionId: string | null = null;
  private queue: QueuedRequest[] = [];
  private observationBuffer: Record<string, unknown>[] = [];
  private eventBuffer: Record<string, unknown>[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private inFlight = false;
  private configPromise: Promise<CollectorConfig> | null = null;
  private droppedRequests = 0;
  private readonly maxQueuedRequests = 2_000;

  startSession(input: StartResearchSession): string {
    const sessionId = crypto.randomUUID();
    this.activeSessionId = sessionId;
    this.enqueue("start_session", {
      session_id: sessionId,
      account_id: input.accountId,
      market_symbol: input.marketSymbol,
      started_at: new Date().toISOString(),
      settings_snapshot: input.settingsSnapshot,
      initial_state: input.initialState,
      initial_tick_digits: input.initialTickDigits.slice(-1_000),
    });
    return sessionId;
  }

  recordObservation(observation: Record<string, unknown>): void {
    if (!this.activeSessionId) return;
    this.observationBuffer.push({ ...observation, session_id: this.activeSessionId });
    if (this.observationBuffer.length >= 25) this.flushObservations();
    this.scheduleFlush(5_000);
  }

  recordEvent(eventType: string, eventData: Record<string, unknown>): void {
    if (!this.activeSessionId) return;
    this.eventBuffer.push({
      event_id: crypto.randomUUID(),
      session_id: this.activeSessionId,
      event_type: eventType,
      event_data: eventData,
      occurred_at: new Date().toISOString(),
    });
    if (this.eventBuffer.length >= 25) this.flushEvents();
    this.scheduleFlush(1_000);
  }

  recordContract(sessionId: string, contract: Record<string, unknown>): void {
    this.flushBuffers();
    this.enqueue("contracts", {
      session_id: sessionId,
      contract,
    });
    this.scheduleFlush(0, true);
  }

  setStatus(status: "running" | "paused", details: Record<string, unknown> = {}): void {
    if (!this.activeSessionId) return;
    this.flushBuffers();
    this.enqueue("session_status", {
      session_id: this.activeSessionId,
      status,
      details,
      updated_at: new Date().toISOString(),
    });
    this.scheduleFlush(0, true);
  }

  finishSession(status: "stopped" | "completed", reason: string): void {
    if (!this.activeSessionId) return;
    const sessionId = this.activeSessionId;
    this.flushBuffers();
    this.enqueue("finish_session", {
      session_id: sessionId,
      status,
      stop_reason: reason,
      ended_at: new Date().toISOString(),
    });
    this.activeSessionId = null;
    this.scheduleFlush(0, true);
  }

  getDroppedCount(): number {
    return this.droppedRequests;
  }

  private flushObservations(): void {
    if (!this.observationBuffer.length) return;
    const observations = this.observationBuffer.splice(0, 25);
    this.enqueue("observations", { observations });
  }

  private flushEvents(): void {
    if (!this.eventBuffer.length) return;
    const events = this.eventBuffer.splice(0, 25);
    this.enqueue("events", { events });
  }

  private flushBuffers(): void {
    while (this.observationBuffer.length) this.flushObservations();
    while (this.eventBuffer.length) this.flushEvents();
  }

  private enqueue(action: string, payload: Record<string, unknown>): void {
    if (this.queue.length >= this.maxQueuedRequests) {
      this.queue.shift();
      this.droppedRequests += 1;
    }
    this.queue.push({ action, payload, attempts: 0 });
    this.scheduleFlush();
  }

  private scheduleFlush(delayMs = 250, expedite = false): void {
    if (this.flushTimer) {
      if (!expedite) return;
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flushNext();
    }, delayMs);
  }

  private async flushNext(): Promise<void> {
    if (this.inFlight || !this.queue.length) return;
    this.inFlight = true;
    const next = this.queue[0];
    let retryDelay = 0;
    try {
      await this.send(next.action, next.payload);
      this.queue.shift();
    } catch {
      next.attempts += 1;
      if (next.attempts >= 3) {
        this.queue.shift();
        this.droppedRequests += 1;
      } else {
        retryDelay = 1_000 * next.attempts;
      }
    } finally {
      this.inFlight = false;
      if (this.queue.length) this.scheduleFlush(retryDelay, retryDelay === 0);
    }
  }

  private async getConfig(): Promise<CollectorConfig> {
    if (!this.configPromise) {
      this.configPromise = fetch("/api/config", { headers: { Accept: "application/json" } })
        .then(async response => {
          if (!response.ok) throw new Error("Runtime configuration unavailable.");
          return await response.json() as CollectorConfig;
        })
        .catch(() => ({
          supabaseUrl: import.meta.env.VITE_SUPABASE_URL || "",
          supabasePublishableKey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || "",
        }));
    }
    return this.configPromise;
  }

  private async send(action: string, payload: Record<string, unknown>): Promise<void> {
    if (typeof window === "undefined") throw new Error("Browser session unavailable.");
    let stored: StoredDerivSession | null = null;
    try {
      const raw = sessionStorage.getItem("tricker_deriv_session");
      stored = raw ? JSON.parse(raw) as StoredDerivSession : null;
    } catch {
      stored = null;
    }
    const token = stored?.access_token;
    if (!token || (stored?.expires_at !== undefined && stored.expires_at <= Date.now())) {
      throw new Error("Deriv session unavailable for research authorization.");
    }
    const config = await this.getConfig();
    if (!config.supabaseUrl || !config.supabasePublishableKey) {
      throw new Error("Research storage is not configured.");
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8_000);
    try {
      const response = await fetch(
        config.supabaseUrl.replace(/\/$/, "") + "/functions/v1/run-research-collector",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            apikey: config.supabasePublishableKey,
            Authorization: "Bearer " + token,
          },
          body: JSON.stringify({ action, payload }),
          signal: controller.signal,
        },
      );
      if (!response.ok) throw new Error("Research collector returned HTTP " + response.status + ".");
    } finally {
      clearTimeout(timeout);
    }
  }
}
