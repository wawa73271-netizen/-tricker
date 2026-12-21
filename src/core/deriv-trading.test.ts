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
