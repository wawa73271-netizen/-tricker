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
};

const CONNECT_TIMEOUT_MS = 10_000;
const HISTORY_TIMEOUT_MS = 15_000;
const STALE_TICK_TIMEOUT_MS = 45_000;
const STABLE_CONNECTION_MS = 60_000;
const MAX_BUFFERED_TICKS = 1_000;

/**
 * Public market-data feed. Each connection is seeded from fresh history before
 * buffered live ticks are delivered. A stalled or failed connection retries
 * with bounded exponential backoff and jitter.
 */
export class DerivTickClient {
  private socket: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private phaseTimer: ReturnType<typeof setTimeout> | null = null;
  private staleTimer: ReturnType<typeof setTimeout> | null = null;
  private stableTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = true;
  private attempts = 0;
  private historyLoaded = false;
  private bufferedTicks: DerivTick[] = [];

  constructor(
    private readonly symbol: string,
    private readonly onTick: TickHandler,
    private readonly onStatus: StatusHandler,
    private readonly historyCount: number,
    private readonly onHistory: HistoryHandler,
  ) {}

  isActiveFor(symbol: string): boolean {
    return !this.stopped && this.symbol === symbol && !!this.socket &&
      (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING);
  }

  connect(): void {
    if (!this.stopped && this.socket &&
      (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING)) return;
    this.stopped = false;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.openSocket();
  }

  disconnect(): void {
    this.stopped = true;
    this.attempts = 0;
    this.clearTimer("reconnect");
    this.clearSocketTimers();
    this.bufferedTicks = [];
    this.historyLoaded = false;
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
      this.phaseTimer = setTimeout(() => {
        this.failConnection(socket, "Market history request timed out.");
      }, HISTORY_TIMEOUT_MS);
      try {
        socket.send(JSON.stringify({
          ticks_history: this.symbol,
          adjust_start_time: 1,
          count: this.historyCount,
          end: "latest",
          style: "ticks",
          subscribe: 1,
        }));
      } catch (error) {
        this.failConnection(socket, error instanceof Error ? error.message : "Could not request market history.");
      }
    };

    socket.onmessage = (event: MessageEvent<string>) => {
      if (this.socket !== socket || this.stopped) return;
      try {
        const message = JSON.parse(event.data) as DerivMessage;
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

          if (!historyTicks.length) {
            this.failConnection(socket, "Deriv returned no valid historical ticks for this market.");
            return;
          }

          this.onHistory(historyTicks);
          this.historyLoaded = true;
          this.clearTimer("phase");
          this.onStatus("CONNECTED");
          const latestHistoryEpoch = historyTicks[historyTicks.length - 1].epoch;
          const bufferedTicks = this.bufferedTicks;
          this.bufferedTicks = [];
          for (const tick of bufferedTicks) {
            if (tick.epoch >= latestHistoryEpoch) this.onTick(tick);
          }
          this.armStaleTickTimeout(socket);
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
              this.failConnection(socket, "Too many ticks arrived before market history was loaded.");
              return;
            }
            this.bufferedTicks.push(tick);
            return;
          }
          this.onTick(tick);
          this.armStaleTickTimeout(socket);
          this.onStatus("CONNECTED");
        }
      } catch (error) {
        this.failConnection(socket, error instanceof Error
          ? error.message
          : "Could not process market data received from Deriv.");
      }
    };

    socket.onerror = () => {
      this.failConnection(socket, "Market connection error. Retrying automatically.");
    };

    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.clearSocketTimers();
      this.bufferedTicks = [];
      this.historyLoaded = false;
      if (!this.stopped) this.scheduleReconnect("Market connection closed. Retrying automatically.");
    };
  }

  private armStaleTickTimeout(socket: WebSocket): void {
    this.clearTimer("stale");
    this.staleTimer = setTimeout(() => {
      this.failConnection(socket, "Market data stopped arriving. Reconnecting automatically.");
    }, STALE_TICK_TIMEOUT_MS);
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
    this.clearTimer("stale");
    this.clearTimer("stable");
  }

  private clearTimer(timer: "reconnect" | "phase" | "stale" | "stable"): void {
    const handle = this[`${timer}Timer`];
    if (handle) clearTimeout(handle);
    this[`${timer}Timer`] = null;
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
