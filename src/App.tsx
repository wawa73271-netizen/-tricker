import { useState } from "react";
import { TickWindow } from "./core/imbalance";

const MARKETS = ["Volatility 10 Index", "Volatility 25 Index", "Volatility 50 Index", "Volatility 75 Index", "Volatility 100 Index"];

function App() {
  const [market, setMarket] = useState(MARKETS[2]);
  const [mode, setMode] = useState<"OBSERVE" | "DEMO">("OBSERVE");
  const [windowState] = useState(() => new TickWindow());
  const snapshot = windowState.snapshot();

  return (
    <main className="shell">
      <header className="topbar">
        <div className="brand"><span className="brand-mark">T</span><div><strong>TRICKER</strong><small>MAZIWA TRADERS · EXTREME DIGIT IMBALANCE</small></div></div>
        <span className="status"><i /> FEED NOT CONNECTED</span>
      </header>

      <section className="intro">
        <div><p className="eyebrow">STANDALONE MARKET INTELLIGENCE</p><h1>Read the imbalance.<br/><em>Measure the transition.</em></h1><p className="muted">A 1,000-tick observation engine for Even/Odd and Over 4/Under 5.</p></div>
        <div className="mode-switch"><button className={mode === "OBSERVE" ? "selected" : ""} onClick={() => setMode("OBSERVE")}>Observe</button><button className={mode === "DEMO" ? "selected" : ""} onClick={() => setMode("DEMO")}>Demo</button></div>
      </section>

      <section className="toolbar panel">
        <label>MARKET<select value={market} onChange={(e) => setMarket(e.target.value)}>{MARKETS.map((item) => <option key={item}>{item}</option>)}</select></label>
        <div className="sample"><span>ROLLING SAMPLE</span><strong>{snapshot.sampleSize.toLocaleString()} <small>/ 1,000 ticks</small></strong><div className="progress"><i style={{width: `${snapshot.sampleSize / 10}%`}} /></div></div>
        <button className="primary" disabled>Connect Deriv feed</button>
      </section>

      <section className="grid">
        <article className="panel metric">
          <div className="panel-heading"><div><span className="eyebrow">PARITY DISTRIBUTION</span><h2>Even / Odd</h2></div><span className="tag">1,000 TICKS</span></div>
          <div className="empty-state"><div className="empty-number">— : —</div><strong>Waiting for live tick data</strong><p>Percentages appear only after a complete 1,000-tick sample is collected.</p></div>
          <div className="legend"><span><i className="even"/> EVEN</span><span><i className="odd"/> ODD</span></div>
        </article>
        <article className="panel metric">
          <div className="panel-heading"><div><span className="eyebrow">THRESHOLD DISTRIBUTION</span><h2>Over 4 / Under 5</h2></div><span className="tag">1,000 TICKS</span></div>
          <div className="empty-state"><div className="empty-number">— : —</div><strong>Waiting for live tick data</strong><p>Digits 5–9 count as Over 4; digits 0–4 count as Under 5.</p></div>
          <div className="legend"><span><i className="over"/> OVER 4</span><span><i className="under"/> UNDER 5</span></div>
        </article>
      </section>

      <section className="grid lower">
        <article className="panel"><span className="eyebrow">TRANSITION MONITOR</span><h2>Balance & leadership</h2><div className="notice">No signal yet. A 50/50 reading is an observation point, never an automatic entry.</div><p className="muted small">The engine will track percentage-point changes, leader changes and crossovers after the sample is ready.</p></article>
        <article className="panel"><span className="eyebrow">TOUCH MONITOR</span><h2>Touch-count rules</h2><div className="touch-row"><span>0–3</span><b>Early observation</b></div><div className="touch-row"><span>4–6</span><b>Caution / confirm</b></div><div className="touch-row"><span>7+</span><b>Stand aside / reassess</b></div><p className="muted small">Counter implementation is held until the source guide's touch definition is explicitly fixed. Seven+ is not an automatic reversal.</p></article>
      </section>

      <footer><span>TRICKER · INDEPENDENT PROJECT</span><span>{mode === "OBSERVE" ? "OBSERVATION MODE" : "DEMO MODE"} · LIVE EXECUTION DISABLED</span></footer>
    </main>
  );
}

export default App;
