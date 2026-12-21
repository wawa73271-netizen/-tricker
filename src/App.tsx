import { useEffect, useRef, useState } from "react";
import { extractFinalDigit, TickWindow, type ImbalanceSnapshot } from "./core/imbalance";
import { DerivTickClient, type FeedStatus } from "./core/deriv-feed";
import {
  MinuteCandle, TouchCounter, TransitionTracker,
  type CandleState, type PairTransition,
} from "./core/observation";
import { parseHistoricalCsv, replayHistoricalTicks, type ReplayResult } from "./core/replay";

const MARKETS = [
  { label: "Volatility 10 Index", symbol: "R_10" },
  { label: "Volatility 25 Index", symbol: "R_25" },
  { label: "Volatility 50 Index", symbol: "R_50" },
  { label: "Volatility 75 Index", symbol: "R_75" },
  { label: "Volatility 100 Index", symbol: "R_100" },
];

type Runtime = {
  window: TickWindow;
  parity: TransitionTracker<"EVEN" | "ODD">;
  threshold: TransitionTracker<"OVER_4" | "UNDER_5">;
  candle: MinuteCandle;
  parityTouches: TouchCounter;
  thresholdTouches: TouchCounter;
};
type JournalEntry = {
  time: string; market: string; parity: string; threshold: string;
  candle: string; parityTouches: number; thresholdTouches: number; notes: string;
};

function createRuntime(): Runtime {
  return {
    window: new TickWindow(),
    parity: new TransitionTracker<"EVEN" | "ODD">(),
    threshold: new TransitionTracker<"OVER_4" | "UNDER_5">(),
    candle: new MinuteCandle(),
    parityTouches: new TouchCounter(),
    thresholdTouches: new TouchCounter(),
  };
}
function App() {
  const [activeTab, setActiveTab] = useState<"builder" | "analyzer">("builder");
  const [market, setMarket] = useState("R_50");
  const [appId, setAppId] = useState(import.meta.env.VITE_DERIV_APP_ID ?? "");
  const [feedStatus, setFeedStatus] = useState<FeedStatus>("DISCONNECTED");
  const [feedMessage, setFeedMessage] = useState("");
  const [paused, setPaused] = useState(false);
  const pausedRef = useRef(false);
  const [tickCount, setTickCount] = useState(0);
  const [lastDigit, setLastDigit] = useState<number | null>(null);
  const [digitCounts, setDigitCounts] = useState<number[]>(Array(10).fill(0));
  const [snapshot, setSnapshot] = useState<ImbalanceSnapshot>(() => new TickWindow().snapshot());
  const [parityTransition, setParityTransition] = useState<PairTransition<"EVEN" | "ODD"> | null>(null);
  const [thresholdTransition, setThresholdTransition] = useState<PairTransition<"OVER_4" | "UNDER_5"> | null>(null);
  const [candle, setCandle] = useState<CandleState | null>(null);
  const [touchCounts, setTouchCounts] = useState({ parity: 0, threshold: 0 });
  const [journal, setJournal] = useState<JournalEntry[]>([]);
  const [journalNote, setJournalNote] = useState("");
  const [replayResult, setReplayResult] = useState<ReplayResult | null>(null);
  const [replayMessage, setReplayMessage] = useState("");
  const clientRef = useRef<DerivTickClient | null>(null);
  const runtimesRef = useRef(new Map<string, Runtime>());

  const runtimeFor = (symbol: string) => {
    let runtime = runtimesRef.current.get(symbol);
    if (!runtime) {
      runtime = createRuntime();
      runtimesRef.current.set(symbol, runtime);
    }
    return runtime;
  };
  useEffect(() => () => clientRef.current?.disconnect(), []);

  const selectedMarket = MARKETS.find((item) => item.symbol === market) ?? MARKETS[2];
  const disconnectFeed = () => {
    clientRef.current?.disconnect();
    clientRef.current = null;
  };
  const showRuntime = (runtime: Runtime) => {
    const next = runtime.window.snapshot();
    setSnapshot(next);
    setTickCount(runtime.window.size);
    const digitTotals = Array(10).fill(0) as number[];
    runtime.window.values.forEach((digit) => { digitTotals[digit] += 1; });
    setDigitCounts(digitTotals);
    setParityTransition(next.evenOdd ? runtime.parity.update(next.evenOdd) : null);
    setThresholdTransition(next.overUnder ? runtime.threshold.update(next.overUnder) : null);
    setCandle(runtime.candle.snapshot());
    setTouchCounts({ parity: runtime.parityTouches.count, threshold: runtime.thresholdTouches.count });
  };
  const connectFeed = () => {
    pausedRef.current = false;
    setPaused(false);
    if (!appId.trim()) {
      setFeedStatus("ERROR");
      setFeedMessage("Enter your Deriv application ID first.");
      return;
    }
    disconnectFeed();
    const runtime = runtimeFor(market);
    showRuntime(runtime);
    const client = new DerivTickClient(appId.trim(), market, (tick) => {
      try {
        if (pausedRef.current) return;
        const digit = extractFinalDigit(tick.quote);
        runtime.window.pushDigit(digit);
        runtime.candle.update(Number(tick.quote), tick.epoch);
        setLastDigit(digit);
        showRuntime(runtime);
      } catch (error) {
        setFeedMessage(error instanceof Error ? error.message : "Invalid tick quote.");
      }
    }, (status, message) => {
      setFeedStatus(status);
      setFeedMessage(message ?? "");
    });
    clientRef.current = client;
    client.connect();
  };
  const pauseFeed = () => { pausedRef.current = true; setPaused(true); };
  const resumeFeed = () => { pausedRef.current = false; setPaused(false); };
  const stopFeed = () => { pausedRef.current = false; setPaused(false); disconnectFeed(); };
  const changeMarket = (symbol: string) => {
    disconnectFeed();
    setMarket(symbol);
    setLastDigit(null);
    showRuntime(runtimeFor(symbol));
  };
  const recordTouch = (pair: "parity" | "threshold") => {
    const runtime = runtimeFor(market);
    if (pair === "parity") runtime.parityTouches.recordTouch();
    else runtime.thresholdTouches.recordTouch();
    setTouchCounts({ parity: runtime.parityTouches.count, threshold: runtime.thresholdTouches.count });
  };
  const resetTouches = (pair: "parity" | "threshold") => {
    const runtime = runtimeFor(market);
    if (pair === "parity") runtime.parityTouches.reset();
    else runtime.thresholdTouches.reset();
    setTouchCounts({ parity: runtime.parityTouches.count, threshold: runtime.thresholdTouches.count });
  };
  const recordJournal = () => {
    const entry: JournalEntry = {
      time: new Date().toISOString(), market: selectedMarket.label,
      parity: parityTransition ? formatPair(parityTransition.current.percentages) : "Waiting for 1,000 ticks",
      threshold: thresholdTransition ? formatPair(thresholdTransition.current.percentages) : "Waiting for 1,000 ticks",
      candle: candle?.direction ?? "Waiting",
      parityTouches: touchCounts.parity, thresholdTouches: touchCounts.threshold, notes: journalNote.trim(),
    };
    setJournal((items) => [entry, ...items].slice(0, 500));
    setJournalNote("");
  };
  const loadHistoricalFile = async (file?: File) => {
    if (!file) return;
    try {
      const parsed = parseHistoricalCsv(await file.text());
      const result = replayHistoricalTicks(parsed);
      setReplayResult(result);
      setReplayMessage("Loaded " + result.totalTicks.toLocaleString() + " ticks. The first 999 are warm-up only; no partial-window percentages are used.");
    } catch (error) {
      setReplayResult(null);
      setReplayMessage(error instanceof Error ? error.message : "Could not read historical CSV.");
    }
  };
  const exportReplay = () => {
    if (!replayResult) return;
    const header = ["tick_index","epoch","quote","digit","even_pct","odd_pct","over4_pct","under5_pct","even_odd_gap_pp","over_under_gap_pp","candle"];
    const rows = replayResult.rows.map((row) => [row.index,row.epoch,row.quote,row.digit,row.evenPercent,row.oddPercent,row.over4Percent,row.under5Percent,row.evenOddGapPp,row.overUnderGapPp,row.candle.direction]);
    const csv = [header, ...rows].map((row) => row.map((cell) => '"' + String(cell).replaceAll('"', '""') + '"' ).join(",")).join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const anchor = document.createElement("a"); anchor.href = url; anchor.download = "tricker-historical-replay.csv"; anchor.click(); URL.revokeObjectURL(url);
  };
  const exportJournal = () => {
    const header = ["time","market","even_odd_percent","over4_under5_percent","candle","parity_touches","over_under_touches","notes"];
    const rows = journal.map((item) => [item.time,item.market,item.parity,item.threshold,item.candle,item.parityTouches,item.thresholdTouches,item.notes]);
    const csv = [header, ...rows].map((row) => row.map((cell) => '"' + String(cell).replaceAll('"', '""') + '"').join(",")).join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.href = url; anchor.download = "tricker-observation-journal.csv"; anchor.click();
    URL.revokeObjectURL(url);
  };

  const ready = snapshot.ready;
  const parity = snapshot.evenOdd;
  const threshold = snapshot.overUnder;

  return (
    <div className="app-layout"><main className="shell workspace-main">
      <header className="topbar">
        <div className="brand"><span className="brand-mark">T</span><div><strong>TRICKER</strong><small>MAZIWA TRADERS · EXTREME DIGIT IMBALANCE</small></div></div>
        <span className="status"><i /> {feedStatus.replace("_", " ")}</span>
      </header>
      <nav className="main-tabs" aria-label="Main sections"><button className={activeTab === "builder" ? "selected" : ""} onClick={() => setActiveTab("builder")}>Bot Builder</button><button className={activeTab === "analyzer" ? "selected" : ""} onClick={() => setActiveTab("analyzer")}>Tool Analyzer</button></nav>
      {activeTab === "builder" ? <BotBuilder market={market} onMarketChange={changeMarket} /> : <>

      <section className="intro">
        <div><p className="eyebrow">STANDALONE MARKET INTELLIGENCE</p><h1>Read the imbalance.<br/><em>Measure the transition.</em></h1><p className="muted">A 1,000-consecutive-tick framework for Even/Odd and Over 4/Under 5.</p></div>
      </section>

      <section className="toolbar panel">
        <label>ONE MARKET AT A TIME<select value={market} onChange={(e) => changeMarket(e.target.value)}>{MARKETS.map((item) => <option key={item.symbol} value={item.symbol}>{item.label}</option>)}</select></label>
        <label>DERIV APP ID<input value={appId} onChange={(e) => setAppId(e.target.value)} placeholder="Enter public app ID" /></label>
        <div className="sample"><span>ROLLING SAMPLE · LAST DIGIT {lastDigit ?? "—"}</span><strong>{tickCount.toLocaleString()} <small>/ 1,000 consecutive ticks</small></strong><div className="progress"><i style={{width: (tickCount / 10) + "%"}} /></div></div>
        {feedStatus === "CONNECTED" || feedStatus === "RECONNECTING"
          ? <button className="primary active" onClick={disconnectFeed}>Disconnect</button>
          : <button className="primary active" onClick={connectFeed}>Connect Deriv feed</button>}
      </section>

      <section className="panel digit-frequency">
        <div className="panel-heading"><div><span className="eyebrow">LAST 1,000 TICKS</span><h2>Digit frequency</h2></div><span className="tag">{tickCount.toLocaleString()} / 1,000</span></div>
        <div className="digit-row">{digitCounts.map((count,digit)=><div className="digit-item" key={digit}><span className={"digit-circle " + (lastDigit===digit?"current-digit":"")}>{digit}</span><b>{count}</b><small>{tickCount ? (count/tickCount*100).toFixed(1) : "0.0"}%</small><div className="digit-bar"><i style={{height:(count/Math.max(1,...digitCounts)*100)+"%"}} /></div></div>)}</div>
      </section>
      <section className="grid">
        <article className="panel metric">
          <div className="panel-heading"><div><span className="eyebrow">PARITY DISTRIBUTION</span><h2>Even / Odd</h2></div><span className="tag">LATEST 1,000</span></div>
          <div className="empty-state">{ready && parity ? <><div className="live-pair">{parity.percentages.EVEN.toFixed(1)}% : {parity.percentages.ODD.toFixed(1)}%</div><strong>{parity.leader === "BALANCED" ? "50/50 balance" : parity.leader + " leading"}</strong><p>Gap {parity.gapPp.toFixed(1)} pp · {parity.counts.EVEN} even / {parity.counts.ODD} odd</p></> : <><div className="empty-number">{tickCount} / 1,000</div><strong>Collecting consecutive ticks</strong><p>Percentages appear only when the complete rolling sample is available.</p></>}</div>
          <div className="legend"><span><i className="even"/> EVEN · 0,2,4,6,8</span><span><i className="odd"/> ODD · 1,3,5,7,9</span></div>
        </article>
        <article className="panel metric">
          <div className="panel-heading"><div><span className="eyebrow">THRESHOLD DISTRIBUTION</span><h2>Over 4 / Under 5</h2></div><span className="tag">SAME 1,000</span></div>
          <div className="empty-state">{ready && threshold ? <><div className="live-pair">{threshold.percentages.OVER_4.toFixed(1)}% : {threshold.percentages.UNDER_5.toFixed(1)}%</div><strong>{threshold.leader === "BALANCED" ? "50/50 balance" : threshold.leader.replace("_", " ") + " leading"}</strong><p>Gap {threshold.gapPp.toFixed(1)} pp · {threshold.counts.OVER_4} over 4 / {threshold.counts.UNDER_5} under 5</p></> : <><div className="empty-number">{tickCount} / 1,000</div><strong>Collecting consecutive ticks</strong><p>Over 4 = digits 5–9; Under 5 = digits 0–4.</p></>}</div>
          <div className="legend"><span><i className="over"/> OVER 4 · 5–9</span><span><i className="under"/> UNDER 5 · 0–4</span></div>
        </article>
      </section>

      <section className="grid lower">
        <article className="panel">
          <span className="eyebrow">PERCENTAGE TRANSITION</span><h2>Balance, narrowing & crossover</h2>
          <TransitionLine label="Even / Odd" transition={parityTransition} first="EVEN" second="ODD"/>
          <TransitionLine label="Over 4 / Under 5" transition={thresholdTransition} first="OVER_4" second="UNDER_5"/>
          <div className="notice">{feedMessage || (ready ? "Read percentage changes together with candle behaviour and touch counts. Balance is an observation point, not an entry." : "Waiting for 1,000 consecutive ticks. No partial-sample percentage signals are displayed.")}</div>
          <p className="muted small">The change shown is the percentage-point movement since the previous live tick update. A crossover is recorded when the leading side changes.</p>
        </article>
        <article className="panel">
          <span className="eyebrow">FORMING ONE-MINUTE CANDLE</span><h2>Price movement</h2>
          {candle ? <><div className="candle-direction">{candle.direction}</div><p className="muted small">O {candle.open} · H {candle.high} · L {candle.low} · C {candle.close}</p></> : <p className="muted">Waiting for live ticks to build the current candle.</p>}
          <p className="notice">Candle direction is displayed as a separate observation. It does not automatically prove support for Even/Odd or Over 4/Under 5; assess whether it agrees with the percentage leader, moves against it, or gives a mixed message.</p>
          <div className="check-row"><span>☑ Same market only</span><span>☑ Same 1,000-tick sample</span><span>☑ No candle-speed-only signal</span></div>
        </article>
      </section>

      <section className="grid lower">
        <TouchPanel title="Even / Odd lower-side touches" count={touchCounts.parity} onTouch={() => recordTouch("parity")} onReset={() => resetTouches("parity")}/>
        <TouchPanel title="Over 4 / Under 5 lower-side touches" count={touchCounts.threshold} onTouch={() => recordTouch("threshold")} onReset={() => resetTouches("threshold")}/>
      </section>
      <p className="muted small touch-explain">Record one touch only when the lower-percentage side/level visibly meets your consistently applied platform criterion. The guide does not define a machine-readable price/level event, so these counters are manual. Start a fresh count for each new observation sequence. 0–3 = continuation watch; 4–6 = caution and wait for confirmation; 7+ = stand aside and reassess, never an automatic reversal entry.</p>

      <section className="panel replay">
        <div className="panel-heading"><div><span className="eyebrow">HISTORICAL REPLAY · RESEARCH ONLY</span><h2>Test recorded ticks against the same 1,000-tick rule</h2></div>{replayResult && <button className="secondary" onClick={exportReplay}>Export replay CSV</button>}</div>
        <p className="muted small">Upload a CSV with headers epoch,quote (or time/price). Keep original tick order and decimal quote text. Replay does not invent trade entries or profits.</p>
        <label className="upload-label">CHOOSE HISTORICAL TICK CSV<input type="file" accept=".csv,text/csv" onChange={(event) => loadHistoricalFile(event.target.files?.[0])}/></label>
        {replayMessage && <div className="notice">{replayMessage}</div>}
        {replayResult && <><div className="replay-stats"><div><b>{replayResult.totalTicks.toLocaleString()}</b><small>Total ticks</small></div><div><b>{replayResult.usableTicks.toLocaleString()}</b><small>Full-window observations</small></div><div><b>{replayResult.ignoredWarmupTicks.toLocaleString()}</b><small>Warm-up ticks</small></div><div><b>{replayResult.rows.filter((row) => row.evenOddGapPp === 0).length.toLocaleString()}</b><small>Exact parity balances</small></div></div>
        <div className="replay-table-wrap"><table className="replay-table"><thead><tr><th>Tick</th><th>Even / Odd</th><th>Over 4 / Under 5</th><th>Gaps (pp)</th><th>Candle</th></tr></thead><tbody>{replayResult.rows.slice(-12).reverse().map((row) => <tr key={row.index}><td>{row.index}</td><td>{row.evenPercent.toFixed(1)} / {row.oddPercent.toFixed(1)}%</td><td>{row.over4Percent.toFixed(1)} / {row.under5Percent.toFixed(1)}%</td><td>{row.evenOddGapPp.toFixed(1)} / {row.overUnderGapPp.toFixed(1)}</td><td>{row.candle.direction}</td></tr>)}</tbody></table></div></>}
      </section>
      <section className="panel journal">
        <div className="panel-heading"><div><span className="eyebrow">OBSERVATION JOURNAL</span><h2>Record both confirming and unsuccessful observations</h2></div><button className="secondary" onClick={exportJournal} disabled={!journal.length}>Export CSV</button></div>
        <label className="journal-label">Notes for this observation<input value={journalNote} onChange={(e) => setJournalNote(e.target.value)} placeholder="What did the candle and percentage movement show?" /></label>
        <button className="primary active" onClick={recordJournal}>Record current observation</button>
        {journal.length ? <div className="journal-list">{journal.slice(0,8).map((item,index)=><div className="journal-item" key={item.time+index}><b>{new Date(item.time).toLocaleString()}</b><span>{item.market} · E/O {item.parity} · O4/U5 {item.threshold}</span><small>Candle {item.candle} · Touches {item.parityTouches}/{item.thresholdTouches} · {item.notes || "No note"}</small></div>)}</div> : <p className="muted small">No observations recorded yet. Record clear, unclear, successful and unsuccessful cases—not only examples that appear to confirm the rule.</p>}
      </section>

      <footer><span>TRICKER · {selectedMarket.label} · ONE MARKET AT A TIME</span><span>OBSERVATION / JOURNAL ONLY · NO LIVE PURCHASES</span></footer>
      </>}
    </main>
    <TradingSidebar feedStatus={feedStatus} paused={paused} onRun={connectFeed} onPause={pauseFeed} onResume={resumeFeed} onStop={stopFeed} journal={journal} onReset={() => setJournal([])} />
    </div>
  );
}

function BotBuilder({market,onMarketChange}:{market:string;onMarketChange:(value:string)=>void}) {
  const [section,setSection] = useState("Trade parameters");
  return <section className="builder-workspace">
    <aside className="builder-blocks"><button className="quick-strategy">Quick strategy</button><h3>Blocks menu</h3><input placeholder="Search" aria-label="Search blocks" />
      {["Trade parameters","Purchase conditions","Sell conditions (optional)","Restart trading conditions","Analysis","Utility"].map(item=><button key={item} className={section===item?"block-group active":"block-group"} onClick={()=>setSection(item)}>{item}</button>)}
    </aside>
    <div className="builder-canvas"><div className="builder-tools">↻　▱　↶　↷　＋　−</div>
      <article className="builder-card"><h3>1. Trade parameters</h3><label>Market <select value={market} onChange={e=>onMarketChange(e.target.value)}>{MARKETS.map(item=><option key={item.symbol} value={item.symbol}>{item.label}</option>)}</select></label><label>Trade type <select defaultValue="Digits"><option>Digits</option><option>Rise / Fall</option></select> <select defaultValue="Even / Odd"><option>Even / Odd</option><option>Over / Under</option></select></label><label>Contract type <select defaultValue="Both"><option>Both</option><option>Even</option><option>Odd</option></select></label><label>Sample size <select defaultValue="1,000 ticks"><option>1,000 ticks</option></select></label><h4>Run once at start</h4><div className="builder-empty-slot">Add your starting market checks here.</div><h4>Trade options</h4><div className="builder-empty-slot">Add your trading rules and limits here.</div></article>
      <article className="builder-card"><h3>2. Purchase conditions</h3><p>Choose when the strategy can enter a trade.</p><div className="builder-empty-slot">No purchase conditions added.</div></article>
      <article className="builder-card"><h3>3. Sell conditions</h3><p>Choose when an open trade should close.</p><div className="builder-empty-slot">No sell conditions added.</div></article>
      <article className="builder-card"><h3>4. Restart conditions</h3><p>Choose what happens after a trade result.</p><div className="builder-empty-slot">No restart conditions added.</div></article>
    </div></section>;
}
function formatPair<T extends string>(percentages: Record<T, number>) {
  const keys = Object.keys(percentages) as T[];
  return keys.map((key) => percentages[key].toFixed(1) + "%").join(" / ");
}
function TransitionLine<T extends string>({label,transition,first,second}:{label:string;transition:PairTransition<T>|null;first:T;second:T}) {
  if (!transition) return <div className="transition-row"><b>{label}</b><span>Waiting for 1,000 ticks</span></div>;
  const delta = transition.deltaPp;
  const movement = delta ? first + " " + signed(delta[first]) + " pp · " + second + " " + signed(delta[second]) + " pp" : "Baseline captured";
  const flags = [transition.balanceObserved ? "50/50 balance" : "", transition.gapNarrowing ? "gap narrowing" : "", transition.lowerSideGaining ? "lower side gaining" : "", transition.leaderChanged ? "LEADER CROSSED" : ""].filter(Boolean);
  return <div className="transition-row"><b>{label}</b><span>{movement}</span><small>{flags.join(" · ") || "No transition flag"}</small></div>;
}
function signed(value:number) { return (value > 0 ? "+" : "") + value.toFixed(2); }
function TouchPanel({title,count,onTouch,onReset}:{title:string;count:number;onTouch:()=>void;onReset:()=>void}) {
  const band = count <= 3 ? "0–3 · CONTINUATION WATCH" : count <= 6 ? "4–6 · CAUTION" : "7+ · STAND ASIDE / REASSESS";
  return <article className="panel"><span className="eyebrow">MANUAL TOUCH COUNTER</span><h2>{title}</h2><div className="touch-count">{count}</div><b className="touch-band">{band}</b><p className="muted small">Count clear lower-percentage-side touches using one consistent visual criterion.</p><div className="button-row"><button className="primary active" onClick={onTouch}>+ Record touch</button><button className="secondary" onClick={onReset}>Reset sequence</button></div></article>;
}
export default App;


type SidebarProps = {
  feedStatus: FeedStatus; paused: boolean; onRun: () => void; onPause: () => void;
  onResume: () => void; onStop: () => void; journal: JournalEntry[]; onReset: () => void;
};
function TradingSidebar({feedStatus,paused,onRun,onPause,onResume,onStop,journal,onReset}:SidebarProps) {
  const [tab,setTab] = useState<"summary"|"transactions"|"journal">("summary");
  const active = feedStatus === "CONNECTED" || feedStatus === "CONNECTING" || feedStatus === "RECONNECTING";
  return <aside className="trade-sidebar">
    <div className="sidebar-controls">
      <button className="sidebar-run" onClick={onRun} disabled={active}><span>▶</span> Run</button>
      <div className="execution-setting"><small>Execution</small><b>FAST</b><span className="execution-switch" title="Live trading will be enabled in a later release"><i/></span></div>
    </div>
    <div className="sidebar-tabs">
      <button className={tab==="summary"?"selected":""} onClick={()=>setTab("summary")}>Summary</button>
      <button className={tab==="transactions"?"selected":""} onClick={()=>setTab("transactions")}>Transactions</button>
      <button className={tab==="journal"?"selected":""} onClick={()=>setTab("journal")}>Journal</button>
    </div>
    {tab==="summary" && <div className="sidebar-summary">
      <div className="sidebar-empty"><strong>{paused ? "Analysis paused" : active ? "Market analysis is running" : "When you're ready, hit Run."}</strong><p>{paused ? "Live ticks are being received but not added to the analysis." : active ? "You can follow the market analysis in the main screen." : "You'll be able to follow your activity here."}</p></div>
      <div className="sidebar-stats">
        <div><b>Total stake</b><span>0.00 USD</span></div><div><b>Total payout</b><span>0.00 USD</span></div><div><b>No. of runs</b><span>0</span></div>
        <div><b>Contracts lost</b><span>0</span></div><div><b>Contracts won</b><span>0</span></div><div><b>Total profit/loss</b><span>0.00 USD</span></div>
      </div>
      <p className="sidebar-note">Analysis only · No live purchases yet</p>
    </div>}
    {tab==="transactions" && <div className="sidebar-tab-content"><strong>No transactions yet</strong><p>When live trading is available, your trades will appear here.</p></div>}
    {tab==="journal" && <div className="sidebar-tab-content sidebar-journal">{journal.length ? journal.slice(0,12).map((entry,index)=><div className="sidebar-journal-item" key={entry.time+index}><b>{new Date(entry.time).toLocaleString()}</b><span>{entry.market}</span><small>Even/Odd: {entry.parity}</small></div>) : <><strong>No journal entries yet</strong><p>Your saved observations will appear here.</p></>}</div>}
    <div className="sidebar-bottom">
      {active && (paused ? <button className="sidebar-pause" onClick={onResume}>▶ Resume</button> : <button className="sidebar-pause" onClick={onPause}>Ⅱ Pause</button>)}
      <button className="sidebar-stop" onClick={onStop} disabled={!active}>■ Stop</button>
      <button className="sidebar-reset" onClick={onReset}>Reset</button>
      <small>{feedStatus.replace("_"," ")}</small>
    </div>
  </aside>;
}
