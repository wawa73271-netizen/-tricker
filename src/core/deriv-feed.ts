export type FeedStatus = "DISCONNECTED" | "CONNECTING" | "CONNECTED" | "RECONNECTING" | "ERROR";
export interface DerivTick { symbol: string; quote: string; epoch: number }
type StatusHandler = (status: FeedStatus, message?: string) => void;
type TickHandler = (tick: DerivTick) => void;

/** A single idempotent socket/subscription with reconnect only after close. */
export class DerivTickClient {
  private socket: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = true;
  private attempts = 0;

  constructor(
    private readonly appId: string,
    private readonly symbol: string,
    private readonly onTick: TickHandler,
    private readonly onStatus: StatusHandler,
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
    const socket = new WebSocket("wss://ws.derivws.com/websockets/v3?app_id=" + encodeURIComponent(this.appId));
    this.socket = socket;
    socket.onopen = () => {
      if (this.socket !== socket || this.stopped) return;
      this.attempts = 0;
      this.onStatus("CONNECTED");
      socket.send(JSON.stringify({ ticks: this.symbol, subscribe: 1 }));
    };
    socket.onmessage = (event: MessageEvent<string>) => {
      if (this.socket !== socket || this.stopped) return;
      try {
        const message = JSON.parse(event.data) as {
          error?: { message?: string };
          tick?: { symbol: string; quote: number | string; epoch: number; pip_size?: number };
        };
        if (message.error) {
          this.onStatus("ERROR", message.error.message ?? "Deriv returned an error.");
          return;
        }
        if (!message.tick) return;
        const pipSize = Math.max(0, Math.min(10, message.tick.pip_size ?? 2));
        const quote = typeof message.tick.quote === "number" ? message.tick.quote.toFixed(pipSize) : message.tick.quote;
        this.onTick({ symbol: message.tick.symbol, quote, epoch: message.tick.epoch });
      } catch {
        this.onStatus("ERROR", "Could not parse a Deriv tick message.");
      }
    };
    socket.onerror = () => {
      if (this.socket === socket && !this.stopped) this.onStatus("ERROR", "WebSocket connection error.");
    };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      if (this.stopped) return;
      this.attempts += 1;
      const delay = Math.min(30_000, 1_000 * 2 ** Math.min(this.attempts, 5));
      this.onStatus("RECONNECTING", "Connection closed. Retrying in " + Math.round(delay / 1000) + "s.");
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null;
        this.openSocket();
      }, delay);
    };
  }
}
