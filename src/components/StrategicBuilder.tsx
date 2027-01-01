import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { supabase, supabaseReady } from "../lib/supabase";

type ResearchRow = {
  trigger_count: 2 | 3 | 4;
  direction: "EVEN" | "ODD";
  observed_at: string;
  feature_snapshot: { windows?: Record<string, { selected_pct: number | null; opposite_pct: number | null; rate_pp_per_tick: number | null; sample_size: number }>; baseline_1000?: { selected_pct: number | null; opposite_pct: number | null; rate_pp_per_tick: number | null; sample_size: number } } | null;
  simulated_outcome: "WIN" | "LOSS" | null;
  bot_signal_detected: boolean;
  reason_code: string | null;
  purchase_count: number;
  actual_wins: number;
  actual_losses: number;
  actual_net_by_currency: Record<string, number>;
};
const WINDOWS = [5, 10, 15, 20, 30, 40, 50, 100, 200, 500] as const;
const pct = (n: number) => n.toFixed(1) + "%";
const num = (n: number) => n.toLocaleString();
function wilson(successes: number, total: number) {
  if (!total) return null;
  const z = 1.96, p = successes / total, d = 1 + z*z/total;
  const center = (p + z*z/(2*total))/d;
  const margin = z*Math.sqrt((p*(1-p)+z*z/(4*total))/total)/d;
  return [Math.max(0, center-margin)*100, Math.min(1, center+margin)*100] as const;
}
function RangeSummary({ rows, windowSize }: { rows: ResearchRow[]; windowSize: number }) {
  const resolved = rows.map(r => ({ outcome: r.simulated_outcome, value: r.feature_snapshot?.windows?.[String(windowSize)]?.selected_pct }))
    .filter((r): r is { outcome: "WIN" | "LOSS"; value: number } => (r.outcome === "WIN" || r.outcome === "LOSS") && typeof r.value === "number")
    .sort((a,b) => a.value-b.value);
  const wins = resolved.filter(r => r.outcome === "WIN").map(r=>r.value);
  const losses = resolved.filter(r => r.outcome === "LOSS").map(r=>r.value);
  const meanMomentum = (outcome: "WIN" | "LOSS") => { const list=rows.filter(r=>r.simulated_outcome===outcome).map(r=>r.feature_snapshot?.windows?.[String(windowSize)]?.rate_pp_per_tick).filter((v):v is number=>typeof v==="number"); return list.length ? (list.reduce((a,b)=>a+b,0)/list.length) : null; };
  const range = (list:number[]) => list.length ? pct(Math.min(...list)) + " – " + pct(Math.max(...list)) : "—";
  const groups = Array.from({length: Math.min(4, resolved.length)}, (_,i) => {
    const start = Math.floor(i*resolved.length/Math.min(4,resolved.length));
    const end = Math.floor((i+1)*resolved.length/Math.min(4,resolved.length));
    const items = resolved.slice(start,end);
    const winCount = items.filter(r=>r.outcome==="WIN").length;
    return { low: items[0].value, high: items[items.length-1].value, count: items.length, wins: winCount, losses: items.length-winCount };
  });
  return <div className="rounded-xl border border-white/10 bg-slate-950/40 p-3"><div className="text-xs text-slate-400">{windowSize}-TICK SELECTED-SIDE SHARE</div><div className="mt-2 grid grid-cols-2 gap-2 text-sm"><div><div className="text-emerald-300">Hypothetical wins</div><b>{range(wins)}</b><small className="block text-slate-500">{num(wins.length)} samples</small></div><div><div className="text-rose-300">Hypothetical losses</div><b>{range(losses)}</b><small className="block text-slate-500">{num(losses.length)} samples</small></div></div><div className="mt-3 text-xs text-slate-400">Average selected-side momentum per tick: <b>{meanMomentum("WIN")===null?"—":meanMomentum("WIN")!.toFixed(4)+" pp"}</b> on wins · <b>{meanMomentum("LOSS")===null?"—":meanMomentum("LOSS")!.toFixed(4)+" pp"}</b> on losses</div><div className="mt-3 border-t border-white/10 pt-2"><div className="mb-2 text-xs text-slate-400">OCCURRENCE BY OBSERVED PERCENTAGE RANGE · QUARTILES</div>{groups.length ? groups.map((g,i)=><div key={i} className="flex items-center justify-between gap-2 py-1 text-xs"><span>{pct(g.low)}–{pct(g.high)} <span className="text-slate-500">({num(g.count)})</span></span><span><b className="text-emerald-300">{g.wins} W</b> / <b className="text-rose-300">{g.losses} L</b></span></div>) : <div className="text-xs text-slate-500">No resolved outcomes yet.</div>}</div></div>;
}
export default function StrategicBuilder() {
  const [rows, setRows] = useState<ResearchRow[]>([]);
  const [selected, setSelected] = useState<2|3|4>(2);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [loadedAt, setLoadedAt] = useState<string|null>(null);
  const [entryOutcomeFilter, setEntryOutcomeFilter] = useState<"ALL"|"WIN"|"LOSS"|"PENDING">("ALL");
  const [entryDirectionFilter, setEntryDirectionFilter] = useState<"ALL"|"EVEN"|"ODD">("ALL");
  const [entryPurchaseFilter, setEntryPurchaseFilter] = useState<"ALL"|"PURCHASED"|"NOT_PURCHASED">("ALL");
  const [expandedEntry, setExpandedEntry] = useState<string|null>(null);
  const load = useCallback(async () => {
    if (!supabaseReady || !supabase) { setError("Research database is not connected."); setLoading(false); return; }
    setLoading(true); setError(""); setRows([]);
    const pageSize = 250;
    const maximumRows = 5000;
    let offset = 0;
    let collected: ResearchRow[] = [];
    try {
      while (offset < maximumRows) {
        const { data, error: queryError } = await supabase.rpc("get_shared_even_odd_research", {
          p_offset: offset,
          p_limit: pageSize,
        });
        if (queryError) throw queryError;
        const page = (data ?? []) as ResearchRow[];
        collected = collected.concat(page);
        setRows([...collected]);
        offset += page.length;
        if (page.length < pageSize) break;
      }
      setLoadedAt(new Date().toISOString());
    } catch (queryError) {
      setError("Could not load all shared research. " + (queryError instanceof Error ? queryError.message : String(queryError)));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const scoped = useMemo(() => rows.filter(r => r.trigger_count === selected), [rows, selected]);
  const stats = useMemo(() => {
    const opportunities = scoped.length;
    const hypotheticalWins = scoped.filter(r=>r.simulated_outcome==="WIN").length;
    const hypotheticalLosses = scoped.filter(r=>r.simulated_outcome==="LOSS").length;
    const decided = hypotheticalWins+hypotheticalLosses;
    const actualWins = scoped.reduce((s,r)=>s+Number(r.actual_wins||0),0);
    const actualLosses = scoped.reduce((s,r)=>s+Number(r.actual_losses||0),0);
    const purchases = scoped.reduce((s,r)=>s+Number(r.purchase_count||0),0);
    const netByCurrency: Record<string, number> = {};
    scoped.forEach(r => Object.entries(r.actual_net_by_currency || {}).forEach(([currency, amount]) => { netByCurrency[currency] = (netByCurrency[currency] || 0) + Number(amount || 0); }));
    const actualResolved = actualWins + actualLosses;
    const actualWinRate = actualResolved ? actualWins / actualResolved * 100 : null;
    return {opportunities,hypotheticalWins,hypotheticalLosses,decided,actualWins,actualLosses,purchases,netByCurrency,actualResolved,actualWinRate};
  }, [scoped]);
  const individualEntries = useMemo(() => scoped.filter(r =>
    (entryOutcomeFilter === "ALL" || (entryOutcomeFilter === "PENDING" ? !r.simulated_outcome : r.simulated_outcome === entryOutcomeFilter)) &&
    (entryDirectionFilter === "ALL" || r.direction === entryDirectionFilter) &&
    (entryPurchaseFilter === "ALL" || (entryPurchaseFilter === "PURCHASED" ? r.purchase_count > 0 : r.purchase_count === 0))
  ), [scoped, entryOutcomeFilter, entryDirectionFilter, entryPurchaseFilter]);
  const lossRate = stats.decided ? stats.hypotheticalLosses/stats.decided*100 : null;
  const ci = wilson(stats.hypotheticalLosses, stats.decided);
  const peerRates = [2,3,4].map(n => { const s=rows.filter(r=>r.trigger_count===n && r.simulated_outcome); return s.length ? s.filter(r=>r.simulated_outcome==="LOSS").length/s.length : null; }).filter((v): v is number => v !== null);
  const sortedPeers = [...peerRates].sort((a,b)=>a-b);
  const risk = stats.decided === 0 ? "NO RESOLVED SAMPLE" : sortedPeers.length < 3 ? "INSUFFICIENT COMPARISON" : lossRate! <= sortedPeers[0]*100 ? "LOW RELATIVE LOSS" : lossRate! <= sortedPeers[1]*100 ? "MEDIUM RELATIVE LOSS" : "HIGH RELATIVE LOSS";
  return <main className="mx-auto flex w-full max-w-7xl flex-col gap-5 px-1 pb-8">
    <header className="rounded-2xl border border-white/10 bg-slate-900/70 p-5"><div className="text-xs tracking-[.18em] text-cyan-300">TRICKER / RESEARCH</div><div className="mt-1 flex flex-wrap items-center justify-between gap-3"><h1 className="text-2xl font-semibold">Strategic Builder</h1><button onClick={()=>void load()} disabled={loading} className="rounded-lg border border-white/15 px-3 py-2 text-sm disabled:opacity-50">{loading?"Loading…":"Refresh analysis"}</button></div><p className="mt-2 text-sm text-slate-400">Normal RUN · Even/Odd only · Historical opportunity and contract outcomes. This page does not change entry rules or place trades.</p>{loadedAt&&<p className="mt-2 text-xs text-slate-500">Last loaded {new Date(loadedAt).toLocaleString()} · {num(rows.length)} pooled opportunities</p>}</header>
    <div className="flex flex-wrap gap-2">{([2,3,4] as const).map(n=><button key={n} onClick={()=>setSelected(n)} className={"rounded-lg px-5 py-2 text-sm "+(selected===n?"bg-cyan-300 font-semibold text-slate-950":"border border-white/15 text-slate-300")}>{n}-streak</button>)}</div>
    {error&&<div role="alert" className="rounded-xl border border-rose-400/30 bg-rose-950/30 p-4 text-sm text-rose-200">{error}</div>}
    {!loading && !error && rows.length===0 && <div className="rounded-xl border border-amber-300/20 bg-amber-950/20 p-4 text-sm text-amber-100">No exact-streak research records are available yet. Older events are excluded because they did not reliably separate exact 2-, 3- and 4-streak opportunities. Start normal RUN after this update to collect the new compatible records.</div>}
    {loading&&!rows.length?<div className="rounded-xl border border-white/10 p-8 text-center text-slate-400">Loading recorded opportunities…</div>:<>
      <section className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[[ "Valid opportunities",stats.opportunities ],["Hypothetical wins",stats.hypotheticalWins],["Hypothetical losses",stats.hypotheticalLosses],["Actual purchases",stats.purchases],["Actual wins",stats.actualWins],["Actual losses",stats.actualLosses],["Actual win rate",stats.actualWinRate===null?"—":pct(stats.actualWinRate)],["Actual net P/L",Object.keys(stats.netByCurrency).length===0?"—":Object.entries(stats.netByCurrency).map(([currency,amount])=>currency+" "+amount.toFixed(2)).join(" · ")],["Hypothetical win rate",stats.decided?pct(stats.hypotheticalWins/stats.decided*100):"—"]].map(([label,value])=><div key={String(label)} className="rounded-xl border border-white/10 bg-slate-900/60 p-4"><div className="text-xs text-slate-400">{label}</div><div className="mt-2 text-xl font-semibold tabular-nums">{value}</div></div>)}
      </section>
      <section className="grid gap-3 md:grid-cols-2">
        <article className="rounded-xl border border-white/10 bg-slate-900/60 p-4"><div className="text-xs text-slate-400">HYPOTHETICAL NEXT-TICK LOSS RATE</div><div className="mt-2 text-2xl font-semibold">{lossRate===null?"—":pct(lossRate)}</div><p className="mt-1 text-sm text-slate-400">{stats.decided} resolved opportunities · 95% Wilson interval {ci?pct(ci[0])+" – "+pct(ci[1]):"—"}</p></article>
        <article className="rounded-xl border border-white/10 bg-slate-900/60 p-4"><div className="text-xs text-slate-400">HISTORICAL RISK COMPARISON</div><div className="mt-2 text-lg font-semibold">{risk}</div><p className="mt-1 text-sm text-slate-400">Relative to observed 2/3/4-streak loss rates. Sample count and 95% confidence interval are shown alongside the relative label; small samples remain visibly uncertain.</p></article>
      </section>
      <section><div className="mb-3 flex items-end justify-between"><div><div className="text-xs tracking-widest text-cyan-300">PERCENTAGE RANGES AT ENTRY</div><h2 className="text-lg font-semibold">Wins versus losses by rolling window</h2></div><span className="text-xs text-slate-500">Trigger tick snapshot</span></div><div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{WINDOWS.map(w=><RangeSummary key={w} rows={scoped} windowSize={w}/>)}</div><p className="mt-2 text-xs text-slate-500">Ranges show the minimum and maximum recorded selected-side percentages for each outcome; they are observed data ranges, not fixed trading thresholds. The 1,000-tick baseline is shown separately below and is never merged into the six rolling windows.</p></section>
      <section><div className="mb-3 text-xs tracking-widest text-cyan-300">LONG CONTEXT</div><h2 className="mb-3 text-lg font-semibold">Separate 1,000-tick baseline</h2><div className="grid gap-3 sm:grid-cols-2">{(["EVEN","ODD"] as const).map(side=>{const vals=scoped.filter(r=>r.direction===side).map(r=>r.feature_snapshot?.baseline_1000?.selected_pct).filter((v):v is number=>typeof v==="number");const range=vals.length?pct(Math.min(...vals))+" – "+pct(Math.max(...vals)):"—";return <div key={side} className="rounded-xl border border-white/10 bg-slate-950/40 p-3"><div className="text-xs text-slate-400">{side} SELECTED DIRECTION · 1,000 TICKS</div><b className="mt-2 block">{range}</b><small className="text-slate-500">{num(vals.length)} recorded opportunities</small></div>;})}</div></section>
      <section className="rounded-xl border border-white/10 bg-slate-900/60 p-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div><div className="text-xs tracking-widest text-cyan-300">INDIVIDUAL ENTRY HISTORY</div><h2 className="text-lg font-semibold">Every recorded {selected}-streak opportunity</h2><p className="mt-1 text-xs text-slate-400">One row per valid trigger. Hypothetical next-tick results are separate from actual contract settlements.</p></div>
          <div className="text-xs text-slate-400">{num(individualEntries.length)} entries shown · {num(scoped.length)} total</div>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <label className="text-xs text-slate-400">Entry result<select aria-label="Filter by entry result" value={entryOutcomeFilter} onChange={e=>setEntryOutcomeFilter(e.target.value as typeof entryOutcomeFilter)} className="ml-2 rounded-lg border border-white/15 bg-slate-950 px-2 py-2 text-slate-100"><option value="ALL">All results</option><option value="WIN">Hypothetical wins</option><option value="LOSS">Hypothetical losses</option><option value="PENDING">No next-tick result</option></select></label>
          <label className="text-xs text-slate-400">Direction<select aria-label="Filter by direction" value={entryDirectionFilter} onChange={e=>setEntryDirectionFilter(e.target.value as typeof entryDirectionFilter)} className="ml-2 rounded-lg border border-white/15 bg-slate-950 px-2 py-2 text-slate-100"><option value="ALL">Even and Odd</option><option value="EVEN">EVEN</option><option value="ODD">ODD</option></select></label>
          <label className="text-xs text-slate-400">Purchase<select aria-label="Filter by purchase" value={entryPurchaseFilter} onChange={e=>setEntryPurchaseFilter(e.target.value as typeof entryPurchaseFilter)} className="ml-2 rounded-lg border border-white/15 bg-slate-950 px-2 py-2 text-slate-100"><option value="ALL">All opportunities</option><option value="PURCHASED">Purchased</option><option value="NOT_PURCHASED">Not purchased</option></select></label>
        </div>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[1120px] border-collapse text-left text-xs">
            <thead><tr className="border-b border-white/10 text-slate-400"><th className="px-2 py-3">Trigger time</th><th className="px-2 py-3">Direction</th><th className="px-2 py-3">5%</th><th className="px-2 py-3">10%</th><th className="px-2 py-3">15%</th><th className="px-2 py-3">20%</th><th className="px-2 py-3">30%</th><th className="px-2 py-3">40%</th><th className="px-2 py-3">50%</th><th className="px-2 py-3">100%</th><th className="px-2 py-3">200%</th><th className="px-2 py-3">500%</th><th className="px-2 py-3">1,000%</th><th className="px-2 py-3">Next tick</th><th className="px-2 py-3">Actual contracts</th><th className="px-2 py-3">Actual result</th><th className="px-2 py-3">Details</th></tr></thead>
            <tbody>{individualEntries.map((entry,index)=>{
              const id=entry.observed_at+"-"+entry.trigger_count+"-"+entry.direction+"-"+index;
              const actualResolved=entry.actual_wins+entry.actual_losses;
              const net=Object.entries(entry.actual_net_by_currency||{}).map(([currency,amount])=>currency+" "+Number(amount).toFixed(2)).join(" · ");
              const share=(window:number)=>{const feature=entry.feature_snapshot?.windows?.[String(window)];if(typeof feature?.selected_pct!=="number"||typeof feature?.opposite_pct!=="number")return "E — / O —";const even=entry.direction==="EVEN"?feature.selected_pct:feature.opposite_pct;const odd=entry.direction==="ODD"?feature.selected_pct:feature.opposite_pct;return "E "+pct(even)+" / O "+pct(odd);};
              const baseline=entry.feature_snapshot?.baseline_1000?.selected_pct;
              return <Fragment key={id}><tr className="border-b border-white/5 hover:bg-white/[0.03]">
                <td className="whitespace-nowrap px-2 py-3 text-slate-300">{new Date(entry.observed_at).toLocaleString()}</td>
                <td className="px-2 py-3 font-semibold">{entry.direction}</td>
                {[5,10,15,20,30,40,50,100,200,500].map(w=><td key={w} className="px-2 py-3 tabular-nums">{share(w)}</td>)}
                <td className="px-2 py-3 tabular-nums">{typeof baseline==="number"?pct(baseline):"—"}</td>
                <td className="px-2 py-3">{entry.simulated_outcome==="WIN"?<span className="font-semibold text-emerald-300">WIN</span>:entry.simulated_outcome==="LOSS"?<span className="font-semibold text-rose-300">LOSS</span>:<span className="text-slate-400">PENDING</span>}</td>
                <td className="px-2 py-3 tabular-nums">{num(entry.purchase_count)}</td>
                <td className="px-2 py-3">{actualResolved? <span><b className="text-emerald-300">{entry.actual_wins}W</b> / <b className="text-rose-300">{entry.actual_losses}L</b></span> : "—"}</td>
                <td className="px-2 py-3"><button className="rounded-md border border-white/15 px-2 py-1 text-cyan-200" onClick={()=>setExpandedEntry(expandedEntry===id?null:id)}>{expandedEntry===id?"Hide":"View"}</button></td>
              </tr>
              {expandedEntry===id&&<tr className="border-b border-white/10 bg-slate-950/70"><td colSpan={17} className="px-3 py-3">
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <div><div className="text-xs text-slate-500">ENTRY CLASSIFICATION</div><b>{entry.trigger_count}-streak · {entry.direction}</b><div className="text-xs text-slate-400">{new Date(entry.observed_at).toLocaleString()}</div></div>
                  <div><div className="text-xs text-slate-500">RUN SIGNAL</div><b>{entry.bot_signal_detected?"Signal generated":"No signal / rejected"}</b><div className="text-xs text-slate-400">{entry.reason_code?entry.reason_code.replaceAll("_"," "):"No reason recorded"}</div></div>
                  <div><div className="text-xs text-slate-500">ACTUAL CONTRACT SETTLEMENTS</div><b>{entry.actual_wins} wins · {entry.actual_losses} losses</b><div className="text-xs text-slate-400">{entry.purchase_count} purchases · {actualResolved} settled</div></div>
                  <div><div className="text-xs text-slate-500">ACTUAL NET P/L</div><b>{net||"—"}</b><div className="text-xs text-slate-400">Currency totals kept separate</div></div>
                </div>
                <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{WINDOWS.map(w=>{const f=entry.feature_snapshot?.windows?.[String(w)];return <div key={w} className="rounded-lg border border-white/10 p-2"><b>{w}-tick window</b><div className="mt-1 text-xs text-slate-300">EVEN {entry.direction==="EVEN"?(f?.selected_pct==null?"—":pct(f.selected_pct)):(f?.opposite_pct==null?"—":pct(f.opposite_pct))} · ODD {entry.direction==="ODD"?(f?.selected_pct==null?"—":pct(f.selected_pct)):(f?.opposite_pct==null?"—":pct(f.opposite_pct))}</div><div className="text-xs text-slate-400">Momentum {f?.rate_pp_per_tick==null?"—":f.rate_pp_per_tick.toFixed(5)+" pp/tick"} · Sample {f?.sample_size??"—"}</div></div>;})}
                  <div className="rounded-lg border border-white/10 p-2"><b>1,000-tick baseline</b><div className="mt-1 text-xs text-slate-300">EVEN {entry.direction==="EVEN"?(baseline==null?"—":pct(baseline)):(entry.feature_snapshot?.baseline_1000?.opposite_pct==null?"—":pct(entry.feature_snapshot.baseline_1000.opposite_pct))} · ODD {entry.direction==="ODD"?(baseline==null?"—":pct(baseline)):(entry.feature_snapshot?.baseline_1000?.opposite_pct==null?"—":pct(entry.feature_snapshot.baseline_1000.opposite_pct))}</div><div className="text-xs text-slate-400">Momentum {entry.feature_snapshot?.baseline_1000?.rate_pp_per_tick==null?"—":entry.feature_snapshot.baseline_1000.rate_pp_per_tick.toFixed(5)+" pp/tick"}</div></div>
                </div>
              </td></tr>}</Fragment>;
            })}</tbody>
          </table>
          {!individualEntries.length&&<div className="py-8 text-center text-sm text-slate-500">No entries match these filters.</div>}
        </div>
        <p className="mt-3 text-xs text-slate-500">The row result is the simulated next-tick outcome. Actual contract wins, losses and net P/L are shown separately. The current pooled research record contains per-entry settlement totals, not a separate expandable record for every contract.</p>
      </section>
      <section className="rounded-xl border border-white/10 bg-slate-900/60 p-4"><h2 className="font-semibold">Opportunity handling</h2><div className="mt-3 grid gap-2 text-sm sm:grid-cols-3"><div><span className="text-slate-400">RUN signal generated</span><b className="mt-1 block">{num(scoped.filter(r=>r.bot_signal_detected).length)}</b></div><div><span className="text-slate-400">Not purchased / rejected</span><b className="mt-1 block">{num(scoped.filter(r=>!r.bot_signal_detected).length)}</b></div><div><span className="text-slate-400">Opportunities without next-tick result</span><b className="mt-1 block">{num(scoped.filter(r=>!r.simulated_outcome).length)}</b></div></div><div className="mt-4 border-t border-white/10 pt-3"><div className="mb-2 text-xs text-slate-400">RECORDED NON-SIGNAL REASONS</div>{Object.entries(scoped.filter(r=>!r.bot_signal_detected).reduce((acc,r)=>{const key=r.reason_code||"reason_not_recorded";acc[key]=(acc[key]||0)+1;return acc;},{} as Record<string,number>)).sort((a,b)=>b[1]-a[1]).map(([reason,count])=><div key={reason} className="flex justify-between gap-3 py-1 text-xs"><span className="text-slate-300">{reason.replaceAll("_"," ")}</span><b>{num(count)}</b></div>)}</div><p className="mt-3 text-xs text-slate-500">Actual purchases are linked to the recorded opportunity. One opportunity can produce multiple contracts.</p></section>
    </>}
  </main>;
}
