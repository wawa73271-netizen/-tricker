import { describe, expect, it } from "vitest";
import { estimateConditionalParity, getParityMomentum, hasAdaptiveParityReversal, hasMinimumParityImbalance, wilsonLowerBound } from "./even-odd-intelligence";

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

  it("does not reverse on a flat 50-tick window", () => {
    expect(hasAdaptiveParityReversal("EVEN", Array(1_000).fill(2))).toBe(false);
  });

  it("detects a gaining side by comparing the newest 20 ticks with the preceding 30", () => {
    const values = [
      ...Array(950).fill(2),
      ...Array(12).fill(1), ...Array(18).fill(2),
      ...Array(14).fill(1), ...Array(6).fill(2),
    ];
    expect(hasAdaptiveParityReversal("EVEN", values)).toBe(true);
    expect(hasAdaptiveParityReversal("ODD", values)).toBe(false);
  });


  it("allows a developing reversal below five percentage points of acceleration", () => {
    const values = [
      ...Array(950).fill(2),
      ...Array(14).fill(2), ...Array(16).fill(1),
      ...Array(9).fill(2), ...Array(11).fill(1),
    ];
    const momentum = getParityMomentum(values, "ODD");
    expect(momentum?.window20Share).toBe(0.55);
    expect(momentum?.changePp).toBeCloseTo(1.6667, 3);
    expect(momentum?.window50Share).toBe(0.54);
    expect(momentum?.gaining).toBe(true);
    expect(hasAdaptiveParityReversal("EVEN", values)).toBe(true);
  });

  it("allows an emerging reversal even while the full 50-tick window still trails", () => {
    const values = [
      ...Array(950).fill(2),
      ...Array(18).fill(2), ...Array(12).fill(1),
      ...Array(9).fill(2), ...Array(11).fill(1),
    ];
    const momentum = getParityMomentum(values, "ODD");
    expect(momentum?.window20Share).toBe(0.55);
    expect(momentum?.window50Share).toBe(0.46);
    expect(momentum?.gaining).toBe(true);
  });

  it("shifts toward a gaining side when 20/30/40 favour it despite a slightly opposing 50-tick context", () => {
    // Newest 20: 60% ODD; newest 30: 60%; newest 40: 57.5%;
    // newest 50: 48% ODD. The 50-tick view trails, but recent momentum is clear.
    const recent = [
      ...Array(1).fill(2), ...Array(9).fill(1),   // oldest 10: 90% ODD
      ...Array(5).fill(2), ...Array(5).fill(1),  // next 10: 50% ODD
      ...Array(4).fill(2), ...Array(6).fill(1),  // next 10: 60% ODD
      ...Array(8).fill(2), ...Array(12).fill(1), // newest 20: 60% ODD
    ];
    // Rebuild the first segment so the full 50-tick ODD share is 48%.
    recent.splice(0, 10, ...Array(9).fill(2), ...Array(1).fill(1));
    const values = [...Array(950).fill(2), ...recent];
    const momentum = getParityMomentum(values, "ODD");
    expect(momentum?.window20Share).toBe(0.6);
    expect(momentum?.window30Share).toBeCloseTo(0.6, 5);
    expect(momentum?.window40Share).toBeCloseTo(0.575, 5);
    expect(momentum?.window50Share).toBe(0.48);
    expect(momentum?.momentumScore).toBeGreaterThan(0);
    expect(momentum?.gaining).toBe(true);
    expect(hasAdaptiveParityReversal("EVEN", values)).toBe(true);
  });

  it("does not switch on incomplete samples", () => {
    expect(hasAdaptiveParityReversal("EVEN", Array(999).fill(1))).toBe(false);
  });
});
