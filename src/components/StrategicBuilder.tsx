import { useCallback, useEffect, useMemo, useState } from "react";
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
const WINDOWS = [20, 30, 40, 50, 100, 200] as const;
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
  const load = useCallback(async () => {
    if (!supabaseReady || !supabase) { setError("Research database is not connected."); setLoading(false); return; }
    setLoading(true); setError("");
    const { data, error: queryError } = await supabase.rpc("get_shared_even_odd_research", { p_offset: 0, p_limit: 5000 });
    if (queryError) setError("Could not load shared research: " + queryError.message);
    else { setRows((data ?? []) as ResearchRow[]); setLoadedAt(new Date().toISOString()); }
    setLoading(false);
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
      <section className="rounded-xl border border-white/10 bg-slate-900/60 p-4"><h2 className="font-semibold">Opportunity handling</h2><div className="mt-3 grid gap-2 text-sm sm:grid-cols-3"><div><span className="text-slate-400">RUN signal generated</span><b className="mt-1 block">{num(scoped.filter(r=>r.bot_signal_detected).length)}</b></div><div><span className="text-slate-400">Not purchased / rejected</span><b className="mt-1 block">{num(scoped.filter(r=>!r.bot_signal_detected).length)}</b></div><div><span className="text-slate-400">Opportunities without next-tick result</span><b className="mt-1 block">{num(scoped.filter(r=>!r.simulated_outcome).length)}</b></div></div><div className="mt-4 border-t border-white/10 pt-3"><div className="mb-2 text-xs text-slate-400">RECORDED NON-SIGNAL REASONS</div>{Object.entries(scoped.filter(r=>!r.bot_signal_detected).reduce((acc,r)=>{const key=r.reason_code||"reason_not_recorded";acc[key]=(acc[key]||0)+1;return acc;},{} as Record<string,number>)).sort((a,b)=>b[1]-a[1]).map(([reason,count])=><div key={reason} className="flex justify-between gap-3 py-1 text-xs"><span className="text-slate-300">{reason.replaceAll("_"," ")}</span><b>{num(count)}</b></div>)}</div><p className="mt-3 text-xs text-slate-500">Actual purchases are linked to the recorded opportunity. One opportunity can produce multiple contracts.</p></section>
    </>}
  </main>;
}
