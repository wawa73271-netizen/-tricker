import type { DigitSide, OverUnderSide, DigitComparisonSide } from "./deriv-trading";

export type StrategyStreak<T extends DigitSide | OverUnderSide = DigitSide | OverUnderSide> = { side: T | null; count: number };
type Decision<T extends DigitSide | OverUnderSide> = {
  lockedSide: T | null;
  streak: StrategyStreak<T>;
  shouldBuy: boolean;
};

type CommonInput<T extends DigitSide | OverUnderSide> = {
  digit: number;
  entryCount: 2 | 3 | 4;
  selectedSide: T | null;
  lockedSide: T | null;
  streak: StrategyStreak<T>;
  ready: boolean;
  leader: T | "BALANCED" | null | undefined;
  values: readonly number[];
};

function confirmTwoTickEntry<T extends DigitSide | OverUnderSide>(
  lockedSide: T,
  values: readonly number[],
  leader: T | "BALANCED" | null | undefined,
  classify: (digit: number) => T,
): boolean {
  const ten = values.slice(-10);
  const fifty = values.slice(-50);
  if (ten.length < 10 || fifty.length < 50) return false;
  const hasLead = (digits: readonly number[]) =>
    digits.filter(value => classify(value) === lockedSide).length > digits.length / 2;
  return hasLead(ten) && hasLead(fifty) && leader === lockedSide;
}

function evaluate<T extends DigitSide | OverUnderSide>(
  input: CommonInput<T>,
  classify: (digit: number) => T,
  validLeader: (leader: CommonInput<T>["leader"]) => leader is T,
): Decision<T> {
  let lockedSide = input.selectedSide ?? input.lockedSide;
  if (!lockedSide && input.ready && validLeader(input.leader)) lockedSide = input.leader;
  if (!lockedSide) return { lockedSide: null, streak: input.streak, shouldBuy: false };

  const currentSide = classify(input.digit);
  if (currentSide === lockedSide) {
    return { lockedSide, streak: { side: currentSide, count: 0 }, shouldBuy: false };
  }
  const count = input.streak.side === currentSide ? input.streak.count + 1 : 1;
  const streak = { side: currentSide, count };
  if (count !== input.entryCount) return { lockedSide, streak, shouldBuy: false };
  const shouldBuy = input.entryCount !== 2 ||
    confirmTwoTickEntry(lockedSide, input.values, input.leader, classify);
  return { lockedSide, streak, shouldBuy };
}

/** Original Even/Odd direction and entry rules, isolated from Over/Under. */
export function evaluateEvenOddEntry(input: CommonInput<DigitSide>): Decision<DigitSide> {
  return evaluate(
    input,
    digit => digit % 2 === 0 ? "EVEN" : "ODD",
    (leader): leader is DigitSide => leader === "EVEN" || leader === "ODD",
  );
}

/** Deriv DIGITOVER barrier 4 wins on 5–9; DIGITUNDER barrier 5 wins on 0–4. */
export function classifyOverUnderDigit(digit: number): OverUnderSide {
  if (!Number.isInteger(digit) || digit < 0 || digit > 9) throw new RangeError("Digit must be an integer from 0 to 9.");
  return digit > 4 ? "OVER_4" : "UNDER_5";
}

/** Independent Over 4 / Under 5 direction and entry rules. */
export function evaluateOverUnderEntry(input: CommonInput<OverUnderSide>): Decision<OverUnderSide> {
  return evaluate(
    input,
    classifyOverUnderDigit,
    (leader): leader is OverUnderSide => leader === "OVER_4" || leader === "UNDER_5",
  );
}


export type DigitComparisonStreak = { side: "OPPOSITE" | null; count: number };
export type DigitComparisonDecision = { streak: DigitComparisonStreak; shouldBuy: boolean };

/**
 * Trigger a selected Matches/Differs contract after the configured run of
 * the opposite outcome. MATCHES: consecutive non-matching digits.
 * DIFFERS: consecutive matching digits.
 */
export function evaluateDigitComparisonEntry(input: {
  digit: number;
  matchDigit: number;
  selectedSide: DigitComparisonSide;
  entryCount: 2 | 3 | 4;
  streak: DigitComparisonStreak;
  values: readonly number[];
}): DigitComparisonDecision {
  if (!Number.isInteger(input.digit) || input.digit < 0 || input.digit > 9) {
    throw new RangeError("Tick digit must be an integer from 0 to 9.");
  }
  if (!Number.isInteger(input.matchDigit) || input.matchDigit < 0 || input.matchDigit > 9) {
    throw new RangeError("Comparison digit must be an integer from 0 to 9.");
  }
  const isMatch = input.digit === input.matchDigit;
  const isOppositeOutcome = input.selectedSide === "MATCHES" ? !isMatch : isMatch;
  if (!isOppositeOutcome) return { streak: { side: null, count: 0 }, shouldBuy: false };
  const count = input.streak.side === "OPPOSITE" ? input.streak.count + 1 : 1;
  const recentTen = input.values.slice(-10);
  const recentFifty = input.values.slice(-50);
  const confirmed = input.entryCount !== 2 || (
    recentTen.length === 10 && recentFifty.length === 50 &&
    recentTen.filter(value => (input.selectedSide === "MATCHES" ? value !== input.matchDigit : value === input.matchDigit)).length > 5 &&
    recentFifty.filter(value => (input.selectedSide === "MATCHES" ? value !== input.matchDigit : value === input.matchDigit)).length > 25
  );
  return { streak: { side: "OPPOSITE", count }, shouldBuy: count === input.entryCount && confirmed };
}
