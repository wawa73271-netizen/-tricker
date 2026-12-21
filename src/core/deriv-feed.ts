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

/**
 * Public market-data feed. The public endpoint needs no account token.
 * A history subscription seeds the rolling window and then streams new ticks.
 * On reconnect, the fresh history snapshot replaces the old window so overlap
 * cannot double-count ticks. Live tick events are never deduplicated by
 * epoch+quote because multiple genuine ticks can share both values.
 */
export class DerivTickClient {
  private socket: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = true;
  private attempts = 0;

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
      socket.send(JSON.stringify({
        ticks_history: this.symbol,
        adjust_start_time: 1,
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
          this.stopped = true;
          this.socket = null;
          this.onStatus("ERROR", message.error.message ?? "Deriv rejected the market-data request.");
          socket.close(1000, "Market-data request rejected");
          return;
        }

        if (message.history?.prices && message.history.times) {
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
            this.stopped = true;
            this.socket = null;
            this.onStatus("ERROR", "Deriv connected but returned no historical ticks for this market.");
            socket.close(1000, "No history returned");
            return;
          }
          this.onHistory(historyTicks);
          this.attempts = 0;
          this.onStatus("CONNECTED");
        }

        if (message.tick && message.tick.quote !== undefined &&
            message.tick.epoch !== undefined &&
            (message.tick.symbol === undefined || message.tick.symbol === this.symbol)) {
          this.onTick({
            symbol: message.tick.symbol ?? this.symbol,
            quote: this.formatQuote(message.tick.quote, message.tick.pip_size ?? message.pip_size),
            epoch: message.tick.epoch,
          });
          this.attempts = 0;
          this.onStatus("CONNECTED");
        }
      } catch {
        this.stopped = true;
        this.socket = null;
        this.onStatus("ERROR", "Could not process the market data received from Deriv. Restart the feed to try again.");
        socket.close(1000, "Invalid market data");
      }
    };

    socket.onerror = () => {
      if (this.socket === socket && !this.stopped) {
        this.onStatus("ERROR", "Market connection error. The feed will retry if the connection closes.");
      }
    };

    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      if (this.stopped) return;
      this.attempts += 1;
      const delay = Math.min(30_000, 1_000 * 2 ** Math.min(this.attempts - 1, 5));
      this.onStatus("RECONNECTING", "Market connection closed. Retrying shortly.");
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null;
        this.openSocket();
      }, delay);
    };
  }

  private formatQuote(value: number | string, pipSize?: number): string {
    if (typeof value === "string") return value;
    const decimals = Math.max(0, Math.min(10, pipSize ?? 2));
    return value.toFixed(decimals);
  }
}
