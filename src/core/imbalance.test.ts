import { describe, expect, it } from "vitest";
import { extractFinalDigit, TickWindow, WINDOW_SIZE } from "./imbalance";

describe("TickWindow", () => {
  it("does not publish percentages before 1000 ticks", () => {
    const window = new TickWindow();
    for (let i = 0; i < 999; i++) window.pushDigit(i % 10);
    expect(window.snapshot().ready).toBe(false);
    expect(window.snapshot().evenOdd).toBeNull();
  });

  it("calculates parity and over/under from the same 1000 ticks", () => {
    const window = new TickWindow();
    for (let i = 0; i < WINDOW_SIZE; i++) window.pushDigit(i % 10);
    const result = window.snapshot();
    expect(result.ready).toBe(true);
    expect(result.evenOdd?.counts).toEqual({ EVEN: 500, ODD: 500 });
    expect(result.evenOdd?.leader).toBe("BALANCED");
    expect(result.overUnder?.counts).toEqual({ OVER_4: 500, UNDER_5: 500 });
  });

  it("keeps only the latest 1000 digits", () => {
    const window = new TickWindow();
    for (let i = 0; i < WINDOW_SIZE; i++) window.pushDigit(0);
    window.pushDigit(1);
    expect(window.size).toBe(WINDOW_SIZE);
    expect(window.snapshot().evenOdd?.counts).toEqual({ EVEN: 999, ODD: 1 });
  });

  it("extracts the last displayed decimal digit without numeric conversion", () => {
    expect(extractFinalDigit("123.4500")).toBe(0);
    expect(extractFinalDigit("98.7")).toBe(7);
  });
});
