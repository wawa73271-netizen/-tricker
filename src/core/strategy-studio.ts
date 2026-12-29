import { extractFinalDigit } from "./imbalance";
import type { HistoricalTick } from "./replay";

export type ContractKind = "EVEN_ODD" | "OVER_UNDER" | "MATCHES_DIFFERS" | "RISE_FALL";
export type IndicatorKind = "SMA" | "EMA" | "RSI" | "BOLLINGER" | "BOLLINGER_UPPER" | "BOLLINGER_LOWER" | "MACD" | "TICK_MOMENTUM";
export type MoneyPlan = "FIXED" | "MARTINGALE" | "DALEMBERT" | "REVERSE_MARTINGALE" | "1326" | "OSCAR";
export type CompareOp = "GT" | "LT" | "CROSSES_UP" | "CROSSES_DOWN";
export type StrategyBlock =
  | { id: string; kind: "ENTRY"; contract: ContractKind; side: "AUTO" | "EVEN" | "ODD" | "OVER_4" | "UNDER_5" | "MATCHES" | "DIFFERS" | "RISE" | "FALL"; streak: 2 | 3 | 4; digit: number }
  | { id: string; kind: "FILTER"; indicator: IndicatorKind; period: number; operator: CompareOp; value: number }
  | { id: string; kind: "LOGIC"; operator: "AND" | "OR" }
  | { id: string; kind: "RISK"; plan: MoneyPlan; maxSteps: number; multiplier: number };
export type StrategyDefinition = { version: 1; name: string; blocks: StrategyBlock[] };
export type IndicatorSnapshot = { sma: number | null; ema: number | null; rsi: number | null; bollingerUpper: number | null; bollingerLower: number | null; macd: number | null; momentum: number | null };

export const STRATEGY_BLOCK_LIBRARY = [
  { kind: "ENTRY", icon: "🎯", label: "Entry", description: "Contract and return pattern" },
  { kind: "FILTER", icon: "📈", label: "Indicator", description: "SMA, EMA, RSI, Bollinger, MACD or tick momentum" },
  { kind: "LOGIC", icon: "🔀", label: "Logic", description: "Combine filters using AND / OR" },
  { kind: "RISK", icon: "🛡️", label: "Risk", description: "Research-only stake progression" },
] as const;

export function calculateIndicators(prices: readonly number[], period = 14): IndicatorSnapshot {
  const p = Math.max(2, Math.floor(period));
  const tail = prices.slice(-p);
  const sma = tail.length === p ? tail.reduce((a, b) => a + b, 0) / p : null;
  let ema: number | null = null;
  if (prices.length >= p) {
    const alpha = 2 / (p + 1);
    ema = prices.slice(0, p).reduce((a, b) => a + b, 0) / p;
    for (const price of prices.slice(p)) ema = price * alpha + ema * (1 - alpha);
  }
  let rsi: number | null = null;
  if (prices.length > p) {
    let gains = 0, losses = 0;
    for (let i = prices.length - p; i < prices.length; i++) {
      const change = prices[i] - prices[i - 1];
      if (change > 0) gains += change;
      else losses -= change;
    }
    const avgGain = gains / p, avgLoss = losses / p;
    rsi = avgLoss === 0 ? (avgGain === 0 ? 50 : 100) : 100 - 100 / (1 + avgGain / avgLoss);
  }
  let bollingerUpper: number | null = null, bollingerLower: number | null = null;
  if (sma !== null) {
    const variance = tail.reduce((sum, value) => sum + (value - sma) ** 2, 0) / p;
    const deviation = Math.sqrt(variance);
    bollingerUpper = sma + 2 * deviation;
    bollingerLower = sma - 2 * deviation;
  }
  const emaFor = (window: number) => {
    if (prices.length < window) return null;
    const alpha = 2 / (window + 1);
    let value = prices.slice(0, window).reduce((a, b) => a + b, 0) / window;
    for (const price of prices.slice(window)) value = price * alpha + value * (1 - alpha);
    return value;
  };
  const fast = emaFor(12), slow = emaFor(26);
  const macd = fast === null || slow === null ? null : fast - slow;
  const momentum = prices.length > p ? prices[prices.length - 1] - prices[prices.length - 1 - p] : null;
  return { sma, ema, rsi, bollingerUpper, bollingerLower, macd, momentum };
}

function parity(digit: number): "EVEN" | "ODD" { return digit % 2 === 0 ? "EVEN" : "ODD"; }
function overUnder(digit: number): "OVER_4" | "UNDER_5" { return digit > 4 ? "OVER_4" : "UNDER_5"; }
function indicatorValue(kind: IndicatorKind, snapshot: IndicatorSnapshot): number | null {
  switch (kind) {
    case "SMA": return snapshot.sma;
    case "EMA": return snapshot.ema;
    case "RSI": return snapshot.rsi;
    case "BOLLINGER":\n    case "BOLLINGER_UPPER": return snapshot.bollingerUpper;\n    case "BOLLINGER_LOWER": return snapshot.bollingerLower;
    case "MACD": return snapshot.macd;
    case "TICK_MOMENTUM": return snapshot.momentum;
  }
}
function compare(value: number | null, previous: number | null, operator: CompareOp, threshold: number): boolean {
  if (value === null) return false;
  if (operator === "GT") return value > threshold;
  if (operator === "LT") return value < threshold;
  if (previous === null) return false;
  return operator === "CROSSES_UP" ? previous <= threshold && value > threshold : previous >= threshold && value < threshold;
}

export type BacktestTrade = { index: number; epoch: number; side: string; outcome: "WIN" | "LOSS"; stakeUnits: number; netUnits: number; digit: number };
export type BacktestResult = { ticks: number; warmup: number; signals: number; wins: number; losses: number; winRate: number; netUnits: number; maxDrawdownUnits: number; trades: BacktestTrade[]; note: string };

function nextStake(plan: MoneyPlan, base: number, previous: number, lossStreak: number, winStreak: number, step: number, multiplier: number, maxSteps: number): number {
  switch (plan) {
    case "MARTINGALE": return lossStreak > 0 ? Math.min(base * multiplier ** lossStreak, base * multiplier ** maxSteps) : base;
    case "DALEMBERT": return base * Math.max(1, 1 + lossStreak - winStreak);
    case "REVERSE_MARTINGALE": return base * Math.min(multiplier ** winStreak, multiplier ** maxSteps);
    case "1326": return base * [1, 3, 2, 6][Math.min(step, 3)];
    case "OSCAR": return Math.min(previous + base, base * 5);
    default: return base;
  }
}

/**
 * Research-only replay. It deliberately does not call or emulate the live Run/SWI
 * dispatcher. One signal is evaluated on each return tick after the configured
 * opposite streak; the following tick determines the simulated contract result.
 */
export function backtestStrategy(ticks: readonly HistoricalTick[], definition: StrategyDefinition, baseStake = 1): BacktestResult {
  const entry = definition.blocks.find((block): block is Extract<StrategyBlock, {kind:"ENTRY"}> => block.kind === "ENTRY");
  if (!entry) throw new Error("Add an entry block before running a replay.");
  const filters = definition.blocks.filter((block): block is Extract<StrategyBlock, {kind:"FILTER"}> => block.kind === "FILTER");
  const logic = definition.blocks.find((block): block is Extract<StrategyBlock, {kind:"LOGIC"}> => block.kind === "LOGIC")?.operator ?? "AND";
  const risk = definition.blocks.find((block): block is Extract<StrategyBlock, {kind:"RISK"}> => block.kind === "RISK");
  const digits = ticks.map(tick => extractFinalDigit(tick.quote));
  const prices = ticks.map(tick => Number(tick.quote));
  const trades: BacktestTrade[] = [];
  let lossStreak = 0, winStreak = 0, step = 0, previousStake = baseStake;
  let equity = 0, peak = 0, maxDrawdown = 0;
  const classifyAt = (index: number): string => {
    if (entry.contract === "EVEN_ODD") return parity(digits[index]);
    if (entry.contract === "OVER_UNDER") return overUnder(digits[index]);
    if (entry.contract === "MATCHES_DIFFERS") return digits[index] === entry.digit ? "MATCHES" : "DIFFERS";
    if (index === 0) return "FLAT";
    return prices[index] > prices[index - 1] ? "RISE" : prices[index] < prices[index - 1] ? "FALL" : "FLAT";
  };
  for (let i = Math.max(26, entry.streak, 1); i < ticks.length - 1; i++) {
    const currentSide = classifyAt(i);
    const targetSide = entry.side === "AUTO" ? currentSide : entry.side;
    if (currentSide !== targetSide) continue;
    let streakOk = true;
    for (let j = i - entry.streak; j < i; j++) {
      if (classifyAt(j) === targetSide) { streakOk = false; break; }
    }
    if (!streakOk) continue;
    const checks = filters.map(filter => {
      const current = calculateIndicators(prices.slice(0, i + 1), filter.period);
      const previous = calculateIndicators(prices.slice(0, i), filter.period);
      return compare(indicatorValue(filter.indicator, current), indicatorValue(filter.indicator, previous), filter.operator, filter.value);
    });
    if (checks.length && (logic === "AND" ? !checks.every(Boolean) : !checks.some(Boolean))) continue;
    const nextSide = entry.contract === "RISE_FALL"
      ? (prices[i + 1] > prices[i] ? "RISE" : prices[i + 1] < prices[i] ? "FALL" : "FLAT")
      : classifyAt(i + 1);
    const won = nextSide === targetSide;
    const stake = nextStake(risk?.plan ?? "FIXED", baseStake, previousStake, lossStreak, winStreak, step, risk?.multiplier ?? 2, risk?.maxSteps ?? 5);
    const netUnits = won ? stake : -stake;
    trades.push({ index: i + 1, epoch: ticks[i].epoch, side: String(targetSide), outcome: won ? "WIN" : "LOSS", stakeUnits: stake, netUnits, digit: digits[i + 1] });
    equity += netUnits; peak = Math.max(peak, equity); maxDrawdown = Math.max(maxDrawdown, peak - equity);
    if (won) { winStreak += 1; lossStreak = 0; step = (step + 1) % 4; }
    else { lossStreak += 1; winStreak = 0; step = 0; }
    previousStake = stake;
  }
  const wins = trades.filter(trade => trade.outcome === "WIN").length;
  return { ticks: ticks.length, warmup: Math.min(ticks.length, 26), signals: trades.length, wins, losses: trades.length - wins,
    winRate: trades.length ? wins / trades.length * 100 : 0, netUnits: trades.reduce((sum, trade) => sum + trade.netUnits, 0),
    maxDrawdownUnits: maxDrawdown, trades, note: "Research replay only. Simplified next-tick settlement; excludes live entry gates, Deriv quotes, payouts, latency, and Run/SWI execution." };
}
