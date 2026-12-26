import { extractFinalDigit, TickWindow } from "./imbalance";
import { MinuteCandle, TransitionTracker, type PairTransition } from "./observation";
import type { CandleState } from "./observation";

export interface HistoricalTick { epoch: number; quote: string }
export interface ReplayRow {
  index: number;
  epoch: number;
  quote: string;
  digit: number;
  evenPercent: number;
  oddPercent: number;
  over4Percent: number;
  under5Percent: number;
  evenOddGapPp: number;
  overUnderGapPp: number;
  parityTransition: PairTransition<"EVEN" | "ODD">;
  thresholdTransition: PairTransition<"OVER_4" | "UNDER_5">;
  candle: CandleState;
}
export interface ReplayResult {
  totalTicks: number;
  usableTicks: number;
  ignoredWarmupTicks: number;
  rows: ReplayRow[];
}

/** Minimal RFC-4180-style CSV row parser supporting quoted commas and escaped quotes. */
function parseCsvLine(line: string): string[] {
  const values: string[] = [];
  let value = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"') {
      if (quoted && line[i + 1] === '"') { value += '"'; i++; }
      else quoted = !quoted;
    } else if (char === "," && !quoted) {
      values.push(value.trim()); value = "";
    } else value += char;
  }
  if (quoted) throw new Error("CSV contains an unclosed quoted field.");
  values.push(value.trim());
  return values;
}

/**
 * Parses CSV text with epoch/time and quote/price columns into ordered tick records.
 * Quote values remain text to preserve displayed decimal precision; this helper
 * does not connect to Deriv or replay trades.
 */
export function parseHistoricalCsv(csv: string): HistoricalTick[] {
  const lines = csv.replace(/^\uFEFF/, "").split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length < 2) throw new Error("CSV needs a header and at least one tick row.");
  const headers = parseCsvLine(lines[0]).map((value) => value.toLowerCase());
  const epochIndex = headers.findIndex((value) => ["epoch", "time", "timestamp"].includes(value));
  const quoteIndex = headers.findIndex((value) => ["quote", "price", "close"].includes(value));
  if (epochIndex < 0 || quoteIndex < 0) throw new Error("CSV headers must include epoch/time and quote/price.");
  const ticks = lines.slice(1).map((line, index) => {
    const cells = parseCsvLine(line);
    const rawEpoch = cells[epochIndex] ?? "";
    const numericEpoch = Number(rawEpoch);
    const parsedDate = Number.isFinite(numericEpoch) ? numericEpoch : Date.parse(rawEpoch) / 1000;
    const epoch = parsedDate;
    const quote = cells[quoteIndex] ?? "";
    if (!rawEpoch || !Number.isFinite(epoch) || epoch < 0) throw new Error(`Invalid timestamp on CSV row ${index + 2}. Use Unix seconds or an ISO date/time.`);
    extractFinalDigit(quote);
    return { epoch, quote };
  });
  for (let i = 1; i < ticks.length; i++) {
    if (ticks[i].epoch < ticks[i - 1].epoch) throw new Error(`Timestamps are out of order at tick ${i + 1}.`);
  }
  return ticks;
}

export function replayHistoricalTicks(ticks: HistoricalTick[]): ReplayResult {
  const window = new TickWindow();
  const parity = new TransitionTracker<"EVEN" | "ODD">();
  const threshold = new TransitionTracker<"OVER_4" | "UNDER_5">();
  const candle = new MinuteCandle();
  const rows: ReplayRow[] = [];
  ticks.forEach((tick, index) => {
    const digit = extractFinalDigit(tick.quote);
    window.pushDigit(digit);
    const candleState = candle.update(Number(tick.quote), tick.epoch);
    const snapshot = window.snapshot();
    if (!snapshot.evenOdd || !snapshot.overUnder) return;
    const parityTransition = parity.update(snapshot.evenOdd);
    const thresholdTransition = threshold.update(snapshot.overUnder);
    rows.push({
      index: index + 1, epoch: tick.epoch, quote: tick.quote, digit,
      evenPercent: snapshot.evenOdd.percentages.EVEN,
      oddPercent: snapshot.evenOdd.percentages.ODD,
      over4Percent: snapshot.overUnder.percentages.OVER_4,
      under5Percent: snapshot.overUnder.percentages.UNDER_5,
      evenOddGapPp: snapshot.evenOdd.gapPp,
      overUnderGapPp: snapshot.overUnder.gapPp,
      parityTransition, thresholdTransition, candle: candleState,
    });
  });
  return {
    totalTicks: ticks.length,
    usableTicks: rows.length,
    ignoredWarmupTicks: Math.min(ticks.length, 999),
    rows,
  };
}
