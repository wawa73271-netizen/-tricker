export type ParitySide = "EVEN" | "ODD";

export type ConditionalParityEstimate = {
  side: ParitySide;
  successes: number;
  samples: number;
  probability: number;
  lowerBound95: number;
};

/**
 * Estimate the next parity after an exact run of opposite-parity ticks.
 * Uses non-overlapping historical occurrences to reduce dependence between
 * adjacent observations. This is an empirical estimate, not a prediction.
 */
export function estimateConditionalParity(
  values: readonly number[],
  targetSide: ParitySide,
  oppositeStreak: 2 | 3 | 4,
): ConditionalParityEstimate {
  const oppositeSide: ParitySide = targetSide === "EVEN" ? "ODD" : "EVEN";
  let successes = 0;
  let samples = 0;
  for (let index = oppositeStreak; index < values.length; index += 1) {
    let matchesPattern = true;
    for (let offset = index - oppositeStreak; offset < index; offset += 1) {
      const side = values[offset] % 2 === 0 ? "EVEN" : "ODD";
      if (side !== oppositeSide) {
        matchesPattern = false;
        break;
      }
    }
    if (!matchesPattern) continue;
    samples += 1;
    if ((values[index] % 2 === 0 ? "EVEN" : "ODD") === targetSide) successes += 1;
    // Do not reuse ticks from this occurrence in the next observation.
    index += oppositeStreak;
  }
  const probability = samples ? successes / samples : 0;
  return {
    side: targetSide,
    successes,
    samples,
    probability,
    lowerBound95: wilsonLowerBound(successes, samples),
  };
}

/** Conservative 95% Wilson lower confidence bound for a binomial proportion. */
export function wilsonLowerBound(successes: number, samples: number, z = 1.96): number {
  if (!Number.isInteger(successes) || !Number.isInteger(samples) ||
      successes < 0 || samples < 0 || successes > samples) {
    throw new RangeError("Invalid binomial sample.");
  }
  if (samples === 0) return 0;
  const p = successes / samples;
  const z2 = z * z;
  const denominator = 1 + z2 / samples;
  const center = p + z2 / (2 * samples);
  const margin = z * Math.sqrt((p * (1 - p) / samples) + z2 / (4 * samples * samples));
  return Math.max(0, (center - margin) / denominator);
}

/** Return the 1,000-tick leader only when its lead is at least 3 percentage points. */
export function getInitialParityLeader(values: readonly number[]): ParitySide | null {
  if (values.length < 1_000) return null;
  const sample = values.slice(-1_000);
  const even = sample.filter(value => value % 2 === 0).length;
  const odd = sample.length - even;
  if (Math.abs(even - odd) / sample.length < 0.03) return null;
  return even > odd ? "EVEN" : "ODD";
}

/** Require a meaningful full-sample lead before Both establishes its first direction. */
export function hasMinimumParityImbalance(values: readonly number[], minimumGap = 0.03): boolean {
  if (values.length < 1_000) return false;
  const sample = values.slice(-1_000);
  const evenShare = sample.filter(value => value % 2 === 0).length / sample.length;
  return Math.abs(evenShare - 0.5) >= minimumGap / 2;
}

function sideShare(values: readonly number[], side: ParitySide): number {
  if (!values.length) return 0;
  return values.filter(value => (value % 2 === 0 ? "EVEN" : "ODD") === side).length / values.length;
}

/**
 * Hysteresis-based live reversal check. The 200-tick window carries most
 * weight; 100 ticks must support it; 50 ticks is a soft timing check.
 * A 1,000-tick sample is still required to establish the initial lock.
 */
export function hasAdaptiveParityReversal(
  lockedSide: ParitySide,
  values: readonly number[],
): boolean {
  if (values.length < 1_000) return false;
  const candidate: ParitySide = lockedSide === "EVEN" ? "ODD" : "EVEN";
  const last200 = values.slice(-200);
  const last100 = values.slice(-100);
  const last50 = values.slice(-50);
  const share200 = sideShare(last200, candidate);
  const share100 = sideShare(last100, candidate);
  const share50 = sideShare(last50, candidate);
  const recent200 = sideShare(last200.slice(100), candidate);
  const older200 = sideShare(last200.slice(0, 100), candidate);
  const recent100 = sideShare(last100.slice(50), candidate);
  const older100 = sideShare(last100.slice(0, 50), candidate);

  return share200 >= 0.54 &&
    share100 >= 0.53 &&
    share50 >= 0.48 &&
    recent200 - older200 >= 0.04 &&
    recent100 - older100 >= 0.02;
}
