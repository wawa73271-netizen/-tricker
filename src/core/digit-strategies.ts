import type { DigitSide, OverUnderSide, DigitComparisonSide } from "./deriv-trading";
import { getInitialParityLeader, getParityMomentum, hasAdaptiveParityReversal } from "./even-odd-intelligence";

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

export type GreenBlueMomentum = {
  green: { digit: number; side: OverUnderSide; previousShare: number; currentShare: number; changePp: number; trend: "GAINING" | "LOSING" | "STABLE" };
  blue: { digit: number; side: OverUnderSide; previousShare: number; currentShare: number; changePp: number; trend: "GAINING" | "LOSING" | "STABLE" };
  status: "STRONG_OVER" | "STRONG_UNDER" | "GREEN_DOMINANT_OVER" | "GREEN_DOMINANT_UNDER" | "CONFLICT" | "MIXED" | "COLLECTING";
  direction: OverUnderSide | null;
};

/**
 * Ranks digits by frequency in the available portion of the latest 1,000 ticks.
 * The display becomes available at 100 ticks. Momentum compares the newest
 * 50 ticks with the preceding 50; Green/Blue rank changes do not change digit identity.
 */
export function getGreenBlueMomentum(values: readonly number[]): GreenBlueMomentum {
  if (values.length < 100) {
    const empty = { digit: 0, side: "UNDER_5" as const, previousShare: 0, currentShare: 0, changePp: 0, trend: "STABLE" as const };
    return { green: empty, blue: { ...empty }, status: "COLLECTING", direction: null };
  }
  const baseline = values.slice(-1_000);
  const counts = Array(10).fill(0) as number[];
  baseline.forEach(digit => { counts[digit] += 1; });
  const ranked = counts.map((count, digit) => ({ digit, count }))
    .sort((a, b) => b.count - a.count || a.digit - b.digit);
  const latest = values.slice(-50);
  const previous = values.slice(-100, -50);
  const measure = (digit: number) => {
    const currentShare = latest.filter(value => value === digit).length / 50 * 100;
    const previousShare = previous.filter(value => value === digit).length / 50 * 100;
    const changePp = currentShare - previousShare;
    return {
      digit,
      side: classifyOverUnderDigit(digit),
      previousShare,
      currentShare,
      changePp,
      trend: changePp > 0 ? "GAINING" as const : changePp < 0 ? "LOSING" as const : "STABLE" as const,
    };
  };
  const green = measure(ranked[0].digit);
  const blue = measure(ranked[1].digit);
  let status: GreenBlueMomentum["status"] = "MIXED";
  let direction: OverUnderSide | null = null;
  if (green.trend === "GAINING" && blue.trend === "GAINING") {
    if (green.side === blue.side) {
      direction = green.side;
      status = direction === "OVER_4" ? "STRONG_OVER" : "STRONG_UNDER";
    } else {
      status = "CONFLICT";
    }
  } else if (green.trend === "GAINING" && blue.trend === "LOSING" && green.side !== blue.side) {
    direction = green.side;
    status = direction === "OVER_4" ? "GREEN_DOMINANT_OVER" : "GREEN_DOMINANT_UNDER";
  }
  return { green, blue, status, direction };
}

/** Baseline and rolling momentum windows used by Live Intelligence and the automatic entry floor. */
export const ENTRY_MOMENTUM_WINDOWS = [1_000, 200, 100, 50, 40, 30, 20] as const;

export type MomentumFloorAssessment = {
  ready: boolean;
  minimumPercent: number;
  unavailableWindows: number[];
  failures: Array<{ window: number; percent: number }>;
};

/**
 * Check the selected contract side against every displayed rolling momentum
 * window. A purchase is eligible only when the 1,000-tick baseline and all six
 * rolling windows are available and every selected-side share is at least the
 * strategy-specific floor. Even/Odd defaults to 40%; Over/Under defaults to 42%.
 * Exactly the configured floor passes; any value below it fails.
 */
export function assessEntryMomentumFloor(
  values: readonly number[],
  side: DigitSide | OverUnderSide,
  minimumPercent = side === "EVEN" || side === "ODD" ? 40 : 42,
): MomentumFloorAssessment {
  const unavailableWindows: number[] = [];
  const failures: Array<{ window: number; percent: number }> = [];
  for (const size of ENTRY_MOMENTUM_WINDOWS) {
    const sample = values.slice(-size);
    if (sample.length !== size) {
      unavailableWindows.push(size);
      continue;
    }
    const matches = sample.filter(digit => {
      if (side === "EVEN" || side === "ODD") {
        return (digit % 2 === 0 ? "EVEN" : "ODD") === side;
      }
      return classifyOverUnderDigit(digit) === side;
    }).length;
    const percent = matches / size * 100;
    if (percent < minimumPercent) failures.push({ window: size, percent });
  }
  return { ready: unavailableWindows.length === 0, minimumPercent, unavailableWindows, failures };
}

export type SideMomentum = {
  window20Share: number; window30Share: number; window40Share: number; window50Share: number;
  window100Share: number; window200Share: number; changePp: number; gaining: boolean;
};

/** Independent Over/Under momentum: OVER_4 means digits 5–9; UNDER_5 means 0–4. */
export function getOverUnderMomentum(values: readonly number[], side: OverUnderSide): SideMomentum | null {
  if (values.length < 50) return null;
  const share = (sample: readonly number[]) => sample.filter(digit => classifyOverUnderDigit(digit) === side).length / sample.length;
  const windows = (size: number) => share(values.slice(-size));
  const window20Share = windows(20), window30Share = windows(30), window40Share = windows(40), window50Share = windows(50);
  const window100Share = values.length >= 100 ? windows(100) : window50Share;
  const window200Share = values.length >= 200 ? windows(200) : window100Share;
  const preceding30 = values.slice(-50, -20);
  const changePp = (window20Share - share(preceding30)) * 100;
  return { window20Share, window30Share, window40Share, window50Share, window100Share, window200Share,
    changePp, gaining: window20Share > 0.5 };
}

function confirmTwoTickEntry<T extends DigitSide | OverUnderSide>(
  lockedSide: T,
  values: readonly number[],
  leader: T | "BALANCED" | null | undefined,
  classify: (digit: number) => T,
  requireLeaderAgreement = true,
  requireFiftyLead = true,
): boolean {
  // The 2-tick pattern is the only streak length with an additional
  // 10-tick and 50-tick majority confirmation.
  const ten = values.slice(-10);
  const fifty = values.slice(-50);
  if (ten.length < 10 || (requireFiftyLead && fifty.length < 50)) return false;
  const hasLead = (digits: readonly number[]) =>
    digits.filter(value => classify(value) === lockedSide).length > digits.length / 2;
  return hasLead(ten) && (!requireFiftyLead || hasLead(fifty)) &&
    (!requireLeaderAgreement || leader === lockedSide);
}

/**
 * Confirm a Both-mode Even/Odd direction change when the candidate side is
 * above 50% in the newest 20 and newest 30 ticks and its newest-20 share is
 * at least its preceding-30 share. Manual-side behavior is handled separately.
 */
function hasConfirmedParityReversal(
  lockedSide: DigitSide,
  values: readonly number[],
): boolean {
  return hasAdaptiveParityReversal(lockedSide, values);
}

function evaluate<T extends DigitSide | OverUnderSide>(
  input: CommonInput<T>,
  classify: (digit: number) => T,
  validLeader: (leader: CommonInput<T>["leader"]) => leader is T,
  options: { guardParityReversal?: boolean; guardOverUnderReversal?: boolean; returnTouchEntry?: boolean; allowAdaptiveDirectionChanges?: boolean } = {},
): Decision<T> {
  let lockedSide = input.selectedSide ?? input.lockedSide;
  const initialParityLeader = options.guardParityReversal === true ? getInitialParityLeader(input.values) : null;
  const effectiveLeader = options.guardParityReversal === true ? initialParityLeader : input.leader;
  if (!lockedSide && (options.guardParityReversal === true
    ? initialParityLeader !== null
    : input.ready && validLeader(input.leader))) {
    lockedSide = (effectiveLeader as T);
  }
  if (!lockedSide) return { lockedSide: null, streak: input.streak, shouldBuy: false };

  const currentSide = classify(input.digit);
  const allowAdaptiveDirectionChanges = options.allowAdaptiveDirectionChanges !== false;
  const adaptiveParity = allowAdaptiveDirectionChanges && options.guardParityReversal === true &&
    input.selectedSide === null &&
    (lockedSide === "EVEN" || lockedSide === "ODD");
  const candidateParity = adaptiveParity
    ? (lockedSide === "EVEN" ? "ODD" : "EVEN") as DigitSide
    : null;
  const candidateParityMomentum = candidateParity
    ? getParityMomentum(input.values, candidateParity)
    : null;
  const reversalConfirmed = adaptiveParity &&
    (hasConfirmedParityReversal(lockedSide as DigitSide, input.values) ||
      (candidateParityMomentum !== null &&
        candidateParityMomentum.window20Share > 0.5 &&
        candidateParityMomentum.changePp > 0));
  const adaptiveOverUnder = allowAdaptiveDirectionChanges && options.guardOverUnderReversal === true && input.selectedSide === null &&
    (lockedSide === "OVER_4" || lockedSide === "UNDER_5");
  const oppositeOverUnder = adaptiveOverUnder
    ? (lockedSide === "OVER_4" ? "UNDER_5" : "OVER_4") as OverUnderSide
    : null;
  const overUnderReversalConfirmed = adaptiveOverUnder && oppositeOverUnder !== null &&
    getOverUnderMomentum(input.values, oppositeOverUnder)?.gaining === true;

  // Evaluate the first return tick on the locked side after the configured opposite-side streak.
  if (options.returnTouchEntry === true) {
    let switchedThisTick = false;
    if (reversalConfirmed || overUnderReversalConfirmed) {
      const newSide = (lockedSide === "EVEN" ? "ODD" : lockedSide === "ODD" ? "EVEN" :
        lockedSide === "OVER_4" ? "UNDER_5" : "OVER_4") as T;
      if (newSide !== lockedSide) {
        lockedSide = newSide;
        switchedThisTick = true;
      }
    }
    const oppositeSide = (lockedSide === "EVEN" ? "ODD" : lockedSide === "ODD" ? "EVEN" : lockedSide === "OVER_4" ? "UNDER_5" : "OVER_4") as T;
    if (currentSide === lockedSide) {
      const qualifiedReturn = !switchedThisTick &&
        input.streak.side === oppositeSide &&
        input.streak.count === input.entryCount;
      // This function checks the opposite-streak / first-return pattern. The caller
      // applies the Over/Under Green/Blue conflict rule and the strategy-specific selected-
      // side floor across all six displayed windows before any automatic purchase.
      // Even/Odd also applies its own return-tick confirmation.
      const isOverUnderSide = lockedSide === "OVER_4" || lockedSide === "UNDER_5";
      const parityMomentum = (lockedSide === "EVEN" || lockedSide === "ODD")
        ? getParityMomentum(input.values, lockedSide as DigitSide)
        : null;
      const selectedSideGaining = isOverUnderSide
        ? true
        : parityMomentum !== null && (
            options.allowAdaptiveDirectionChanges !== false
              ? parityMomentum.window20Share >= 0.5 &&
                parityMomentum.window30Share > 0.5 &&
                parityMomentum.changePp >= 0
              : input.selectedSide !== null
                ? parityMomentum.gaining
                : parityMomentum.window20Share > 0.5 &&
                  parityMomentum.window30Share > 0.5 &&
                  parityMomentum.changePp >= 0
          );
      const confirmed = qualifiedReturn && selectedSideGaining;
      return { lockedSide, streak: { side: null, count: 0 }, shouldBuy: confirmed };
    }
    const count = !switchedThisTick && input.streak.side === currentSide
      ? input.streak.count + 1
      : 1;
    return { lockedSide, streak: { side: currentSide, count }, shouldBuy: false };
  }

  // Once the adaptive rule confirms a reversal, update the selected direction.
  // Start counting its entry streak only when a subsequent tick belongs to it.
  if (reversalConfirmed) {
    const newSide = (lockedSide === "EVEN" ? "ODD" : "EVEN") as T;
    const count = currentSide === newSide
      ? (input.streak.side === currentSide ? input.streak.count + 1 : 1)
      : 0;
    const streak = count > 0 ? { side: newSide, count } : { side: null, count: 0 };
    if (count !== input.entryCount) {
      return { lockedSide: newSide, streak, shouldBuy: false };
    }
    const confirmed = input.entryCount !== 2 ||
      confirmTwoTickEntry(newSide, input.values, effectiveLeader, classify, false);
    return { lockedSide: newSide, streak, shouldBuy: confirmed };
  }

  if (currentSide === lockedSide) {
    // After an adaptive switch, retain the gaining-side streak across ticks until
    // the configured opposite-streak length is reached.
    if (adaptiveParity && input.streak.side === currentSide && input.streak.count > 0) {
      const count = input.streak.count + 1;
      const streak = { side: currentSide, count };
      const confirmed = count === input.entryCount && (input.entryCount !== 2 ||
        confirmTwoTickEntry(lockedSide, input.values, effectiveLeader, classify, !adaptiveParity));
      return { lockedSide, streak, shouldBuy: confirmed };
    }
    return { lockedSide, streak: { side: currentSide, count: 0 }, shouldBuy: false };
  }
  const count = input.streak.side === currentSide ? input.streak.count + 1 : 1;
  const streak = { side: currentSide, count };
  if (count !== input.entryCount) return { lockedSide, streak, shouldBuy: false };

  if (input.entryCount === 2) {
    return {
      lockedSide,
      streak,
      shouldBuy: confirmTwoTickEntry(lockedSide, input.values, effectiveLeader, classify),
    };
  }

  // Preserve a manually selected side. Adaptive Even/Odd direction changes are
  // evaluated by the Both-mode rule above.
  return { lockedSide, streak, shouldBuy: true };
}

/** Evaluate Even/Odd entry patterns, return-tick confirmation, and Both-mode adaptive direction changes. Historical payout eligibility is checked by the purchase controller. */
export function evaluateEvenOddEntry(input: CommonInput<DigitSide>, allowAdaptiveDirectionChanges = true): Decision<DigitSide> {
  return evaluate(
    input,
    digit => digit % 2 === 0 ? "EVEN" : "ODD",
    (leader): leader is DigitSide => leader === "EVEN" || leader === "ODD",
    { guardParityReversal: true, returnTouchEntry: true, allowAdaptiveDirectionChanges },
  );
}

/** Deriv DIGITOVER barrier 4 wins on 5–9; DIGITUNDER barrier 5 wins on 0–4. */
export function classifyOverUnderDigit(digit: number): OverUnderSide {
  if (!Number.isInteger(digit) || digit < 0 || digit > 9) throw new RangeError("Digit must be an integer from 0 to 9.");
  return digit > 4 ? "OVER_4" : "UNDER_5";
}

/** Independent Over 4 / Under 5 direction and entry rules. */
export function evaluateOverUnderEntry(input: CommonInput<OverUnderSide>, allowAdaptiveDirectionChanges = true): Decision<OverUnderSide> {
  return evaluate(
    input,
    classifyOverUnderDigit,
    (leader): leader is OverUnderSide => leader === "OVER_4" || leader === "UNDER_5",
    { guardOverUnderReversal: true, returnTouchEntry: true, allowAdaptiveDirectionChanges },
  );
}

export type DigitComparisonStreak = { side: "OPPOSITE" | null; count: number };
export type DigitComparisonDecision = { streak: DigitComparisonStreak; shouldBuy: boolean };

/** Trigger Matches/Differs after the configured run of the opposite outcome. */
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
