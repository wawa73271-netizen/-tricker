import { describe, expect, it } from "vitest";
import { MinuteCandle, TouchCounter, TransitionTracker } from "./observation";
import type { SideStats } from "./imbalance";

function stats(a: number, b: number, first: string, second: string): SideStats<string> {
  return {
    counts: { [first]: a, [second]: b },
    percentages: { [first]: a, [second]: b },
    leader: a === b ? "BALANCED" : a > b ? first : second,
    gapPp: Math.abs(a - b),
  };
}

describe("TransitionTracker", () => {
  it("detects narrowing balance and lower side gaining", () => {
    const tracker = new TransitionTracker<string>();
    tracker.update(stats(58, 42, "EVEN", "ODD"));
    const next = tracker.update(stats(54, 46, "EVEN", "ODD"));
    expect(next.gapNarrowing).toBe(true);
    expect(next.deltaPp).toEqual({ EVEN: -4, ODD: 4 });
    expect(next.lowerSideGaining).toBe(true);
  });

  it("detects a leader crossover and exact balance", () => {
    const tracker = new TransitionTracker<string>();
    tracker.update(stats(54, 46, "EVEN", "ODD"));
    expect(tracker.update(stats(50, 50, "EVEN", "ODD")).balanceObserved).toBe(true);
    expect(tracker.update(stats(47, 53, "EVEN", "ODD")).leaderChanged).toBe(true);
  });

  it("resets its observation history", () => {
    const tracker = new TransitionTracker<string>();
    tracker.update(stats(55, 45, "EVEN", "ODD"));
    tracker.reset();
    expect(tracker.update(stats(47, 53, "EVEN", "ODD")).leaderChanged).toBe(false);
  });
});

describe("TouchCounter", () => {
  it("maps the guide's 0-3, 4-6 and 7+ bands", () => {
    const counter = new TouchCounter();
    expect(counter.band).toBe("EARLY");
    for (let i = 0; i < 4; i++) counter.recordTouch();
    expect(counter.band).toBe("CAUTION");
    for (let i = 0; i < 3; i++) counter.recordTouch();
    expect(counter.band).toBe("REASSESS");
    counter.reset();
    expect(counter.count).toBe(0);
  });
});

describe("MinuteCandle", () => {
  it("builds a forming candle and rolls at the minute boundary", () => {
    const candle = new MinuteCandle();
    candle.update(100, 120);
    expect(candle.update(102, 130).direction).toBe("UP");
    expect(candle.update(98, 140).low).toBe(98);
    expect(candle.update(97, 180).open).toBe(97);
    expect(candle.snapshot()?.direction).toBe("FLAT");
  });
});
