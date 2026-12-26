import { describe, expect, it } from "vitest";
import { buildParityResearchMetrics, buildRunResearchObservation } from "./run-research";

describe("Run research parity metrics", () => {
  it("calculates all seven windows for both parity sides", () => {
    const values = Array.from({ length: 1_000 }, (_, index) => index % 10);
    const metrics = buildParityResearchMetrics(values);
    expect(metrics.windows["1000"].ready).toBe(true);
    expect(metrics.windows["200"].ready).toBe(true);
    expect(metrics.windows["20"].ready).toBe(true);
    expect(metrics.parity_counts).toEqual({ EVEN: 500, ODD: 500 });
    expect(metrics.parity_percentages.EVEN).toBe(50);
    expect(metrics.parity_percentages.ODD).toBe(50);
  });

  it("recognizes the observed Odd clustering and interruption shapes", () => {
    const clustered = buildParityResearchMetrics([0, 2, 4, 1, 3, 5]);
    const interrupted = buildParityResearchMetrics([0, 2, 1, 4]);
    expect(clustered.pattern_state.ODD.pattern_type).toBe("CLUSTERED");
    expect(interrupted.pattern_state.ODD.pattern_type).toBe("INTERRUPTED");
  });

  it("counts clustered transitions and interrupted singleton runs in the 1,000-tick context", () => {
    const metrics = buildParityResearchMetrics([0, 2, 4, 1, 3, 5, 0, 2, 1, 4]);
    expect(metrics.run_statistics.ODD.clustered_transitions).toBe(1);
    expect(metrics.run_statistics.ODD.interrupted_singletons).toBe(1);
    expect(metrics.run_statistics.ODD.runs_2_plus).toBe(1);
    expect(metrics.run_statistics.ODD.run_length_counts["1"]).toBe(1);
  });

  it("classifies the symmetric Even patterns", () => {
    const clustered = buildParityResearchMetrics([1, 3, 5, 0, 2, 4]);
    const interrupted = buildParityResearchMetrics([1, 3, 0, 5]);
    expect(clustered.pattern_state.EVEN.pattern_type).toBe("CLUSTERED");
    expect(interrupted.pattern_state.EVEN.pattern_type).toBe("INTERRUPTED");
  });

  it("marks incomplete windows instead of treating missing ticks as zero", () => {
    const metrics = buildParityResearchMetrics([2, 4, 6]);
    expect(metrics.windows["1000"].ready).toBe(false);
    expect(metrics.windows["20"].sample_ticks).toBe(3);
    expect(metrics.windows["20"].even_percent).toBe(100);
    expect(metrics.data_quality.context_1000_ready).toBe(false);
  });

  it("attaches the live tick and Run conditions without changing them", () => {
    const observation = buildRunResearchObservation({
      values: [2, 7, 4],
      tick: { symbol: "R_50", quote: "123.47", epoch: 1_800_000_000 },
      runState: { paused: false, execution_mode: "FAST" },
      tickIntervalSeconds: 1,
    });
    expect(observation.market_symbol).toBe("R_50");
    expect(observation.final_digit).toBe(4);
    expect(observation.run_state).toEqual({ paused: false, execution_mode: "FAST" });
    expect(observation.tick_interval_seconds).toBe(1);
  });
});
