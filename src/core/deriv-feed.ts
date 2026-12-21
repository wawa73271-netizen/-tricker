export type FeedStatus = "DISCONNECTED" | "CONNECTING" | "CONNECTED" | "RECONNECTING" | "ERROR";
export interface DerivTick { symbol: string; quote: string; epoch: number }
type StatusHandler = (status: FeedStatus, message?: string) => void;
type TickHandler = (tick: DerivTick) => void;

type DerivMessage = {
  error?: { message?: string };
  history?: { prices?: Array<number | string>; times?: number[] };
  tick?: { symbol: string; quote: number | string; epoch: number; pip_size?: number };
  pip_size?: number;
};

/**
 * Public market-data feed. The history request also subscribes to subsequent
 * ticks, so a fresh connection is seeded before the rolling analysis continues.
 * Reconnects request history again; overlapping ticks are discarded by key.
 */
export class DerivTickClient {
  private socket: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = true;
  private attempts = 0;
  private latestEpoch = -1;
  private readonly seenTicks = new Set<string>();

  constructor(
    private readonly symbol: string,
    private readonly onTick: TickHandler,
    private readonly onStatus: StatusHandler,
    private readonly historyCount = 1_000,
  ) {}

  isActiveFor(symbol: string): boolean {
    return !this.stopped && this.symbol === symbol && !!this.socket &&
      (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING);
  }

  connect(): void {
    if (!this.stopped && this.socket &&
      (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING)) return;
    this.stopped = false;
    this.openSocket();
  }

  disconnect(): void {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    const current = this.socket;
    this.socket = null;
    if (current && current.readyState < WebSocket.CLOSING) current.close(1000, "User disconnected");
    this.onStatus("DISCONNECTED");
  }

  private openSocket(): void {
    if (this.stopped) return;
    if (this.socket && (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING)) return;
    this.onStatus(this.attempts ? "RECONNECTING" : "CONNECTING");

    const socket = new WebSocket("wss://api.derivws.com/trading/v1/options/ws/public");
    this.socket = socket;

    socket.onopen = () => {
      if (this.socket !== socket || this.stopped) return;
      this.attempts = 0;
      // One request seeds the latest history and keeps the tick subscription alive.
      socket.send(JSON.stringify({
        ticks_history: this.symbol,
        adjust_start: 1,
        count: this.historyCount,
        end: "latest",
        style: "ticks",
        subscribe: 1,
      }));
    };

    socket.onmessage = (event: MessageEvent<string>) => {
      if (this.socket !== socket || this.stopped) return;
      try {
        const message = JSON.parse(event.data) as DerivMessage;
        if (message.error) {
          this.onStatus("ERROR", message.error.message ?? "Deriv returned an error.");
          return;
        }

        if (message.history?.prices && message.history.times) {
          const { prices, times } = message.history;
          const ordered = prices.map((price, index) => ({ price, epoch: times[index] }))
            .filter((item): item is { price: number | string; epoch: number } =>
              Number.isFinite(item.epoch) && item.price !== undefined)
            .sort((a, b) => a.epoch - b.epoch);
          for (const item of ordered) {
            this.emitTick(socket, {
              symbol: this.symbol,
              quote: this.formatQuote(item.price, message.pip_size),
              epoch: item.epoch,
            });
          }
          this.onStatus("CONNECTED");
        }

        if (message.tick) {
          this.emitTick(socket, {
            symbol: message.tick.symbol,
            quote: this.formatQuote(message.tick.quote, message.tick.pip_size),
            epoch: message.tick.epoch,
          });
          this.onStatus("CONNECTED");
        }
      } catch {
        this.onStatus("ERROR", "Could not read the market data received from Deriv.");
      }
    };

    socket.onerror = () => {
      if (this.socket === socket && !this.stopped) this.onStatus("ERROR", "Market connection error. Reconnecting if the connection closes.");
    };

    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      if (this.stopped) return;
      this.attempts += 1;
      const delay = Math.min(30_000, 1_000 * 2 ** Math.min(this.attempts, 5));
      this.onStatus("RECONNECTING", "Market connection closed. Retrying shortly.");
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null;
        this.openSocket();
      }, delay);
    };
  }

  private emitTick(socket: WebSocket, tick: DerivTick): void {
    if (this.socket !== socket || this.stopped || !Number.isFinite(tick.epoch)) return;
    const key = tick.epoch + "|" + tick.quote;
    if (this.seenTicks.has(key) || tick.epoch < this.latestEpoch) return;
    this.seenTicks.add(key);
    this.latestEpoch = Math.max(this.latestEpoch, tick.epoch);
    this.onTick(tick);
    // Bound memory during long-running sessions while retaining recent overlap.
    if (this.seenTicks.size > 5_000) {
      const cutoff = this.latestEpoch - 3_600;
      for (const item of this.seenTicks) {
        const epoch = Number(item.slice(0, item.indexOf("|")));
        if (epoch < cutoff) this.seenTicks.delete(item);
      }
    }
  }

  private formatQuote(value: number | string, pipSize?: number): string {
    if (typeof value === "string") return value;
    const decimals = Math.max(0, Math.min(10, pipSize ?? 2));
    return value.toFixed(decimals);
  }
}
