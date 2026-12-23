import { describe, expect, it } from "vitest";
import { estimateConditionalParity, hasAdaptiveParityReversal, hasMinimumParityImbalance, wilsonLowerBound } from "./even-odd-intelligence";

describe("Even/Odd statistical intelligence", () => {
  it("estimates next parity after an exact opposite streak without overlapping samples", () => {
    const values = [1, 1, 2, 3, 3, 4, 5, 5, 7, 8];
    const estimate = estimateConditionalParity(values, "EVEN", 2);
    expect(estimate.samples).toBeGreaterThan(0);
    expect(estimate.successes).toBeLessThanOrEqual(estimate.samples);
    expect(estimate.probability).toBe(estimate.successes / estimate.samples);
  });

  it("returns zero lower confidence bound when there are no observations", () => {
    expect(wilsonLowerBound(0, 0)).toBe(0);
  });

  it("accepts a small majority in a naturally near-50/50 1,000-tick sample", () => {
    const nearTie = [...Array(508).fill(2), ...Array(492).fill(1)];
    expect(hasMinimumParityImbalance(nearTie)).toBe(true);
    expect(hasMinimumParityImbalance([...Array(500).fill(2), ...Array(500).fill(1)])).toBe(false);
  });

  it("keeps the initial direction unless the 200/100 windows show a sustained shift", () => {
    expect(hasAdaptiveParityReversal("EVEN", Array(1_000).fill(2))).toBe(false);
  });

  it("detects a broad, sustained shift while treating 50 ticks as a soft check", () => {
    const values = [
      ...Array(800).fill(2),
      ...Array(40).fill(1), ...Array(60).fill(2),
      ...Array(30).fill(1), ...Array(20).fill(2),
      ...Array(40).fill(1), ...Array(10).fill(2),
    ];
    expect(hasAdaptiveParityReversal("EVEN", values)).toBe(true);
    expect(hasAdaptiveParityReversal("ODD", values)).toBe(false);
  });

  it("does not switch on incomplete samples", () => {
    expect(hasAdaptiveParityReversal("EVEN", Array(999).fill(1))).toBe(false);
  });
});
