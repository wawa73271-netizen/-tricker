export const WINDOW_SIZE = 1_000;

export type DigitSide = "EVEN" | "ODD";
export type ThresholdSide = "OVER_4" | "UNDER_5";

export interface SideStats<T extends string> {
  counts: Record<T, number>;
  percentages: Record<T, number>;
  leader: T | "BALANCED";
  gapPp: number;
}

export interface ImbalanceSnapshot {
  sampleSize: number;
  ready: boolean;
  evenOdd: SideStats<DigitSide> | null;
  overUnder: SideStats<ThresholdSide> | null;
}

export class TickWindow {
  private readonly digits: number[] = [];
  constructor(private readonly windowSize = WINDOW_SIZE) {
    if (!Number.isInteger(windowSize) || windowSize < 10 || windowSize > 100_000) throw new RangeError("Window size must be between 10 and 100,000 ticks.");
  }

  get size(): number { return this.digits.length; }
  get ready(): boolean { return this.size === this.windowSize; }
  get values(): readonly number[] { return this.digits; }

  pushDigit(digit: number): void {
    if (!Number.isInteger(digit) || digit < 0 || digit > 9) {
      throw new RangeError("A tick's final digit must be an integer from 0 to 9.");
    }
    this.digits.push(digit);
    if (this.digits.length > this.windowSize) this.digits.shift();
  }

  clear(): void { this.digits.length = 0; }

  snapshot(): ImbalanceSnapshot {
    if (!this.ready) {
      return { sampleSize: this.size, ready: false, evenOdd: null, overUnder: null };
    }
    const even = this.digits.filter((d) => d % 2 === 0).length;
    const odd = this.windowSize - even;
    const over4 = this.digits.filter((d) => d > 4).length;
    const under5 = this.windowSize - over4;
    return {
      sampleSize: this.size,
      ready: true,
      evenOdd: makeStats<DigitSide>({ EVEN: even, ODD: odd }),
      overUnder: makeStats<ThresholdSide>({ OVER_4: over4, UNDER_5: under5 }),
    };
  }
}

function makeStats<T extends string>(counts: Record<T, number>): SideStats<T> {
  const sides = Object.keys(counts) as T[];
  const [first, second] = sides;
  const total = counts[first] + counts[second];
  const percentages = Object.fromEntries(
    sides.map((side) => [side, total === 0 ? 0 : (counts[side] / total) * 100]),
  ) as Record<T, number>;
  const gapPp = Math.abs(percentages[first] - percentages[second]);
  const leader = gapPp < Number.EPSILON ? "BALANCED" : percentages[first] > percentages[second] ? first : second;
  return { counts, percentages, leader, gapPp };
}

/**
 * Deriv tick quotes are retained as decimal text to avoid losing trailing
 * decimal precision. This extracts the final displayed decimal digit.
 */
export function extractFinalDigit(quote: string): number {
  const normalized = quote.trim();
  if (!/^\d+(\.\d+)?$/.test(normalized)) {
    throw new Error(`Invalid decimal quote: ${quote}`);
  }
  const decimals = normalized.includes(".") ? normalized.split(".")[1] : "";
  const finalCharacter = decimals.length ? decimals.at(-1)! : normalized.at(-1)!;
  return Number(finalCharacter);
}
