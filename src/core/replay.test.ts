import { describe, expect, it } from "vitest";
import { parseHistoricalCsv, replayHistoricalTicks } from "./replay";

describe("historical CSV parser", () => {
  it("parses epoch and decimal quote columns, including quoted fields", () => {
    const ticks = parseHistoricalCsv('epoch,quote,note\n100,"123.4500","first, tick"\n101,98.7,next');
    expect(ticks).toEqual([{ epoch: 100, quote: "123.4500" }, { epoch: 101, quote: "98.7" }]);
  });

  it("accepts ISO timestamps and converts them to Unix seconds", () => {
    const ticks = parseHistoricalCsv("time,price\\n2026-12-21T00:00:00Z,12.3");
    expect(ticks[0].epoch).toBe(1797811200);
  });

  it("rejects missing columns and out-of-order timestamps", () => {
    expect(() => parseHistoricalCsv("date,value\n1,2")).toThrow(/headers/);
    expect(() => parseHistoricalCsv("epoch,quote\n2,1.1\n1,1.2")).toThrow(/out of order/);
  });
});

describe("historical replay", () => {
  it("withholds results until 1000 ticks and then emits a row per subsequent tick", () => {
    const ticks = Array.from({ length: 1002 }, (_, i) => ({
      epoch: 1000 + Math.floor(i / 10),
      quote: "100." + (i % 10),
    }));
    const result = replayHistoricalTicks(ticks);
    expect(result.totalTicks).toBe(1002);
    expect(result.ignoredWarmupTicks).toBe(999);
    expect(result.usableTicks).toBe(3);
    expect(result.rows[0].evenPercent).toBe(50);
    expect(result.rows[0].over4Percent).toBe(50);
  });
});
