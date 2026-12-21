import { useEffect, useRef, useState } from "react";
import { extractFinalDigit, TickWindow } from "./core/imbalance";
import { DerivTickClient, type FeedStatus } from "./core/deriv-feed";

const MARKETS = [
  { label: "Volatility 10 Index", symbol: "R_10" },
  { label: "Volatility 25 Index", symbol: "R_25" },
  { label: "Volatility 50 Index", symbol: "R_50" },
  { label: "Volatility 75 Index", symbol: "R_75" },
  { label: "Volatility 100 Index", symbol: "R_100" },
];

function App() {
  const [market, setMarket] = useState("R_50");
  const [mode, setMode] = useState<"OBSERVE" | "DEMO">("OBSERVE");
  const [appId, setAppId] = useState(import.meta.env.VITE_DERIV_APP_ID ?? "");
  const [feedStatus, setFeedStatus] = useState<FeedStatus>("DISCONNECTED");
  const [feedMessage, setFeedMessage] = useState("");
  const [tickCount, setTickCount] = useState(0);
  const [lastDigit, setLastDigit] = useState<number | null>(null);
  const [snapshot, setSnapshot] = useState(() => new TickWindow().snapshot());
  const clientRef = useRef<DerivTickClient | null>(null);
  const windowsRef = useRef(new Map<string, TickWindow>());

  useEffect(() => () => clientRef.current?.disconnect(), []);

  const selectedMarket = MARKETS.find((item) => item.symbol === market) ?? MARKETS[2];
  const disconnectFeed = () => {
    clientRef.current?.disconnect();
    clientRef.current = null;
  };
  const connectFeed = () => {
    if (!appId.trim()) {
      setFeedStatus("ERROR");
      setFeedMessage("Enter your Deriv application ID first.");
      return;
    }
    disconnectFeed();
    const windowState = windowsRef.current.get(market) ?? new TickWindow();
    windowsRef.current.set(market, windowState);
    setSnapshot(windowState.snapshot());
    setTickCount(windowState.size);
    const client = new DerivTickClient(
      appId.trim(),
      market,
      (tick) => {
        try {
          const digit = extractFinalDigit(tick.quote);
          windowState.pushDigit(digit);
          setLastDigit(digit);
          setTickCount(windowState.size);
          setSnapshot(windowState.snapshot());
        } catch (error) {
          setFeedMessage(error instanceof Error ? error.message : "Invalid tick quote.");
        }
      },
      (status, message) => {
        setFeedStatus(status);
        setFeedMessage(message ?? "");
      },
    );
    clientRef.current = client;
    client.connect();
  };
  const changeMarket = (symbol: string) => {
    disconnectFeed();
    setMarket(symbol);
    const nextWindow = windowsRef.current.get(symbol) ?? new TickWindow();
    windowsRef.current.set(symbol, nextWindow);
    setSnapshot(nextWindow.snapshot());
    setTickCount(nextWindow.size);
    setLastDigit(null);
  };

  const ready = snapshot.ready;
  const parity = snapshot.evenOdd;
  const threshold = snapshot.overUnder;

  return (
    <main className="shell">
      <header className="topbar">
        <div className="brand"><span className="brand-mark">T</span><div><strong>TRICKER</strong><small>MAZIWA TRADERS · EXTREME DIGIT IMBALANCE</small></div></div>
        <span className="status"><i /> {feedStatus.replace("_", " ")}</span>
      </header>

      <section className="intro">
        <div><p className="eyebrow">STANDALONE MARKET INTELLIGENCE</p><h1>Read the imbalance.<br/><em>Measure the transition.</em></h1><p className="muted">A 1,000-tick observation engine for Even/Odd and Over 4/Under 5.</p></div>
        <div className="mode-switch"><button className={mode === "OBSERVE" ? "selected" : ""} onClick={() => setMode("OBSERVE")}>Observe</button><button className={mode === "DEMO" ? "selected" : ""} onClick={() => setMode("DEMO")}>Demo</button></div>
      </section>

      <section className="toolbar panel">
        <label>MARKET<select value={market} onChange={(e) => changeMarket(e.target.value)}>{MARKETS.map((item) => <option key={item.symbol} value={item.symbol}>{item.label}</option>)}</select></label>
        <label>DERIV APP ID<input value={appId} onChange={(e) => setAppId(e.target.value)} placeholder="Enter public app ID" /></label>
        <div className="sample"><span>ROLLING SAMPLE · LAST DIGIT {lastDigit ?? "—"}</span><strong>{tickCount.toLocaleString()} <small>/ 1,000 ticks</small></strong><div className="progress"><i style={{width: (tickCount / 10) + "%"}} /></div></div>
        {feedStatus === "CONNECTED" || feedStatus === "RECONNECTING"
          ? <button className="primary active" onClick={disconnectFeed}>Disconnect</button>
          : <button className="primary active" onClick={connectFeed}>Connect Deriv feed</button>}
      </section>

      <section className="grid">
        <article className="panel metric">
          <div className="panel-heading"><div><span className="eyebrow">PARITY DISTRIBUTION</span><h2>Even / Odd</h2></div><span className="tag">1,000 TICKS</span></div>
          <div className="empty-state">{ready && parity ? <><div className="live-pair">{parity.percentages.EVEN.toFixed(1)}% : {parity.percentages.ODD.toFixed(1)}%</div><strong>{parity.leader === "BALANCED" ? "Balanced" : parity.leader + " leading"}</strong><p>Gap: {parity.gapPp.toFixed(1)} percentage points · {parity.counts.EVEN} even / {parity.counts.ODD} odd</p></> : <><div className="empty-number">{tickCount} / 1,000</div><strong>Collecting live tick data</strong><p>Parity percentages unlock after a complete 1,000-tick sample.</p></>}</div>
          <div className="legend"><span><i className="even"/> EVEN</span><span><i className="odd"/> ODD</span></div>
        </article>
        <article className="panel metric">
          <div className="panel-heading"><div><span className="eyebrow">THRESHOLD DISTRIBUTION</span><h2>Over 4 / Under 5</h2></div><span className="tag">1,000 TICKS</span></div>
          <div className="empty-state">{ready && threshold ? <><div className="live-pair">{threshold.percentages.OVER_4.toFixed(1)}% : {threshold.percentages.UNDER_5.toFixed(1)}%</div><strong>{threshold.leader === "BALANCED" ? "Balanced" : threshold.leader.replace("_", " ") + " leading"}</strong><p>Gap: {threshold.gapPp.toFixed(1)} percentage points · {threshold.counts.OVER_4} over 4 / {threshold.counts.UNDER_5} under 5</p></> : <><div className="empty-number">{tickCount} / 1,000</div><strong>Collecting live tick data</strong><p>Digits 5–9 count as Over 4; digits 0–4 count as Under 5.</p></>}</div>
          <div className="legend"><span><i className="over"/> OVER 4</span><span><i className="under"/> UNDER 5</span></div>
        </article>
      </section>

      <section className="grid lower">
        <article className="panel"><span className="eyebrow">TRANSITION MONITOR</span><h2>Balance & leadership</h2><div className="notice">{feedMessage || (ready ? "Sample ready. Monitoring current distribution; no automatic entry is generated." : "Waiting for a complete 1,000-tick sample. A 50/50 reading is an observation point, never an automatic entry.")}</div><p className="muted small">{ready ? "Parity leader: " + (parity?.leader ?? "—") + " · Threshold leader: " + (threshold?.leader ?? "—") : "Percentage changes and leadership history will be added after the live sample pipeline is verified."}</p></article>
        <article className="panel"><span className="eyebrow">TOUCH MONITOR</span><h2>Touch-count rules</h2><div className="touch-row"><span>0–3</span><b>Early observation</b></div><div className="touch-row"><span>4–6</span><b>Caution / confirm</b></div><div className="touch-row"><span>7+</span><b>Stand aside / reassess</b></div><p className="muted small">Counter implementation is held until the source guide's touch definition is explicitly fixed. Seven+ is not an automatic reversal.</p></article>
      </section>

      <footer><span>TRICKER · INDEPENDENT PROJECT · {selectedMarket.label}</span><span>{mode === "OBSERVE" ? "OBSERVATION MODE" : "DEMO MODE"} · LIVE EXECUTION DISABLED</span></footer>
    </main>
  );
}

export default App;
