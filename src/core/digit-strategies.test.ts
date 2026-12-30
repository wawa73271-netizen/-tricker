import { describe, expect, it } from "vitest";
import { assessEntryMomentumFloor, classifyOverUnderDigit, evaluateEvenOddEntry, evaluateOverUnderEntry, evaluateDigitComparisonEntry, getGreenBlueMomentum, type StrategyStreak, type DigitComparisonStreak } from "./digit-strategies";
import type { DigitSide, OverUnderSide } from "./deriv-trading";

const emptyEO: StrategyStreak<DigitSide> = { side: null, count: 0 };
const emptyOU: StrategyStreak<OverUnderSide> = { side: null, count: 0 };
function gainingEvenValues(): number[] {
  // Keep the 1,000-tick baseline ODD while making the recent 20/30/40
  // windows favour EVEN and the newest 20 stronger than its preceding 30.
  const preceding20 = [...Array(10).fill(1), ...Array(8).fill(2), ...Array(2).fill(1)];
  const preceding10 = [...Array(4).fill(2), ...Array(6).fill(1)];
  const newest16 = [...Array(11).fill(2), ...Array(5).fill(1)];
  return [...Array(950).fill(1), ...preceding20, ...preceding10, ...newest16, 1, 1, 1, 2];
}

function gainingOddValues(): number[] {
  return gainingEvenValues().map(digit => digit % 2 === 0 ? 1 : 2);
}


describe("independent digit entry strategies", () => {
  it("classifies the Over 4 / Under 5 boundary exactly", () => {
    expect(classifyOverUnderDigit(4)).toBe("UNDER_5");
    expect(classifyOverUnderDigit(5)).toBe("OVER_4");
    expect(classifyOverUnderDigit(0)).toBe("UNDER_5");
    expect(classifyOverUnderDigit(9)).toBe("OVER_4");
    expect(() => classifyOverUnderDigit(10)).toThrow();
  });

  it("signals an Over/Under purchase on the first return digit after the configured opposite streak", () => {
    let streak = emptyOU;
    let lockedSide: OverUnderSide | null = null;
    for (const digit of [2, 3, 4]) {
      const decision = evaluateOverUnderEntry({
        digit, entryCount: 3, selectedSide: null, lockedSide, streak,
        ready: true, leader: "OVER_4", values: Array(100).fill(8),
      });
      lockedSide = decision.lockedSide;
      streak = decision.streak;
      expect(decision.shouldBuy).toBe(false);
    }
    const returned = evaluateOverUnderEntry({
      digit: 8, entryCount: 3, selectedSide: null, lockedSide, streak,
      ready: true, leader: "OVER_4", values: Array(100).fill(8),
    });
    expect(returned.lockedSide).toBe("OVER_4");
    expect(returned.shouldBuy).toBe(true);
  });
  it("locks Even/Odd to its own leader and signals after the configured opposite streak", () => {
    const first = evaluateEvenOddEntry({
      digit: 1, entryCount: 3, selectedSide: null, lockedSide: null, streak: emptyEO,
      ready: true, leader: "EVEN", values: Array(1_000).fill(2),
    });
    expect(first.lockedSide).toBe("EVEN");
    expect(first.streak).toEqual({ side: "ODD", count: 1 });
    const second = evaluateEvenOddEntry({
      digit: 3, entryCount: 3, selectedSide: null, lockedSide: first.lockedSide, streak: first.streak,
      ready: true, leader: "EVEN", values: Array(1_000).fill(2),
    });
    const third = evaluateEvenOddEntry({
      digit: 5, entryCount: 3, selectedSide: null, lockedSide: second.lockedSide, streak: second.streak,
      ready: true, leader: "EVEN", values: Array(1_000).fill(2),
    });
    expect(third.shouldBuy).toBe(false);
    const returned = evaluateEvenOddEntry({
      digit: 2, entryCount: 3, selectedSide: null, lockedSide: third.lockedSide, streak: third.streak,
      ready: true, leader: "EVEN", values: gainingEvenValues(),
    });
    expect(returned.shouldBuy).toBe(true);
  });


  it("switches direction and waits for the opposite run followed by a return touch", () => {
    const values = [...Array(950).fill(2), ...Array(12).fill(1), ...Array(18).fill(2), ...Array(14).fill(1), ...Array(6).fill(2)];
    const decision = evaluateEvenOddEntry({
      digit: 1, entryCount: 3, selectedSide: null, lockedSide: "EVEN",
      streak: { side: "ODD", count: 2 }, ready: true, leader: "EVEN", values,
    });
    expect(decision.lockedSide).toBe("ODD");
    expect(decision.streak).toEqual({ side: null, count: 0 });
    expect(decision.shouldBuy).toBe(false);
  });

  it("waits for an opposite EVEN run and then an ODD return after adaptive switch", () => {
    const reversalValues = [...Array(950).fill(2), ...Array(12).fill(1), ...Array(18).fill(2), ...Array(14).fill(1), ...Array(6).fill(2)];
    const switched = evaluateEvenOddEntry({
      digit: 1, entryCount: 3, selectedSide: null, lockedSide: "EVEN",
      streak: emptyEO, ready: true, leader: "EVEN", values: reversalValues,
    });
    expect(switched.lockedSide).toBe("ODD");
    expect(switched.streak).toEqual({ side: null, count: 0 });
    const first = evaluateEvenOddEntry({
      digit: 2, entryCount: 3, selectedSide: null, lockedSide: switched.lockedSide,
      streak: switched.streak, ready: true, leader: "ODD", values: gainingOddValues(),
    });
    const second = evaluateEvenOddEntry({
      digit: 4, entryCount: 3, selectedSide: null, lockedSide: first.lockedSide,
      streak: first.streak, ready: true, leader: "ODD", values: gainingOddValues(),
    });
    const third = evaluateEvenOddEntry({
      digit: 6, entryCount: 3, selectedSide: null, lockedSide: second.lockedSide,
      streak: second.streak, ready: true, leader: "ODD", values: gainingOddValues(),
    });
    expect(third.shouldBuy).toBe(false);
    const returned = evaluateEvenOddEntry({
      digit: 3, entryCount: 3, selectedSide: null, lockedSide: third.lockedSide,
      streak: third.streak, ready: true, leader: "ODD", values: gainingOddValues(),
    });
    expect(returned.shouldBuy).toBe(true);
  });

  it("switches direction on confirmed reversal even if the current tick is still on the old side", () => {
    const values = [...Array(950).fill(2), ...Array(12).fill(1), ...Array(18).fill(2), ...Array(14).fill(1), ...Array(6).fill(2)];
    const decision = evaluateEvenOddEntry({
      digit: 2, entryCount: 3, selectedSide: null, lockedSide: "EVEN",
      streak: emptyEO, ready: true, leader: "EVEN", values,
    });
    expect(decision.lockedSide).toBe("ODD");
    expect(decision.streak).toEqual({ side: "EVEN", count: 1 });
    expect(decision.shouldBuy).toBe(false);
  });

  it("requires fast 30/20 momentum as well as 50/40 support for an AUTO shift", () => {
    const tail = [
      ...[1, 1, 1, 1, 1, 1, 2, 2, 2, 2],
      ...[1, 1, 1, 1, 1, 1, 2, 2, 2, 2],
      ...[1, 1, 1, 1, 1, 2, 2, 2, 2, 2],
      ...Array(10).fill(1),
      ...Array(10).fill(2),
    ];
    const values = [...Array(950).fill(2), ...tail];
    const decision = evaluateEvenOddEntry({
      digit: 2, entryCount: 3, selectedSide: null, lockedSide: "EVEN",
      streak: emptyEO, ready: true, leader: "EVEN", values,
    });
    expect(decision.lockedSide).toBe("EVEN");
  });

  it("does not change a manually selected Even/Odd direction", () => {
    const values = gainingEvenValues();
    const decision = evaluateEvenOddEntry({
      digit: 1, entryCount: 3, selectedSide: "EVEN", lockedSide: "EVEN",
      streak: { side: "ODD", count: 2 }, ready: true, leader: "ODD", values,
    });
    expect(decision.lockedSide).toBe("EVEN");
    expect(decision.shouldBuy).toBe(false);
    const returned = evaluateEvenOddEntry({
      digit: 2, entryCount: 3, selectedSide: "EVEN", lockedSide: "EVEN",
      streak: decision.streak, ready: true, leader: "ODD", values,
    });
    expect(returned.shouldBuy).toBe(true);
  });

  it("keeps the SWI Even/Odd direction fixed when adaptive switching is disabled", () => {
    const values = [...Array(950).fill(2), ...Array(12).fill(1), ...Array(18).fill(2), ...Array(14).fill(1), ...Array(6).fill(2)];
    const decision = evaluateEvenOddEntry({
      digit: 1, entryCount: 3, selectedSide: null, lockedSide: "EVEN", streak: emptyEO,
      ready: true, leader: "EVEN", values,
    }, false);
    expect(decision.lockedSide).toBe("EVEN");
    expect(decision.streak).toEqual({ side: "ODD", count: 1 });
    expect(decision.shouldBuy).toBe(false);
  });

  it("keeps the SWI Over/Under direction fixed when adaptive switching is disabled", () => {
    const values = [...Array(80).fill(2), ...Array(20).fill(8)];
    const decision = evaluateOverUnderEntry({
      digit: 8, entryCount: 3, selectedSide: null, lockedSide: "UNDER_5", streak: emptyOU,
      ready: true, leader: "OVER_4", values,
    }, false);
    expect(decision.lockedSide).toBe("UNDER_5");
    expect(decision.streak).toEqual({ side: "OVER_4", count: 1 });
    expect(decision.shouldBuy).toBe(false);
  });

  it("keeps Over/Under direction and streak independent from Even/Odd", () => {
    const evenOdd = evaluateEvenOddEntry({
      digit: 1, entryCount: 3, selectedSide: null, lockedSide: null, streak: emptyEO,
      ready: true, leader: "EVEN", values: Array(1_000).fill(2),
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
    const values = [...Array(999).fill(2), 1];
    const streak = evaluateEvenOddEntry({
      digit: 1, entryCount: 2, selectedSide: null, lockedSide: "EVEN",
      streak: { side: "ODD", count: 1 }, ready: true, leader: "EVEN", values,
    });
    expect(streak.shouldBuy).toBe(false);
    const returned = evaluateEvenOddEntry({
      digit: 2, entryCount: 2, selectedSide: null, lockedSide: "EVEN",
      streak: streak.streak, ready: true, leader: "EVEN", values: gainingEvenValues(),
    });
    expect(returned.shouldBuy).toBe(true);
  });

  it("allows an Over/Under two-tick return touch without parity-only 10/50 confirmation", () => {
    const decision = evaluateOverUnderEntry({
      digit: 3, entryCount: 2, selectedSide: "UNDER_5", lockedSide: "UNDER_5",
      streak: { side: "OVER_4", count: 2 }, ready: true, leader: "OVER_4",
      values: Array(60).fill(8),
    });
    expect(decision.shouldBuy).toBe(true);
  });

  it("allows Over/Under return touches when 20/30/40 momentum is mixed", () => {
    const decision = evaluateOverUnderEntry({
      digit: 3, entryCount: 3, selectedSide: "UNDER_5", lockedSide: "UNDER_5",
      streak: { side: "OVER_4", count: 3 }, ready: true, leader: "OVER_4",
      values: [...Array(40).fill(8), ...Array(10).fill(2)],
    });
    expect(decision.shouldBuy).toBe(true);
  });

  it("uses the newest 20 as the primary Over/Under direction signal", () => {
    const values = [...Array(80).fill(2), ...Array(20).fill(8)];
    const first = evaluateOverUnderEntry({
      digit: 8, entryCount: 2, selectedSide: null, lockedSide: "UNDER_5",
      streak: emptyOU, ready: true, leader: "UNDER_5", values,
    });
    expect(first.lockedSide).toBe("OVER_4");
  });
});

describe("digit comparison entry rules", () => {
  const empty: DigitComparisonStreak = { side: null, count: 0 };
  const values = Array(50).fill(4);
  it("triggers Matches after the configured consecutive non-matches", () => {
    const first = evaluateDigitComparisonEntry({ digit: 7, matchDigit: 0, selectedSide: "MATCHES", entryCount: 3, streak: empty, values });
    const second = evaluateDigitComparisonEntry({ digit: 4, matchDigit: 0, selectedSide: "MATCHES", entryCount: 3, streak: first.streak, values });
    const third = evaluateDigitComparisonEntry({ digit: 9, matchDigit: 0, selectedSide: "MATCHES", entryCount: 3, streak: second.streak, values });
    expect(third.shouldBuy).toBe(true);
  });
  it("triggers Differs after the configured consecutive matches with 10/50 confirmation", () => {
    const first = evaluateDigitComparisonEntry({ digit: 5, matchDigit: 5, selectedSide: "DIFFERS", entryCount: 2, streak: empty, values: Array(50).fill(5) });
    const second = evaluateDigitComparisonEntry({ digit: 5, matchDigit: 5, selectedSide: "DIFFERS", entryCount: 2, streak: first.streak, values: Array(50).fill(5) });
    expect(second.shouldBuy).toBe(true);
  });
  it("resets the opposite streak when the target outcome occurs", () => {
    const result = evaluateDigitComparisonEntry({ digit: 3, matchDigit: 3, selectedSide: "MATCHES", entryCount: 3, streak: { side: "OPPOSITE", count: 2 }, values });
    expect(result).toEqual({ streak: { side: null, count: 0 }, shouldBuy: false });
  });
  it("requires 10/50 trend agreement for a two-tick Matches signal", () => {
    const result = evaluateDigitComparisonEntry({ digit: 7, matchDigit: 0, selectedSide: "MATCHES", entryCount: 2, streak: { side: "OPPOSITE", count: 1 }, values });
    expect(result.shouldBuy).toBe(true);
    const rejected = evaluateDigitComparisonEntry({ digit: 7, matchDigit: 0, selectedSide: "MATCHES", entryCount: 2, streak: { side: "OPPOSITE", count: 1 }, values: Array(50).fill(0) });
    expect(rejected.shouldBuy).toBe(false);
  });
});

describe("Even/Odd return-touch entry protection", () => {
  it("does not buy from O O E E O O E O E O E for a 3-ODD trigger", () => {
    const sequence = [1, 3, 2, 4, 1, 3, 2, 1, 2, 1, 2];
    let streak: StrategyStreak<DigitSide> = emptyEO;
    let lockedSide: DigitSide | null = "EVEN";
    const buys: number[] = [];
    for (const digit of sequence) {
      const decision = evaluateEvenOddEntry({
        digit, entryCount: 3, selectedSide: "EVEN", lockedSide, streak,
        ready: true, leader: "EVEN", values: gainingEvenValues(),
      });
      lockedSide = decision.lockedSide;
      streak = decision.streak;
      if (decision.shouldBuy) buys.push(digit);
    }
    expect(buys).toEqual([]);
  });

  it.each([2, 3, 4] as const)("buys on the first EVEN after exactly %i ODD ticks", entryCount => {
    let streak: StrategyStreak<DigitSide> = emptyEO;
    let lockedSide: DigitSide | null = "EVEN";
    for (let i = 0; i < entryCount; i += 1) {
      const decision = evaluateEvenOddEntry({
        digit: 1 + 2 * (i % 4), entryCount, selectedSide: "EVEN", lockedSide, streak,
        ready: true, leader: "EVEN", values: Array(1_000).fill(2),
      });
      lockedSide = decision.lockedSide;
      streak = decision.streak;
      expect(decision.shouldBuy).toBe(false);
    }
    const returned = evaluateEvenOddEntry({
      digit: 2, entryCount, selectedSide: "EVEN", lockedSide, streak,
      ready: true, leader: "EVEN", values: gainingEvenValues(),
    });
    expect(returned.shouldBuy).toBe(true);
  });
});


describe("return-touch momentum protection", () => {
  it("blocks an EVEN purchase when the return touch arrives but EVEN is not gaining", () => {
    const decision = evaluateEvenOddEntry({
      digit: 2, entryCount: 3, selectedSide: "EVEN", lockedSide: "EVEN",
      streak: { side: "ODD", count: 3 }, ready: true, leader: "ODD",
      values: [...Array(996).fill(1), 1, 1, 1, 2],
    });
    expect(decision.shouldBuy).toBe(false);
    expect(decision.lockedSide).toBe("EVEN");
    expect(decision.streak).toEqual({ side: null, count: 0 });
  });

  it("allows an EVEN purchase when 20/30/40 favour EVEN and newest 20 accelerate", () => {
    const values = gainingEvenValues();
    const decision = evaluateEvenOddEntry({
      digit: 2, entryCount: 3, selectedSide: "EVEN", lockedSide: "EVEN",
      streak: { side: "ODD", count: 3 }, ready: true, leader: "ODD", values,
    });
    expect(decision.shouldBuy).toBe(true);
  });

  it("allows a normal Run return touch when the 40-tick share is exactly 50% but 20/30 momentum confirms", () => {
    const values = [
      ...Array(950).fill(1),
      ...Array(10).fill(1),
      ...Array(4).fill(2), ...Array(6).fill(1),
      ...Array(4).fill(2), ...Array(6).fill(1),
      ...Array(12).fill(2), ...Array(8).fill(1),
    ];
    const evenShare = (size: number) => values.slice(-size).filter(digit => digit % 2 === 0).length / size;
    expect(evenShare(20)).toBe(0.6);
    expect(evenShare(30)).toBeCloseTo(16 / 30);
    expect(evenShare(40)).toBe(0.5);

    const manual = evaluateEvenOddEntry({
      digit: 2, entryCount: 3, selectedSide: "EVEN", lockedSide: "EVEN",
      streak: { side: "ODD", count: 3 }, ready: true, leader: "ODD", values,
    });
    const automatic = evaluateEvenOddEntry({
      digit: 2, entryCount: 3, selectedSide: null, lockedSide: "EVEN",
      streak: { side: "ODD", count: 3 }, ready: true, leader: "ODD", values,
    });
    expect(manual.shouldBuy).toBe(true);
    expect(automatic.shouldBuy).toBe(true);
  });

  it("allows an ODD purchase when 20/30/40 favour ODD and newest 20 accelerate", () => {
    const values = gainingOddValues();
    const decision = evaluateEvenOddEntry({
      digit: 1, entryCount: 3, selectedSide: "ODD", lockedSide: "ODD",
      streak: { side: "EVEN", count: 3 }, ready: true, leader: "EVEN", values,
    });
    expect(decision.shouldBuy).toBe(true);
  });

  it("does not let the 50-tick window veto a valid recent momentum entry", () => {
    const values = gainingEvenValues();
    expect(values.slice(-50).filter(digit => digit % 2 === 0).length / 50).toBeLessThan(0.5);
    const decision = evaluateEvenOddEntry({
      digit: 2, entryCount: 3, selectedSide: "EVEN", lockedSide: "EVEN",
      streak: { side: "ODD", count: 3 }, ready: true, leader: "ODD", values,
    });
    expect(decision.shouldBuy).toBe(true);
  });
});


describe("Green/Blue strongest digit momentum", () => {
  const baseWithLeaders = (greenDigit: number, blueDigit: number, greenCount = 120, blueCount = 120) => {
    const remainingDigits = Array.from({ length: 10 }, (_, digit) => digit)
      .filter(digit => digit !== greenDigit && digit !== blueDigit);
    const remainingCounts = Array(remainingDigits.length).fill(Math.floor((900 - greenCount - blueCount) / remainingDigits.length));
    for (let i = 0; i < (900 - greenCount - blueCount) % remainingDigits.length; i += 1) {
      remainingCounts[i] += 1;
    }
    return [
      ...Array(greenCount).fill(greenDigit),
      ...Array(blueCount).fill(blueDigit),
      ...remainingDigits.flatMap((digit, index) => Array(remainingCounts[index]).fill(digit)),
    ];
  };
  const spread = (exclude: number[], length: number) => {
    const digits = Array.from({ length: 10 }, (_, digit) => digit).filter(digit => !exclude.includes(digit));
    return Array.from({ length }, (_, index) => digits[index % digits.length]);
  };

  it("marks two gaining strongest digits on the same side as strong", () => {
    const values = [
      ...baseWithLeaders(7, 8),
      ...Array(5).fill(7), ...Array(5).fill(8), ...spread([7, 8], 40),
      ...Array(20).fill(7), ...Array(20).fill(8), ...spread([7, 8], 10),
    ];
    const result = getGreenBlueMomentum(values);
    expect(result.green.digit).toBe(7);
    expect(result.blue.digit).toBe(8);
    expect(result.status).toBe("STRONG_OVER");
    expect(result.direction).toBe("OVER_4");
  });
  it("avoids when Green and Blue are both gaining on different sides", () => {
    const values = [
      ...baseWithLeaders(2, 7),
      ...Array(5).fill(2), ...Array(5).fill(7), ...spread([2, 7], 40),
      ...Array(20).fill(2), ...Array(20).fill(7), ...spread([2, 7], 10),
    ];
    const result = getGreenBlueMomentum(values);
    expect(result.green.digit).toBe(2);
    expect(result.blue.digit).toBe(7);
    expect(result.status).toBe("CONFLICT");
    expect(result.direction).toBeNull();
  });
  it("treats gaining Green and falling Blue on opposite sides as Green dominance", () => {
    const values = [
      ...baseWithLeaders(7, 2, 130, 110),
      ...Array(5).fill(7), ...Array(20).fill(2), ...spread([2, 7], 25),
      ...Array(25).fill(7), ...Array(5).fill(2), ...spread([2, 7], 20),
    ];
    const result = getGreenBlueMomentum(values);
    expect(result.green.digit).toBe(7);
    expect(result.blue.digit).toBe(2);
    expect(result.status).toBe("GREEN_DOMINANT_OVER");
    expect(result.direction).toBe("OVER_4");
  });
  it("collects enough history before classifying momentum", () => {
    expect(getGreenBlueMomentum(Array(99).fill(1)).status).toBe("COLLECTING");
  });
});


describe("strategy-specific selected-side momentum floors", () => {
  const exactFloorSample = () => {
    const chunks = [
      ...[4, 4, 4, 4, 4, 4, 4, 4, 4, 6],
      ...[4, 4, 4, 4, 5],
      ...[4, 4, 4, 4, 5],
    ];
    return [
      ...Array(400).fill(2),
      ...Array(400).fill(1),
      ...chunks.flatMap(count => [...Array(count).fill(2), ...Array(10 - count).fill(1)]),
    ];
  };

  it("passes when every Even/Odd monitored window is at least 40 percent", () => {
    const result = assessEntryMomentumFloor(exactFloorSample(), "EVEN");
    expect(result.ready).toBe(true);
    expect(result.failures).toEqual([]);
    expect(result.unavailableWindows).toEqual([]);
  });

  it("blocks when an Even/Odd monitored window falls below 40 percent", () => {
    const values = exactFloorSample();
    // The final chunk ends with five odd digits; lower the newest-20
    // selected share by changing two of its final EVEN digits.
    values[values.length - 7] = 1;
    values[values.length - 8] = 1;
    const result = assessEntryMomentumFloor(values, "EVEN");
    expect(result.ready).toBe(true);
    expect(result.failures.some(item => item.window === 20 && item.percent < 40)).toBe(true);
  });

  it("keeps the Over/Under default floor at 42 percent", () => {
    const values = exactFloorSample();
    values[values.length - 1] = 1;
    const result = assessEntryMomentumFloor(values, "OVER_4");
    expect(result.minimumPercent).toBe(42);
  });

  it("uses a 40 percent default for Even/Odd", () => {
    expect(assessEntryMomentumFloor(exactFloorSample(), "EVEN").minimumPercent).toBe(40);
  });

  it("requires every monitored window to be available before allowing a purchase", () => {
    const result = assessEntryMomentumFloor(Array(199).fill(2), "EVEN");
    expect(result.ready).toBe(false);
    expect(result.unavailableWindows).toContain(1_000);
  });

  it("calculates Over/Under independently from an Even-heavy parity sample", () => {
    const values = Array(200).fill(2);
    expect(assessEntryMomentumFloor(values, "EVEN").failures).toEqual([]);
    const over = assessEntryMomentumFloor(values, "OVER_4");
    expect(over.failures).toHaveLength(6);
    expect(over.unavailableWindows).toEqual([1_000]);
  });
});

