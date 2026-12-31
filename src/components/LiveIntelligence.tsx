import type { ImbalanceSnapshot } from "../core/imbalance";
import { getGreenBlueMomentum, getOverUnderMomentum } from "../core/digit-strategies";
import { getInitialParityLeader, hasAdaptiveParityReversal } from "../core/even-odd-intelligence";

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
  direction: string | null;
  streak: { side: string | null; count: number };
  entryCount: number;
  entryMode?: "AUTO" | "2" | "3" | "4";
  events: DecisionEvent[];
  values: number[];
  digitContract: string;
  contractSide: string;
  swiEnabled?: boolean;
};

const pct = (value?: number) => value === undefined ? "—" : value.toFixed(1) + "%";
type StrongDigit = { digit: number; side: string; previousShare: number; currentShare: number; changePp: number; trend: "GAINING" | "LOSING" | "STABLE" };
function getParityGreenBlue(values: number[]) {
  if (values.length < 100) {
    const empty: StrongDigit = { digit: 0, side: "—", previousShare: 0, currentShare: 0, changePp: 0, trend: "STABLE" };
    return { green: empty, blue: { ...empty }, status: "COLLECTING" };
  }
  const baseline = values.slice(-1000);
  const counts = Array(10).fill(0) as number[];
  baseline.forEach(digit => { counts[digit] += 1; });
  const ranked = counts.map((count, digit) => ({ count, digit })).sort((a, b) => b.count - a.count || a.digit - b.digit);
  const previous = values.slice(-100, -50);
  const current = values.slice(-50);
  const measure = (digit: number): StrongDigit => {
    const currentShare = current.filter(value => value === digit).length / 50 * 100;
    const previousShare = previous.filter(value => value === digit).length / 50 * 100;
    const changePp = currentShare - previousShare;
    return { digit, side: digit % 2 === 0 ? "EVEN" : "ODD", previousShare, currentShare, changePp,
      trend: changePp > 0 ? "GAINING" : changePp < 0 ? "LOSING" : "STABLE" };
  };
  const green = measure(ranked[0].digit);
  const blue = measure(ranked[1].digit);
  let status = "MIXED";
  if (green.trend === "GAINING" && blue.trend === "GAINING") status = green.side === blue.side ? (green.side === "EVEN" ? "STRONG_EVEN" : "STRONG_ODD") : "CONFLICT";
  else if (green.trend === "GAINING" && green.side !== blue.side) status = green.side === "EVEN" ? "GREEN_DOMINANT_EVEN" : "GREEN_DOMINANT_ODD";
  return { green, blue, status };
}

export default function LiveIntelligence({ market, feedStatus, running, paused, tickCount, windowSize, lastDigit, snapshot, direction, streak, entryCount, entryMode, events, values, digitContract, contractSide, swiEnabled = false }: Props) {
  const isOverUnder = digitContract === "Over / Under";
  const strategyLabel = isOverUnder ? "OVER / UNDER" : "EVEN / ODD";
  const firstLabel = isOverUnder ? "OVER 4" : "EVEN";
  const secondLabel = isOverUnder ? "UNDER 5" : "ODD";
  const stats = isOverUnder ? snapshot.overUnder : snapshot.evenOdd;
  const firstPercent = isOverUnder ? (snapshot.overUnder?.percentages.OVER_4 ?? 0) : (snapshot.evenOdd?.percentages.EVEN ?? 0);
  const secondPercent = isOverUnder ? (snapshot.overUnder?.percentages.UNDER_5 ?? 0) : (snapshot.evenOdd?.percentages.ODD ?? 0);
  const firstCount = isOverUnder ? snapshot.overUnder?.counts.OVER_4 : snapshot.evenOdd?.counts.EVEN;
  const secondCount = isOverUnder ? snapshot.overUnder?.counts.UNDER_5 : snapshot.evenOdd?.counts.ODD;
  const readiness = Math.min(100, tickCount / Math.max(1, windowSize) * 100);
  const currentStatus = events[0];
  const parityAutoSide = getInitialParityLeader(values);
  const overUnderAutoSide = snapshot.overUnder?.leader === "OVER_4" || snapshot.overUnder?.leader === "UNDER_5"
    ? snapshot.overUnder.leader : null;
  const parityAdaptiveSide = parityAutoSide && hasAdaptiveParityReversal(parityAutoSide, values)
    ? (parityAutoSide === "EVEN" ? "ODD" : "EVEN") : parityAutoSide;
  const overUnderAdaptiveSide = overUnderAutoSide && getOverUnderMomentum(values,
    overUnderAutoSide === "OVER_4" ? "UNDER_5" : "OVER_4")?.gaining
      ? (overUnderAutoSide === "OVER_4" ? "UNDER_5" : "OVER_4") : overUnderAutoSide;
  const autoSide = direction ?? (!swiEnabled && contractSide === "Both" ? (isOverUnder ? overUnderAdaptiveSide : parityAdaptiveSide) : null);
  const manualSide = contractSide === "Both" ? null :
    isOverUnder ? (contractSide === "Over 4" ? "OVER_4" : "UNDER_5") :
      (contractSide === "Even" ? "EVEN" : "ODD");
  const activeDirection = manualSide ?? autoSide;
  const displayDirection = activeDirection === "OVER_4" ? (swiEnabled ? "SWI · OVER 4" : "OVER 4") : activeDirection === "UNDER_5" ? (swiEnabled ? "SWI · UNDER 5" : "UNDER 5") :
    activeDirection === "EVEN" ? (swiEnabled ? "SWI · EVEN" : contractSide === "Both" ? "AUTO · EVEN" : "EVEN") :
      activeDirection === "ODD" ? (swiEnabled ? "SWI · ODD" : contractSide === "Both" ? "AUTO · ODD" : "ODD") : "WAITING";
  const windows = [200, 100, 50, 40, 30, 20].map(size => {
    const sample = values.slice(-size);
    const firstCount = sample.filter(value => isOverUnder ? value > 4 : value % 2 === 0).length;
    const firstShare = sample.length ? firstCount / sample.length * 100 : 0;
    const secondShare = 100 - firstShare;
    const leader = firstShare > 50 ? (isOverUnder ? "OVER_4" : "EVEN") : secondShare > 50 ? (isOverUnder ? "UNDER_5" : "ODD") : "BALANCED";
    return { size, firstShare, secondShare, leader, ready: sample.length === size };
  });
  const greenBlue = isOverUnder ? getGreenBlueMomentum(values) : getParityGreenBlue(values);
  const pulse = values.slice(-40).map(value => isOverUnder ? (value > 4 ? "O" : "U") : (value % 2 === 0 ? "E" : "O"));
  const gbStatus = greenBlue.status;
  const strongVerdict = isOverUnder
    ? gbStatus === "COLLECTING" ? "COLLECTING 100 TICKS" : gbStatus === "CONFLICT" ? "CONFLICT · GREEN AND BLUE FAVOUR DIFFERENT SIDES" :
      gbStatus === "STRONG_OVER" ? "STRONG OVER · BOTH DIGITS GAINING" : gbStatus === "STRONG_UNDER" ? "STRONG UNDER · BOTH DIGITS GAINING" :
      gbStatus === "GREEN_DOMINANT_OVER" ? "GREEN DOMINANCE · OVER" : gbStatus === "GREEN_DOMINANT_UNDER" ? "GREEN DOMINANCE · UNDER" : "MIXED / NO STRONG AGREEMENT"
    : gbStatus === "COLLECTING" ? "COLLECTING 100 TICKS" : gbStatus === "CONFLICT" ? "CONFLICT · GREEN AND BLUE FAVOUR DIFFERENT SIDES" :
      gbStatus === "STRONG_EVEN" ? "STRONG EVEN · BOTH DIGITS GAINING" : gbStatus === "STRONG_ODD" ? "STRONG ODD · BOTH DIGITS GAINING" :
      gbStatus === "GREEN_DOMINANT_EVEN" ? "GREEN DOMINANCE · EVEN" : gbStatus === "GREEN_DOMINANT_ODD" ? "GREEN DOMINANCE · ODD" : "MIXED / NO STRONG AGREEMENT";
  return <div className="intelligence-page flex min-w-0 w-full max-w-full flex-col gap-4 sm:gap-5">
    <div className="intel-hero">
      <div><div className="intel-eyebrow">TRICKER / DECISION ENGINE</div><h1>Live Intelligence</h1><p>Evidence and decisions for the strategy currently selected in Bot Builder.</p></div>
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
        <div className="intel-card-head"><span>{strategyLabel} BALANCE</span><b>{windowSize.toLocaleString()} TICK CONTEXT</b></div>
        <div className="intel-parity-values"><div><strong>{pct(firstPercent)}</strong><span>{firstLabel}</span></div><div className="intel-vs">VS</div><div><strong>{pct(secondPercent)}</strong><span>{secondLabel}</span></div></div>
        <div className="intel-split-track"><i style={{width: firstPercent + "%"}}/><i style={{width: secondPercent + "%"}}/></div>
        <div className="intel-muted">{stats ? firstCount + " " + firstLabel + " · " + secondCount + " " + secondLabel : "Waiting for complete sample"}</div>
      </section>
      <section className="intel-card intel-direction-card">
        <div className="intel-card-head"><span>ACTIVE DIRECTION</span><b>{contractSide === "Both" ? "AUTO" : "MANUAL"}</b></div>
        <div className={"intel-direction-value " + (activeDirection === "EVEN" || activeDirection === "OVER_4" ? "even" : activeDirection === "ODD" || activeDirection === "UNDER_5" ? "odd" : "waiting")}>{displayDirection}</div>
        <div className="intel-muted">{contractSide === "Both" ? "Auto direction within " + strategyLabel : "Bot Builder selected direction"}</div>
        <div className="intel-streak"><span>Opposite streak</span><strong>{streak.count} <small>/ {entryMode === "AUTO" ? "AUTO" : entryCount}</small></strong></div>
        <div className="intel-streak-track">{Array.from({length: entryCount}, (_, i) => <i key={i} className={i < streak.count ? "filled" : ""}/>)}</div>
      </section>
    </div>
    <div className="intel-section-title"><div><span>{strategyLabel} MOMENTUM</span><h2>{firstLabel} vs {secondLabel} evidence</h2></div><small>Live rolling calculations</small></div>
    <div className="intel-window-grid !grid min-w-0 !grid-cols-1 gap-3 sm:!grid-cols-2 xl:!grid-cols-3">{windows.map(window => <section className="intel-card intel-window-card min-w-0" key={window.size}><div className="intel-card-head"><span>{window.size}-TICK WINDOW</span><b>{window.ready ? "LIVE" : "COLLECTING"}</b></div><div className={"intel-window-values" + (window.ready ? " has-signal" : "")}>
        <strong className="even-text"><span className={"intel-window-signal even" + (window.leader === (isOverUnder ? "OVER_4" : "EVEN") ? " rising" : window.leader === (isOverUnder ? "UNDER_5" : "ODD") ? " falling" : " balanced")} aria-label={firstLabel + (window.leader === (isOverUnder ? "OVER_4" : "EVEN") ? " rising" : window.leader === (isOverUnder ? "UNDER_5" : "ODD") ? " falling" : " balanced")}>{window.leader === (isOverUnder ? "OVER_4" : "EVEN") ? "↗" : window.leader === (isOverUnder ? "UNDER_5" : "ODD") ? "↘" : "↔"}</span>{window.ready ? window.firstShare.toFixed(1) + "%" : "—"}</strong>
        <strong className="odd-text"><span className={"intel-window-signal odd" + (window.leader === (isOverUnder ? "UNDER_5" : "ODD") ? " rising" : window.leader === (isOverUnder ? "OVER_4" : "EVEN") ? " falling" : " balanced")} aria-label={secondLabel + (window.leader === (isOverUnder ? "UNDER_5" : "ODD") ? " rising" : window.leader === (isOverUnder ? "OVER_4" : "EVEN") ? " falling" : " balanced")}>{window.leader === (isOverUnder ? "UNDER_5" : "ODD") ? "↗" : window.leader === (isOverUnder ? "OVER_4" : "EVEN") ? "↘" : "↔"}</span>{window.ready ? window.secondShare.toFixed(1) + "%" : "—"}</strong>
      </div><div className="intel-window-bar"><i style={{width: window.firstShare + "%"}}/><i style={{width: window.secondShare + "%"}}/></div><div className="intel-window-foot"><span>{firstLabel}</span><span>{secondLabel}</span></div></section>)}</div>
    <div className="intel-section-title"><div><span>STRONG DIGIT TRACKING</span><h2>Green + Blue {isOverUnder ? "Over/Under" : "Even/Odd"} momentum</h2></div><small>Latest 50 vs preceding 50 ticks</small></div>
    <section className="intel-card intel-gb-card">
      <div className="intel-gb-grid">
        {(["green", "blue"] as const).map(key => {
          const item = greenBlue[key];
          const gaining = item.trend === "GAINING";
          const falling = item.trend === "LOSING";
          return <article className={"intel-gb-digit " + key} key={key}>
            <div className="intel-gb-head"><b>{key === "green" ? "GREEN · MOST FREQUENT" : "BLUE · SECOND MOST FREQUENT"}</b><strong>{greenBlue.status === "COLLECTING" ? "—" : item.digit}</strong></div>
            <div className="intel-gb-side">{item.side}</div>
            <div className={"intel-gb-trend " + (gaining ? "gaining" : falling ? "losing" : "stable")}>{gaining ? "↗ GAINING" : falling ? "↘ LOSING" : "↔ STABLE"}</div>
            <div className="intel-gb-change">{item.changePp > 0 ? "+" : ""}{item.changePp.toFixed(1)} pp</div>
            <small>{item.previousShare.toFixed(1)}% → {item.currentShare.toFixed(1)}%</small>
          </article>;
        })}
      </div>
      <div className={"intel-gb-verdict " + greenBlue.status.toLowerCase().replaceAll("_", "-")}>{strongVerdict}</div>
      <p className="intel-muted">Digit rank uses up to the latest 1,000 available ticks (this panel starts after 100 ticks); momentum compares the latest 50 ticks with the preceding 50. Side labels follow the selected strategy.</p>
    </section>
    <div className="intel-section-title"><div><span>LIVE MARKET PULSE</span><h2>Recent {strategyLabel} sequence</h2></div><small>Newest tick at right</small></div>
    <section className="intel-card intel-pulse-card">
      <div className="intel-pulse">{pulse.map((side, i) => <div key={i} className={(isOverUnder ? side === "O" : side === "E") ? "pulse-even" : "pulse-odd"}><span>{side}</span></div>)}</div>
      <div className="intel-pulse-legend"><span><i className="pulse-even-dot"/> {firstLabel}</span><span><i className="pulse-odd-dot"/> {secondLabel}</span><small>{pulse.length} recent ticks visible</small></div>
    </section>
    <div className="intel-section-title"><div><span>DECISION TRACE</span><h2>What the bot is doing</h2></div><small>Newest event first</small></div>
    <section className="intel-decision-layout !grid min-w-0 !grid-cols-1 gap-3 xl:!grid-cols-[minmax(220px,.8fr)_minmax(0,1.5fr)]">
      <div className="intel-card intel-current-decision">
        <div className="intel-card-head"><span>LATEST DECISION</span><b className={currentStatus ? "intel-status-" + currentStatus.status.toLowerCase() : ""}>{currentStatus?.status ?? "WAITING"}</b></div>
        <h3>{currentStatus?.title ?? "Waiting for a qualifying signal"}</h3>
        <p>{currentStatus?.detail ?? "Live decision events will show the selected strategy's direction, trigger progress, evidence and purchase outcomes."}</p>
        {currentStatus?.metrics?.length ? <div className="intel-metrics">{currentStatus.metrics.map((metric, i) => <span key={i}>{metric}</span>)}</div> : null}
      </div>
      <div className="intel-card intel-event-card">
        <div className="intel-card-head"><span>DECISION TIMELINE</span><b>{events.length} EVENTS</b></div>
        <div className="intel-event-list">{events.length ? events.slice(0, 12).map(event => <article key={event.id} className="intel-event-row"><i className={"intel-event-dot " + event.status.toLowerCase()}/><div><div className="intel-event-title">{event.title}<time>{new Date(event.time).toLocaleTimeString()}</time></div><p>{event.detail}</p></div><b className={"intel-event-tag " + event.status.toLowerCase()}>{event.status}</b></article>) : <div className="intel-empty"><div className="intel-empty-icon">◎</div><strong>No decisions recorded yet</strong><span>Start a run and the bot's analysis will appear here.</span></div>}</div>
      </div>
    </section>
    <div className="intel-footnote">Automatic Even/Odd entries require the selected side to be at least 40% and Over/Under entries at least 42% in the 1,000-tick baseline and every 200/100/50/40/30/20-tick window; one unavailable or failing window blocks the purchase. This panel shows market context; Matches/Differs quote selection is reported in the decision trace. Statistical estimates are evidence, not guarantees.</div>
  </div>;
}
