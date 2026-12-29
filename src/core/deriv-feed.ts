export type FeedStatus = "DISCONNECTED" | "CONNECTING" | "CONNECTED" | "RECONNECTING" | "ERROR";
export interface DerivTick { symbol: string; quote: string; epoch: number }
type StatusHandler = (status: FeedStatus, message?: string) => void;
type TickHandler = (tick: DerivTick) => void;
type HistoryHandler = (ticks: DerivTick[]) => void;

type DerivMessage = {
  error?: { message?: string };
  history?: { prices?: Array<number | string>; times?: number[] };
  tick?: { symbol?: string; quote?: number | string; epoch?: number; pip_size?: number };
  pip_size?: number;
  ping?: string | number | boolean;
  msg_type?: string;
};

const CONNECT_TIMEOUT_MS = 10_000;
const HISTORY_TIMEOUT_MS = 15_000;
const HEARTBEAT_INTERVAL_MS = 30_000;
const HEARTBEAT_TIMEOUT_MS = 15_000;
const STABLE_CONNECTION_MS = 60_000;
const MAX_BUFFERED_TICKS = 1_000;
const MAX_SEEN_TICK_KEYS = 3_000;

/**
 * Public market-data client, separate from the authenticated trading client.
 * It loads history for a market subscription and resumes from the last delivered
 * timestamp after reconnecting, de-duplicating overlapping ticks.
 */
export class DerivTickClient {
  private socket: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private phaseTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private heartbeatTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
  private stableTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = true;
  private attempts = 0;
  private historyLoaded = false;
  private initialHistoryLoaded = false;
  private bufferedTicks: DerivTick[] = [];
  private lastTickEpoch: number | null = null;
  private seenTickKeys = new Set<string>();
  private pingPending = false;
  private lastHeartbeatAt: number | null = null;

  constructor(
    private readonly symbol: string,
    private readonly onTick: TickHandler,
    private readonly onStatus: StatusHandler,
    private readonly historyCount: number,
    private onHistory: HistoryHandler,
  ) {}

  symbolForOwnership(): string { return this.symbol; }\n\n  isActiveFor(symbol: string): boolean {
    return !this.stopped && this.symbol === symbol && (
      !!this.reconnectTimer ||
      (!!this.socket && (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING))
    );
  }

  /** Rebinds UI/application callbacks without replacing the live WebSocket. */
  replaceHandlersFrom(next: DerivTickClient): void {
    if (next.symbol !== this.symbol) return;
    this.onTick = next.onTick;
    this.onStatus = next.onStatus;
    this.onHistory = next.onHistory;
  }

  /** Releases callbacks when the React owner is temporarily unmounted. */
  clearHandlers(): void {
    this.onTick = () => undefined;
    this.onStatus = () => undefined;
    this.onHistory = () => undefined;
  }

  connect(): void {
    if (!this.stopped && this.socket &&
      (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING)) return;
    this.stopped = false;
    this.clearTimer("reconnect");
    this.openSocket();
  }

  disconnect(): void {
    this.stopped = true;
    this.attempts = 0;
    this.clearTimer("reconnect");
    this.clearSocketTimers();
    this.bufferedTicks = [];
    this.historyLoaded = false;
    this.initialHistoryLoaded = false;
    this.lastTickEpoch = null;
    this.seenTickKeys.clear();
    const current = this.socket;
    this.socket = null;
    if (current && current.readyState < WebSocket.CLOSING) current.close(1000, "User disconnected");
    this.onStatus("DISCONNECTED");
  }

  private openSocket(): void {
    if (this.stopped || this.reconnectTimer) return;
    if (this.socket && (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING)) return;
    this.onStatus(this.attempts ? "RECONNECTING" : "CONNECTING");
    this.historyLoaded = false;
    this.bufferedTicks = [];

    let socket: WebSocket;
    try {
      socket = new WebSocket("wss://api.derivws.com/trading/v1/options/ws/public");
    } catch (error) {
      this.scheduleReconnect(error instanceof Error ? error.message : "Could not open market connection.");
      return;
    }
    this.socket = socket;
    this.phaseTimer = setTimeout(() => {
      this.failConnection(socket, "Market connection timed out.");
    }, CONNECT_TIMEOUT_MS);

    socket.onopen = () => {
      if (this.socket !== socket || this.stopped) return;
      this.clearTimer("phase");
      this.startHeartbeat(socket);
      this.phaseTimer = setTimeout(() => {
        this.failConnection(socket, "Market subscription recovery timed out.");
      }, HISTORY_TIMEOUT_MS);
      try {
        const request: Record<string, unknown> = {
          ticks_history: this.symbol,
          end: "latest",
          style: "ticks",
          subscribe: 1,
        };
        if (!this.initialHistoryLoaded || this.lastTickEpoch === null) {
          request.adjust_start_time = 1;
          request.count = this.historyCount;
        } else {
          // Include the last second to cover ticks sharing the resume timestamp;
          // the (epoch, quote) key removes overlap duplicates.
          request.start = Math.max(0, this.lastTickEpoch);
        }
        socket.send(JSON.stringify(request));
      } catch (error) {
        this.failConnection(socket, error instanceof Error ? error.message : "Could not request market data.");
      }
    };

    socket.onmessage = (event: MessageEvent<string>) => {
      if (this.socket !== socket || this.stopped) return;
      try {
        const message = JSON.parse(event.data) as DerivMessage;
        if (message.ping !== undefined || message.msg_type === "ping") {
          this.pingPending = false;
          this.lastHeartbeatAt = Date.now();
          this.clearTimer("heartbeatTimeout");
          return;
        }
        if (message.error) {
          this.failConnection(socket, message.error.message ?? "Deriv rejected the market-data request.");
          return;
        }

        if (message.history?.prices && message.history.times && !this.historyLoaded) {
          const { prices, times } = message.history;
          const historyTicks = prices
            .map((price, index) => ({
              symbol: this.symbol,
              quote: this.formatQuote(price, message.pip_size),
              epoch: times[index],
            }))
            .filter((tick): tick is DerivTick =>
              Number.isFinite(tick.epoch) && tick.quote.length > 0)
            .sort((a, b) => a.epoch - b.epoch);

          if (!this.initialHistoryLoaded && !historyTicks.length) {
            this.failConnection(socket, "Deriv returned no valid historical ticks for this market.");
            return;
          }

          if (!this.initialHistoryLoaded) {
            this.onHistory(historyTicks);
            this.initialHistoryLoaded = true;
            for (const tick of historyTicks) this.rememberTick(tick);
          } else {
            // On recovery, request the gap from the last delivered timestamp rather
            // than reloading and replacing the existing rolling sample.
            for (const tick of historyTicks) {
              if (this.lastTickEpoch === null || tick.epoch >= this.lastTickEpoch) this.deliverTick(tick);
            }
          }

          this.historyLoaded = true;
          this.clearTimer("phase");
          this.onStatus("CONNECTED");
          const bufferedTicks = this.bufferedTicks;
          this.bufferedTicks = [];
          const latestHistoryEpoch = this.lastTickEpoch;
          for (const tick of bufferedTicks) {
            if (latestHistoryEpoch === null || tick.epoch >= latestHistoryEpoch) this.deliverTick(tick);
          }
          this.clearTimer("stable");
          this.stableTimer = setTimeout(() => {
            if (this.socket === socket && this.historyLoaded) this.attempts = 0;
          }, STABLE_CONNECTION_MS);
        }

        if (message.tick && message.tick.quote !== undefined &&
            message.tick.epoch !== undefined &&
            (message.tick.symbol === undefined || message.tick.symbol === this.symbol)) {
          const tick = {
            symbol: message.tick.symbol ?? this.symbol,
            quote: this.formatQuote(message.tick.quote, message.tick.pip_size ?? message.pip_size),
            epoch: message.tick.epoch,
          };
          if (!Number.isFinite(tick.epoch)) throw new Error("Deriv returned an invalid tick timestamp.");
          if (!this.historyLoaded) {
            if (this.bufferedTicks.length >= MAX_BUFFERED_TICKS) {
              this.failConnection(socket, "Too many ticks arrived before market history was recovered.");
              return;
            }
            this.bufferedTicks.push(tick);
            return;
          }
          this.deliverTick(tick);
        }
      } catch (error) {
        this.failConnection(socket, error instanceof Error
          ? error.message
          : "Could not process market data received from Deriv.");
      }
    };

    socket.onerror = () => {
      // Browser ErrorEvents contain little diagnostic detail; recovery is driven
      // by the socket close event or the heartbeat timeout.
      console.warn("[TRICKER market ws] error event; awaiting close/heartbeat diagnostics.");
    };

    socket.onclose = (event: CloseEvent) => {
      console.warn("[TRICKER market ws] closed", {
        code: event.code,
        reason: event.reason || "(no reason supplied)",
        wasClean: event.wasClean,
        closedAt: new Date().toISOString(),
        connectionDurationMs: this.connectionOpenedAt ? Date.now() - this.connectionOpenedAt : null,
        lastTickEpoch: this.lastTickEpoch,
        lastHeartbeatAt: this.lastHeartbeatAt,
        reconnectAttempt: this.attempts,
      });
      if (this.socket === socket) this.socket = null;
      this.clearSocketTimers();
      this.bufferedTicks = [];
      this.historyLoaded = false;
      if (!this.stopped) this.scheduleReconnect(
        "Market connection closed (code " + event.code + (event.reason ? ": " + event.reason : "") + "). Retrying automatically.",
      );
    };
    this.connectionOpenedAt = null;
  }

  private connectionOpenedAt: number | null = null;

  private startHeartbeat(socket: WebSocket): void {
    this.clearTimer("heartbeat");
    this.pingPending = false;
    this.lastHeartbeatAt = Date.now();
    this.connectionOpenedAt = Date.now();
    this.heartbeatTimer = setInterval(() => {
      if (this.socket !== socket || this.stopped || socket.readyState !== WebSocket.OPEN) return;
      if (this.pingPending) {
        this.failConnection(socket, "Market WebSocket heartbeat timed out.");
        return;
      }
      try {
        this.pingPending = true;
        socket.send(JSON.stringify({ ping: 1 }));
        this.clearTimer("heartbeatTimeout");
        this.heartbeatTimeoutTimer = setTimeout(() => {
          if (this.socket === socket && this.pingPending) {
            this.failConnection(socket, "Market WebSocket heartbeat response was not received.");
          }
        }, HEARTBEAT_TIMEOUT_MS);
      } catch (error) {
        this.failConnection(socket, error instanceof Error ? error.message : "Market heartbeat could not be sent.");
      }
    }, HEARTBEAT_INTERVAL_MS);
  }

  private deliverTick(tick: DerivTick): void {
    const key = tick.epoch + "|" + tick.quote;
    if (this.seenTickKeys.has(key)) return;
    this.rememberTick(tick);
    this.onTick(tick);
  }

  private rememberTick(tick: DerivTick): void {
    const key = tick.epoch + "|" + tick.quote;
    this.seenTickKeys.add(key);
    if (this.seenTickKeys.size > MAX_SEEN_TICK_KEYS) {
      const oldest = this.seenTickKeys.values().next().value as string | undefined;
      if (oldest) this.seenTickKeys.delete(oldest);
    }
    this.lastTickEpoch = Math.max(this.lastTickEpoch ?? tick.epoch, tick.epoch);
  }

  private failConnection(socket: WebSocket, message: string): void {
    if (this.socket !== socket || this.stopped) return;
    this.socket = null;
    this.clearSocketTimers();
    this.bufferedTicks = [];
    this.historyLoaded = false;
    this.scheduleReconnect(message);
    if (socket.readyState < WebSocket.CLOSING) socket.close(4000, "Market feed recovery");
  }

  private scheduleReconnect(message: string): void {
    if (this.stopped || this.reconnectTimer) return;
    this.attempts = Math.min(this.attempts + 1, 1_000);
    const baseDelay = Math.min(30_000, 1_000 * 2 ** Math.min(this.attempts - 1, 5));
    const delay = Math.round(baseDelay * (0.8 + Math.random() * 0.4));
    this.onStatus(this.attempts >= 5 ? "ERROR" : "RECONNECTING", message);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.openSocket();
    }, delay);
  }

  private clearSocketTimers(): void {
    this.clearTimer("phase");
    this.clearTimer("heartbeat");
    this.clearTimer("heartbeatTimeout");
    this.clearTimer("stable");
    this.pingPending = false;
  }

  private clearTimer(timer: "reconnect" | "phase" | "heartbeat" | "heartbeatTimeout" | "stable"): void {
    switch (timer) {
      case "reconnect":
        if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
        break;
      case "phase":
        if (this.phaseTimer) clearTimeout(this.phaseTimer);
        this.phaseTimer = null;
        break;
      case "heartbeat":
        if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = null;
        break;
      case "heartbeatTimeout":
        if (this.heartbeatTimeoutTimer) clearTimeout(this.heartbeatTimeoutTimer);
        this.heartbeatTimeoutTimer = null;
        break;
      case "stable":
        if (this.stableTimer) clearTimeout(this.stableTimer);
        this.stableTimer = null;
        break;
    }
  }

  private formatQuote(value: number | string, pipSize?: number): string {
    if (typeof value === "string") {
      if (!value.trim()) throw new Error("Deriv returned an empty market quote.");
      return value;
    }
    if (!Number.isFinite(value)) throw new Error("Deriv returned an invalid market quote.");
    const decimals = Math.max(0, Math.min(10, pipSize ?? 2));
    return value.toFixed(decimals);
  }
}
