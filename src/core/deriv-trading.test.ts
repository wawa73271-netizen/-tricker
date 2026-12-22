import { describe, expect, it } from "vitest";
import { getDigitContractSpec } from "./deriv-trading";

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
