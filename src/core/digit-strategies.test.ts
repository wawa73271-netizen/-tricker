import { describe, expect, it } from "vitest";
import { evaluateEvenOddEntry, evaluateOverUnderEntry, type StrategyStreak } from "./digit-strategies";
import type { DigitSide, OverUnderSide } from "./deriv-trading";

const emptyEO: StrategyStreak<DigitSide> = { side: null, count: 0 };
const emptyOU: StrategyStreak<OverUnderSide> = { side: null, count: 0 };

describe("independent digit entry strategies", () => {
  it("locks Even/Odd to its own leader and signals after the configured opposite streak", () => {
    const first = evaluateEvenOddEntry({
      digit: 1, entryCount: 3, selectedSide: null, lockedSide: null, streak: emptyEO,
      ready: true, leader: "EVEN", values: Array(100).fill(2),
    });
    expect(first.lockedSide).toBe("EVEN");
    expect(first.streak).toEqual({ side: "ODD", count: 1 });
    const second = evaluateEvenOddEntry({
      digit: 3, entryCount: 3, selectedSide: null, lockedSide: first.lockedSide, streak: first.streak,
      ready: true, leader: "EVEN", values: Array(100).fill(2),
    });
    const third = evaluateEvenOddEntry({
      digit: 5, entryCount: 3, selectedSide: null, lockedSide: second.lockedSide, streak: second.streak,
      ready: true, leader: "EVEN", values: Array(100).fill(2),
    });
    expect(third.shouldBuy).toBe(true);
  });

  it("keeps Over/Under direction and streak independent from Even/Odd", () => {
    const evenOdd = evaluateEvenOddEntry({
      digit: 1, entryCount: 3, selectedSide: null, lockedSide: null, streak: emptyEO,
      ready: true, leader: "EVEN", values: Array(100).fill(2),
    });
    const overUnder = evaluateOverUnderEntry({
      digit: 8, entryCount: 3, selectedSide: null, lockedSide: null, streak: emptyOU,
      ready: true, leader: "UNDER_5", values: Array(100).fill(1),
    });
    expect(evenOdd.lockedSide).toBe("EVEN");
    expect(overUnder.lockedSide).toBe("UNDER_5");
    expect(evenOdd.streak).toEqual({ side: "ODD", count: 1 });
    expect(overUnder.streak).toEqual({ side: "OVER_4", count: 1 });
  });

  it("preserves the original two-tick 10/50 confirmation for Even/Odd", () => {
    const values = [...Array(50).fill(2), ...Array(10).fill(2)];
    const decision = evaluateEvenOddEntry({
      digit: 1, entryCount: 2, selectedSide: null, lockedSide: "EVEN",
      streak: { side: "ODD", count: 1 }, ready: true, leader: "EVEN", values,
    });
    expect(decision.shouldBuy).toBe(true);
  });

  it("does not authorize two-tick entries without 10/50 and leader agreement", () => {
    const decision = evaluateOverUnderEntry({
      digit: 8, entryCount: 2, selectedSide: null, lockedSide: "UNDER_5",
      streak: { side: "OVER_4", count: 1 }, ready: true, leader: "OVER_4",
      values: Array(60).fill(8),
    });
    expect(decision.shouldBuy).toBe(false);
  });
});
