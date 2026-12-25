import type { ImbalanceSnapshot } from "../core/imbalance";
import { getGreenBlueMomentum } from "../core/digit-strategies";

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
  recentThreshold: string[];
  direction: string | null;
  streak: { side: string | null; count: number };
  entryCount: number;
  entryMode?: "AUTO" | "2" | "3" | "4";
  events: DecisionEvent[];
  values: number[];
};

const pct = (value?: number) => value === undefined ? "—" : value.toFixed(1) + "%";

export default function LiveIntelligence({ market, feedStatus, running, paused, tickCount, windowSize, lastDigit, snapshot, recentThreshold, direction, streak, entryCount, entryMode, events, values }: Props) {
  const threshold = snapshot.overUnder;
  const over = threshold?.percentages.OVER_4 ?? 0;
  const under = threshold?.percentages.UNDER_5 ?? 0;
  const readiness = Math.min(100, tickCount / Math.max(1, windowSize) * 100);
  const currentStatus = events[0];
  const greenBlue = getGreenBlueMomentum(values);
  const windows = [200, 100, 50, 40, 30, 20].map(size => {
    const sample = values.slice(-size);
    const overCount = sample.filter(value => value > 4).length;
    const overShare = sample.length ? overCount / sample.length * 100 : 0;
    const underShare = sample.length ? 100 - overShare : 0;
    const leader = overShare > 50 ? "OVER_4" : underShare > 50 ? "UNDER_5" : "BALANCED";
    return { size, overShare, underShare, leader, ready: sample.length === size };
  });
  return <div className="intelligence-page flex min-w-0 w-full max-w-full flex-col gap-4 sm:gap-5">
    <div className="intel-hero">
      <div><div className="intel-eyebrow">TRICKER / DECISION ENGINE</div><h1>Live Intelligence</h1><p>See the market evidence, entry signals and reasons behind every decision.</p></div>
      <div className={"intel-live-state " + (feedStatus === "CONNECTED" ? "is-live" : "")}><i />{feedStatus || "WAITING"}<small>{running ? paused ? "RUN PAUSED" : "RUN ACTIVE" : "MONITORING"}</small></div>
    </div>
    <div className="intel-top-grid !grid min-w-0 !grid-cols-1 gap-3 sm:!grid-cols-2 xl:!grid-cols-3">
      <section className="intel-card intel-market-card">
        <div className="intel-card-head"><span>MARKET SNAPSHOT</span><b>{market}</b></div>
        <div className="intel-market-number">{lastDigit ?? "—"}<small>LATEST DIGIT</small></div>
        <div className="intel-progress-label"><span>Tick sample</span><b>{tickCount.toLocaleString()} / {windowSize.toLocaleString()}</b></div>
        <div className="intel-progress"><i style={{width: readiness + "%"}} /></div>
        <div className="intel-muted">{readiness >= 100 ? "Full analysis window ready" : "Collecting market history"}</div>
      </section>
      <section className="intel-card intel-threshold-card">
        <div className="intel-card-head"><span>OVER / UNDER BALANCE</span><b>1,000 TICK CONTEXT</b></div>
        <div className="intel-parity-values"><div><strong>{pct(threshold?.percentages.OVER_4)}</strong><span>OVER 4</span></div><div className="intel-vs">VS</div><div><strong>{pct(threshold?.percentages.UNDER_5)}</strong><span>UNDER 5</span></div></div>
        <div className="intel-split-track"><i style={{width: over + "%"}}/><i style={{width: under + "%"}}/></div>
        <div className="intel-muted">{threshold ? threshold.counts.OVER_4 + " over · " + threshold.counts.UNDER_5 + " under" : "Waiting for complete sample"}</div>
      </section>
      <section className="intel-card intel-direction-card">
        <div className="intel-card-head"><span>ACTIVE DIRECTION</span><b>AUTO / MANUAL</b></div>
        <div className={"intel-direction-value " + (direction === "OVER_4" || direction === "EVEN" ? "even" : direction === "UNDER_5" || direction === "ODD" ? "odd" : "waiting")}>{direction === "OVER_4" ? "OVER 4" : direction === "UNDER_5" ? "UNDER 5" : direction === "EVEN" ? "EVEN" : direction === "ODD" ? "ODD" : "WAITING"}</div>
        <div className="intel-muted">Selected direction · updates live when the strategy changes</div>
        <div className="intel-streak"><span>Opposite streak</span><strong>{streak.count} <small>/ {entryMode === "AUTO" ? "AUTO" : entryCount}</small></strong></div>
        <div className="intel-streak-track">{Array.from({length: entryCount}, (_, i) => <i key={i} className={i < streak.count ? "filled" : ""}/>)}</div>
      </section>
    </div>
    <div className="intel-section-title"><div><span>MOMENTUM WINDOWS</span><h2>Short-term direction evidence</h2></div><small>Live rolling calculations</small></div>
    <div className="intel-window-grid !grid min-w-0 !grid-cols-1 gap-3 sm:!grid-cols-2 xl:!grid-cols-3">{windows.map(window => <section className="intel-card intel-window-card min-w-0" key={window.size}><div className="intel-card-head"><span>{window.size}-TICK WINDOW</span><b>{window.ready ? "LIVE" : "COLLECTING"}</b></div><div className={"intel-window-values" + (window.ready ? " has-signal" : "")}>
        <strong className="even-text"><span className={"intel-window-signal even" + (window.leader === "OVER_4" ? " rising" : window.leader === "UNDER_5" ? " falling" : " balanced")} aria-label={window.leader === "OVER_4" ? "Over rising" : window.leader === "UNDER_5" ? "Over falling" : "Over balanced"}>{window.leader === "OVER_4" ? "↗" : window.leader === "UNDER_5" ? "↘" : "↔"}</span>{window.ready ? window.overShare.toFixed(1) + "%" : "—"}</strong>
        <strong className="odd-text"><span className={"intel-window-signal odd" + (window.leader === "UNDER_5" ? " rising" : window.leader === "OVER_4" ? " falling" : " balanced")} aria-label={window.leader === "UNDER_5" ? "Under rising" : window.leader === "OVER_4" ? "Under falling" : "Under balanced"}>{window.leader === "UNDER_5" ? "↗" : window.leader === "OVER_4" ? "↘" : "↔"}</span>{window.ready ? window.underShare.toFixed(1) + "%" : "—"}</strong>
      </div><div className="intel-window-bar"><i style={{width: window.overShare + "%"}}/><i style={{width: window.underShare + "%"}}/></div><div className="intel-window-foot"><span>OVER 4</span><span>UNDER 5</span></div></section>)}</div>
    <div className="intel-section-title"><div><span>STRONG DIGIT TRACKING</span><h2>Green + Blue momentum</h2></div><small>Latest 50 vs preceding 50 ticks</small></div>
    <section className="intel-card intel-gb-card">
      <div className="intel-gb-grid">
        {(["green", "blue"] as const).map(key => {
          const item = greenBlue[key];
          const gaining = item.trend === "GAINING";
          const falling = item.trend === "LOSING";
          return <article className={"intel-gb-digit " + key} key={key}>
            <div className="intel-gb-head"><b>{key === "green" ? "GREEN · MOST FREQUENT" : "BLUE · SECOND MOST FREQUENT"}</b><strong>{greenBlue.status === "COLLECTING" ? "—" : item.digit}</strong></div>
            <div className="intel-gb-side">{item.side === "OVER_4" ? "OVER 4" : "UNDER 5"}</div>
            <div className={"intel-gb-trend " + (gaining ? "gaining" : falling ? "losing" : "stable")}>{gaining ? "↗ GAINING" : falling ? "↘ LOSING" : "↔ STABLE"}</div>
            <div className="intel-gb-change">{item.changePp > 0 ? "+" : ""}{item.changePp.toFixed(1)} pp</div>
            <small>{item.previousShare.toFixed(1)}% → {item.currentShare.toFixed(1)}%</small>
          </article>;
        })}
      </div>
      <div className={"intel-gb-verdict " + greenBlue.status.toLowerCase().replaceAll("_", "-")}>
        {greenBlue.status === "COLLECTING" ? "COLLECTING 100 TICKS" :
          greenBlue.status === "CONFLICT" ? "AVOID · GREEN AND BLUE GAINING ON DIFFERENT SIDES" :
          greenBlue.status === "STRONG_OVER" ? "STRONG OVER · BOTH DIGITS GAINING ON OVER" :
          greenBlue.status === "STRONG_UNDER" ? "STRONG UNDER · BOTH DIGITS GAINING ON UNDER" :
          greenBlue.status === "GREEN_DOMINANT_OVER" ? "GREEN DOMINANCE · OVER" :
          greenBlue.status === "GREEN_DOMINANT_UNDER" ? "GREEN DOMINANCE · UNDER" : "MIXED / NO STRONG GREEN-BLUE AGREEMENT"}
      </div>
      <p className="intel-muted">Digit identities are tracked by number, not by rank colour. A Green/Blue ranking swap alone does not count as momentum.</p>
    </section>
    <div className="intel-section-title"><div><span>LIVE MARKET PULSE</span><h2>Recent Over/Under sequence</h2></div><small>Newest tick at right</small></div>
    <section className="intel-card intel-pulse-card">
      <div className="intel-pulse">{recentThreshold.slice(-40).map((side, i) => <div key={i} className={side === "O" ? "pulse-even" : "pulse-odd"}><span>{side}</span></div>)}</div>
      <div className="intel-pulse-legend"><span><i className="pulse-even-dot"/> OVER 4</span><span><i className="pulse-odd-dot"/> UNDER 5</span><small>{recentThreshold.length} recent ticks visible</small></div>
    </section>
    <div className="intel-section-title"><div><span>DECISION TRACE</span><h2>What the bot is doing</h2></div><small>Newest event first</small></div>
    <section className="intel-decision-layout !grid min-w-0 !grid-cols-1 gap-3 xl:!grid-cols-[minmax(220px,.8fr)_minmax(0,1.5fr)]">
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
