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

/**
 * Detect an automatic Even/Odd direction shift from the four short momentum
 * windows. The 50- and 40-tick windows must both favor the new side; at least
 * one of the faster 30- or 20-tick windows must show a clearer majority.
 * The 1,000-tick sample establishes the initial direction only: it must not
 * veto a live reversal. This check is used only for AUTO Even/Odd.
 */
export function hasAdaptiveParityReversal(
  lockedSide: ParitySide,
  values: readonly number[],
): boolean {
  if (values.length < 1_000) return false;
  const candidate: ParitySide = lockedSide === "EVEN" ? "ODD" : "EVEN";
  const last50 = values.slice(-50);
  const last40 = values.slice(-40);
  const last30 = values.slice(-30);
  const last20 = values.slice(-20);

  if (last50.length < 50 || last40.length < 40 ||
      last30.length < 30 || last20.length < 20) return false;

  const share50 = sideShare(last50, candidate);
  const share40 = sideShare(last40, candidate);
  const share30 = sideShare(last30, candidate);
  const share20 = sideShare(last20, candidate);

  return share50 > 0.5 &&
    share40 > 0.5 &&
    (share30 >= 0.53 || share20 >= 0.55);
}
