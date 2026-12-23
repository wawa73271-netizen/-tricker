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

/** Use the 1,000-tick majority as a starting reference; a near tie is normal. */
export function getInitialParityLeader(values: readonly number[]): ParitySide | null {
  if (values.length < 1_000) return null;
  const sample = values.slice(-1_000);
  const even = sample.filter(value => value % 2 === 0).length;
  const odd = sample.length - even;
  if (even === odd) return null;
  return even > odd ? "EVEN" : "ODD";
}

/** A complete sample is enough to establish a starting side unless exactly tied. */
export function hasMinimumParityImbalance(values: readonly number[], _minimumGap = 0): boolean {
  return getInitialParityLeader(values) !== null;
}

function sideShare(values: readonly number[], side: ParitySide): number {
  if (!values.length) return 0;
  return values.filter(value => (value % 2 === 0 ? "EVEN" : "ODD") === side).length / values.length;
}

export type ParityMomentum = {
  side: ParitySide;
  window20Share: number;
  window30Share: number;
  window40Share: number;
  window50Share: number;
  /** Percentage-point change: newest 20 ticks versus the preceding 30. */
  changePp: number;
  /** Weighted momentum score, centered at zero; positive favours this side. */
  momentumScore: number;
  gaining: boolean;
};

/**
 * Score all four nested rolling windows as correlated, multi-scale views of
 * the same recent tick stream (not four independent confirmations).
 * The newest 20 ticks carry the most weight; 30 and 40 add trend context;
 * 20, 30, and 40 must each favour the candidate; 50 is context only.
 */
export function getParityMomentum(
  values: readonly number[],
  side: ParitySide,
): ParityMomentum | null {
  if (values.length < 1_000) return null;
  const window20 = values.slice(-20);
  const window30 = values.slice(-30);
  const window40 = values.slice(-40);
  const window50 = values.slice(-50);
  if (window20.length !== 20 || window30.length !== 30 ||
      window40.length !== 40 || window50.length !== 50) return null;

  const window20Share = sideShare(window20, side);
  const window30Share = sideShare(window30, side);
  const window40Share = sideShare(window40, side);
  const window50Share = sideShare(window50, side);
  const preceding30Share = sideShare(values.slice(-50, -20), side);
  const changePp = (window20Share - preceding30Share) * 100;

  // Use every displayed window explicitly. These nested windows overlap,
  // so weights express multi-scale influence, not independent probabilities.
  // Keep the weighted score for display/diagnostics; 50 is not a qualification gate.
  const momentumScore = 100 * (
    0.40 * (window20Share - 0.5) +
    0.30 * (window30Share - 0.5) +
    0.20 * (window40Share - 0.5) +
    0.10 * (window50Share - 0.5)
  );

  return {
    side,
    window20Share,
    window30Share,
    window40Share,
    window50Share,
    changePp,
    momentumScore,
    // Require agreement from 20/30/40 plus positive acceleration.
    // The 50-tick window is supporting context only and cannot veto the shift.
    gaining: window20Share > 0.5 && window30Share > 0.5 &&
      window40Share > 0.5 && changePp > 0,
  };
}

/**
 * AUTO may change direction when 20/30/40 all favour the candidate and
 * the newest 20 improve against the preceding 30. The 50-tick window is
 * supporting context only; it does not veto an emerging reversal. The 1,000-tick sample is only the
 * starting reference and does not veto a live momentum shift.
 */
export function hasAdaptiveParityReversal(
  lockedSide: ParitySide,
  values: readonly number[],
): boolean {
  if (values.length < 1_000) return false;
  const candidate: ParitySide = lockedSide === "EVEN" ? "ODD" : "EVEN";
  return getParityMomentum(values, candidate)?.gaining === true;
}
