import { describe, expect, it } from "vitest";
import { getDigitContractSpec, calculateDigitComparisonExpectedValue, PurchaseOutcomeUnknownError } from "./deriv-trading";

describe("Deriv digit contract mapping", () => {
  it.each([
    ["EVEN", "DIGITEVEN", undefined],
    ["ODD", "DIGITODD", undefined],
    ["OVER_4", "DIGITOVER", "4"],
    ["UNDER_5", "DIGITUNDER", "5"],
  ] as const)("maps %s to its exact Deriv contract and barrier", (side, contractType, barrier) => {
    expect(getDigitContractSpec(side)).toEqual({
      side, contractType, ...(barrier ? { barrier } : {}),
    });
  });
});

describe("Deriv digit comparison contract mapping", () => {
  it("maps Matches and Differs to the selected digit barrier", () => {
    expect(getDigitContractSpec("MATCHES", 0)).toEqual({ side: "MATCHES", contractType: "DIGITMATCH", barrier: "0" });
    expect(getDigitContractSpec("DIFFERS", 9)).toEqual({ side: "DIFFERS", contractType: "DIGITDIFF", barrier: "9" });
  });
  it("rejects a missing or invalid comparison digit", () => {
    expect(() => getDigitContractSpec("MATCHES")).toThrow();
    expect(() => getDigitContractSpec("DIFFERS", 10)).toThrow();
  });
});

describe("Matches/Differs expected-value calculation", () => {
  it("uses the observed match frequency for Matches and its complement for Differs", () => {
    const matches = calculateDigitComparisonExpectedValue("MATCHES", 100, 1_000, 1, 9);
    const differs = calculateDigitComparisonExpectedValue("DIFFERS", 100, 1_000, 1, 1.2);
    expect(matches.estimatedWinProbability).toBeCloseTo(0.1);
    expect(matches.expectedProfit).toBeCloseTo(-0.1);
    expect(differs.estimatedWinProbability).toBeCloseTo(0.9);
    expect(differs.expectedProfit).toBeCloseTo(0.08);
  });

  it("rejects invalid probabilities and quotes", () => {
    expect(() => calculateDigitComparisonExpectedValue("MATCHES", 1_001, 1_000, 1, 2)).toThrow();
    expect(() => calculateDigitComparisonExpectedValue("DIFFERS", 100, 1_000, 0, 2)).toThrow();
  });
});


describe("ambiguous purchase outcomes", () => {
  it("marks a buy timeout or interrupted acknowledgement as unknown, not rejected", () => {
    const error = new PurchaseOutcomeUnknownError("buy");
    expect(error.name).toBe("PurchaseOutcomeUnknownError");
    expect(error.code).toBe("PURCHASE_OUTCOME_UNKNOWN");
    expect(error.message).toContain("outcome is unknown");
    expect(error.message).toContain("before attempting another purchase");
  });
});
