import type { SideStats } from "./imbalance";

export type PairKey = "EVEN_ODD" | "OVER_UNDER";
export type CandleDirection = "UP" | "DOWN" | "FLAT" | "WAITING";
export type CandleRelation = "WITH_LEADER" | "AGAINST_LEADER" | "MIXED" | "UNASSESSED";
export type TouchBand = "EARLY" | "CAUTION" | "REASSESS";

export interface PairTransition<T extends string> {
  current: SideStats<T>;
  previousPercentages: Record<T, number> | null;
  deltaPp: Record<T, number> | null;
  lowerSideGaining: boolean;
  leaderChanged: boolean;
  balanceObserved: boolean;
  gapNarrowing: boolean;
}

export class TransitionTracker<T extends string> {
  private previous: SideStats<T> | null = null;
  private previousLeader: T | null = null;

  update(current: SideStats<T>): PairTransition<T> {
    const sides = Object.keys(current.percentages) as T[];
    const previousPercentages = this.previous?.percentages ?? null;
    const deltaPp = previousPercentages
      ? Object.fromEntries(sides.map((side) => [side, current.percentages[side] - previousPercentages[side]])) as Record<T, number>
      : null;
    const lowerSide = sides.reduce((lowest, side) => current.percentages[side] < current.percentages[lowest] ? side : lowest, sides[0]);
    const lowerSideGaining = Boolean(lowerSide && deltaPp && deltaPp[lowerSide] > 0);
    const gapNarrowing = Boolean(this.previous && current.gapPp < this.previous.gapPp);
    const result: PairTransition<T> = {
      current,
      previousPercentages,
      deltaPp,
      lowerSideGaining,
      leaderChanged: this.previousLeader !== null && current.leader !== "BALANCED" && current.leader !== this.previousLeader,
      balanceObserved: current.leader === "BALANCED",
      gapNarrowing,
    };
    this.previous = current;
    if (current.leader !== "BALANCED") this.previousLeader = current.leader;
    return result;
  }

  reset(): void {
    this.previous = null;
    this.previousLeader = null;
  }
}

export class TouchCounter {
  private countValue = 0;
  get count(): number { return this.countValue; }
  get band(): TouchBand {
    if (this.countValue <= 3) return "EARLY";
    if (this.countValue <= 6) return "CAUTION";
    return "REASSESS";
  }
  recordTouch(): number { this.countValue += 1; return this.countValue; }
  reset(): void { this.countValue = 0; }
}

/** Aggregates available tick quotes into the currently forming one-minute candle; it does not fetch candle history. */
export interface CandleState {
  minute: number;
  open: number;
  high: number;
  low: number;
  close: number;
  direction: CandleDirection;
}

export class MinuteCandle {
  private state: CandleState | null = null;

  update(quote: number, epochSeconds: number): CandleState {
    const minute = Math.floor(epochSeconds / 60);
    if (!this.state || minute !== this.state.minute) {
      this.state = { minute, open: quote, high: quote, low: quote, close: quote, direction: "FLAT" };
    } else {
      this.state = {
        ...this.state,
        high: Math.max(this.state.high, quote),
        low: Math.min(this.state.low, quote),
        close: quote,
        direction: quote > this.state.open ? "UP" : quote < this.state.open ? "DOWN" : "FLAT",
      };
    }
    return { ...this.state };
  }

  snapshot(): CandleState | null { return this.state ? { ...this.state } : null; }
  reset(): void { this.state = null; }
}
