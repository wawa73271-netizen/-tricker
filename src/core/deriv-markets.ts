export type DerivMarket = {
  label: string;
  symbol: string;
  market: string;
  subgroup: string;
  exchangeIsOpen: boolean;
};

type ActiveSymbol = {
  underlying_symbol?: string;
  underlying_symbol_name?: string;
  symbol?: string;
  display_name?: string;
  market?: string;
  subgroup?: string;
  exchange_is_open?: number;
  is_trading_suspended?: number;
};

const PUBLIC_WS = "wss://api.derivws.com/trading/v1/options/ws/public";
const DISCOVERY_TIMEOUT_MS = 12_000;

export function normalizeVolatilityMarkets(payload: unknown): DerivMarket[] {
  if (!payload || typeof payload !== "object") return [];
  const symbols = (payload as { active_symbols?: ActiveSymbol[] }).active_symbols;
  if (!Array.isArray(symbols)) return [];
  const bySymbol = new Map<string, DerivMarket>();
  for (const item of symbols) {
    const symbol = String(item.underlying_symbol ?? item.symbol ?? "").trim();
    const label = String(item.underlying_symbol_name ?? item.display_name ?? "").trim();
    const market = String(item.market ?? "");
    const subgroup = String(item.subgroup ?? "");
    if (!symbol || !label || market !== "synthetic_index" || subgroup !== "synthetics") continue;
    if (!/^volatility\b/i.test(label) || Number(item.is_trading_suspended ?? 0) === 1) continue;
    bySymbol.set(symbol, {
      label, symbol, market, subgroup,
      exchangeIsOpen: Number(item.exchange_is_open ?? 1) === 1,
    });
  }
  return [...bySymbol.values()].sort((a, b) =>
    a.label.localeCompare(b.label, undefined, { numeric: true }));
}

export function discoverVolatilityMarkets(): Promise<DerivMarket[]> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let socket: WebSocket | null = null;
    const finish = (error?: Error, markets: DerivMarket[] = []) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (socket && socket.readyState < WebSocket.CLOSING) socket.close(1000, "Market discovery complete");
      if (error) reject(error);
      else if (!markets.length) reject(new Error("Deriv returned no active Volatility markets."));
      else resolve(markets);
    };
    const timer = setTimeout(() => finish(new Error("Deriv market discovery timed out.")), DISCOVERY_TIMEOUT_MS);
    try {
      socket = new WebSocket(PUBLIC_WS);
      socket.onopen = () => {
        try { socket?.send(JSON.stringify({ active_symbols: "full", req_id: 73101 })); }
        catch { finish(new Error("Could not request the active Deriv market list.")); }
      };
      socket.onmessage = (event: MessageEvent<string>) => {
        let message: unknown;
        try { message = JSON.parse(event.data); }
        catch { finish(new Error("Deriv returned an unreadable market list.")); return; }
        if (!message || typeof message !== "object") return;
        const response = message as { req_id?: number; msg_type?: string; error?: { message?: string } };
        if (response.req_id !== 73101 && response.msg_type !== "active_symbols") return;
        if (response.error) {
          finish(new Error(response.error.message || "Deriv rejected the market discovery request."));
          return;
        }
        finish(undefined, normalizeVolatilityMarkets(message));
      };
      socket.onerror = () => finish(new Error("Could not connect to Deriv for market discovery."));
      socket.onclose = () => {
        if (!settled) finish(new Error("Deriv closed the market discovery connection."));
      };
    } catch {
      finish(new Error("Could not open the Deriv market discovery connection."));
    }
  });
}
