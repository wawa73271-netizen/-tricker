import type { ImbalanceSnapshot } from "../core/imbalance";

export type DecisionEvent = {
  id: number;
  time: number;
  title: string;
  detail: string;
  status: "INFO" | "PASS" | "BLOCK" | "BUY";
  metrics?: string[];
};

type Props = {
  market: string;
  feedStatus: string;
  running: boolean;
  paused: boolean;
  tickCount: number;
  windowSize: number;
  lastDigit: number | null;
  snapshot: ImbalanceSnapshot;
  recentParity: string[];
  direction: string | null;
  streak: { side: string | null; count: number };
  entryCount: number;
  entryMode?: "AUTO" | "2" | "3" | "4";
  events: DecisionEvent[];
  values: number[];
};

const pct = (value?: number) => value === undefined ? "—" : value.toFixed(1) + "%";

export default function LiveIntelligence({ market, feedStatus, running, paused, tickCount, windowSize, lastDigit, snapshot, recentParity, direction, streak, entryCount, entryMode, events, values }: Props) {
  const parity = snapshot.evenOdd;
  const even = parity?.percentages.EVEN ?? 0;
  const odd = parity?.percentages.ODD ?? 0;
  const readiness = Math.min(100, tickCount / Math.max(1, windowSize) * 100);
  const currentStatus = events[0];
  const windows = [200, 100, 50, 40, 30, 20].map(size => {
    const sample = values.slice(-size);
    const evenCount = sample.filter(value => value % 2 === 0).length;
    const evenShare = sample.length ? evenCount / sample.length * 100 : 0;
    const oddShare = sample.length ? 100 - evenShare : 0;
    const leader = evenShare > 50 ? "EVEN" : oddShare > 50 ? "ODD" : "BALANCED";
    return { size, evenShare, oddShare, leader, ready: sample.length === size };
  });
  return <div className="intelligence-page">
    <div className="intel-hero">
      <div><div className="intel-eyebrow">TRICKER / DECISION ENGINE</div><h1>Live Intelligence</h1><p>See the market evidence, entry signals and reasons behind every decision.</p></div>
      <div className={"intel-live-state " + (feedStatus === "CONNECTED" ? "is-live" : "")}><i />{feedStatus || "WAITING"}<small>{running ? paused ? "RUN PAUSED" : "RUN ACTIVE" : "MONITORING"}</small></div>
    </div>
    <div className="intel-top-grid">
      <section className="intel-card intel-market-card">
        <div className="intel-card-head"><span>MARKET SNAPSHOT</span><b>{market}</b></div>
        <div className="intel-market-number">{lastDigit ?? "—"}<small>LATEST DIGIT</small></div>
        <div className="intel-progress-label"><span>Tick sample</span><b>{tickCount.toLocaleString()} / {windowSize.toLocaleString()}</b></div>
        <div className="intel-progress"><i style={{width: readiness + "%"}} /></div>
        <div className="intel-muted">{readiness >= 100 ? "Full analysis window ready" : "Collecting market history"}</div>
      </section>
      <section className="intel-card intel-parity-card">
        <div className="intel-card-head"><span>PARITY BALANCE</span><b>1,000 TICK CONTEXT</b></div>
        <div className="intel-parity-values"><div><strong>{pct(parity?.percentages.EVEN)}</strong><span>EVEN</span></div><div className="intel-vs">VS</div><div><strong>{pct(parity?.percentages.ODD)}</strong><span>ODD</span></div></div>
        <div className="intel-split-track"><i style={{width: even + "%"}}/><i style={{width: odd + "%"}}/></div>
        <div className="intel-muted">{parity ? parity.counts.EVEN + " even · " + parity.counts.ODD + " odd" : "Waiting for complete sample"}</div>
      </section>
      <section className="intel-card intel-direction-card">
        <div className="intel-card-head"><span>ACTIVE DIRECTION</span><b>AUTO / MANUAL</b></div>
        <div className={"intel-direction-value " + (direction === "EVEN" ? "even" : direction === "ODD" ? "odd" : "")}>{direction ?? "—"}</div>
        <div className="intel-muted">Current strategy direction</div>
        <div className="intel-streak"><span>Opposite streak</span><strong>{streak.count} <small>/ {entryMode === "AUTO" ? "AUTO" : entryCount}</small></strong></div>
        <div className="intel-streak-track">{Array.from({length: entryCount}, (_, i) => <i key={i} className={i < streak.count ? "filled" : ""}/>)}</div>
      </section>
    </div>
    <div className="intel-section-title"><div><span>MOMENTUM WINDOWS</span><h2>Short-term direction evidence</h2></div><small>Live rolling calculations</small></div>
    <div className="intel-window-grid">{windows.map(window => <section className="intel-card intel-window-card" key={window.size}><div className="intel-card-head"><span>{window.size}-TICK WINDOW</span><b>{window.ready ? "LIVE" : "COLLECTING"}</b></div><div className={"intel-window-values" + (window.ready ? " has-signal" : "")}>
        <strong className="even-text"><span className={"intel-window-signal even" + (window.leader === "EVEN" ? " rising" : window.leader === "ODD" ? " falling" : " balanced")} aria-label={window.leader === "EVEN" ? "Even rising" : window.leader === "ODD" ? "Even falling" : "Even balanced"}>{window.leader === "EVEN" ? "↗" : window.leader === "ODD" ? "↘" : "↔"}</span>{window.ready ? window.evenShare.toFixed(1) + "%" : "—"}</strong>
        <strong className="odd-text"><span className={"intel-window-signal odd" + (window.leader === "ODD" ? " rising" : window.leader === "EVEN" ? " falling" : " balanced")} aria-label={window.leader === "ODD" ? "Odd rising" : window.leader === "EVEN" ? "Odd falling" : "Odd balanced"}>{window.leader === "ODD" ? "↗" : window.leader === "EVEN" ? "↘" : "↔"}</span>{window.ready ? window.oddShare.toFixed(1) + "%" : "—"}</strong>
      </div><div className="intel-window-bar"><i style={{width: window.evenShare + "%"}}/><i style={{width: window.oddShare + "%"}}/></div><div className="intel-window-foot"><span>EVEN</span><span>ODD</span></div></section>)}</div>
    <div className="intel-section-title"><div><span>LIVE MARKET PULSE</span><h2>Recent parity sequence</h2></div><small>Newest tick at right</small></div>
    <section className="intel-card intel-pulse-card">
      <div className="intel-pulse">{recentParity.slice(-40).map((side, i) => <div key={i} className={side === "E" ? "pulse-even" : "pulse-odd"}><span>{side}</span></div>)}</div>
      <div className="intel-pulse-legend"><span><i className="pulse-even-dot"/> EVEN</span><span><i className="pulse-odd-dot"/> ODD</span><small>{recentParity.length} recent ticks visible</small></div>
    </section>
    <div className="intel-section-title"><div><span>DECISION TRACE</span><h2>What the bot is doing</h2></div><small>Newest event first</small></div>
    <section className="intel-decision-layout">
      <div className="intel-card intel-current-decision">
        <div className="intel-card-head"><span>LATEST DECISION</span><b className={currentStatus ? "intel-status-" + currentStatus.status.toLowerCase() : ""}>{currentStatus?.status ?? "WAITING"}</b></div>
        <h3>{currentStatus?.title ?? "Waiting for a qualifying signal"}</h3>
        <p>{currentStatus?.detail ?? "As live ticks arrive, the decision engine will record direction changes, streak progress, probability checks and purchase outcomes here."}</p>
        {currentStatus?.metrics?.length ? <div className="intel-metrics">{currentStatus.metrics.map((metric, i) => <span key={i}>{metric}</span>)}</div> : null}
      </div>
      <div className="intel-card intel-event-card">
        <div className="intel-card-head"><span>DECISION TIMELINE</span><b>{events.length} EVENTS</b></div>
        <div className="intel-event-list">{events.length ? events.slice(0, 12).map(event => <article key={event.id} className="intel-event-row"><i className={"intel-event-dot " + event.status.toLowerCase()}/><div><div className="intel-event-title">{event.title}<time>{new Date(event.time).toLocaleTimeString()}</time></div><p>{event.detail}</p></div><b className={"intel-event-tag " + event.status.toLowerCase()}>{event.status}</b></article>) : <div className="intel-empty"><div className="intel-empty-icon">◎</div><strong>No decisions recorded yet</strong><span>Start a run and the bot's analysis will appear here.</span></div>}</div>
      </div>
    </section>
    <div className="intel-footnote">Transparent monitoring · Values come from the active TRICKER market feed and execution decisions. Statistical estimates are evidence, not guarantees.</div>
  </div>;
}
