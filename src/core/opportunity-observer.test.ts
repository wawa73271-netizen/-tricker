import { describe, expect, it } from "vitest";
import { OpportunityObserver } from "./opportunity-observer";

const step = (observer: OpportunityObserver, digits: number[], sequence: number) =>
  observer.observe({
    marketSymbol: "R_75",
    digit: digits[digits.length - 1],
    quote: String(digits[digits.length - 1]),
    observedAt: new Date(Date.UTC(2026, 11, 27, 0, 0, sequence)).toISOString(),
    tickSequence: sequence,
    values: digits,
  });

describe("Even/Odd sequence research", () => {
  it("records only the exact 2-, 3-, or 4-tick streak at the first return touch", () => {
    for (const streakLength of [2, 3, 4] as const) {
      const observer = new OpportunityObserver();
      const values = [...Array(streakLength).fill(1), 2];
      let result = { candidates: [], events: [] } as ReturnType<OpportunityObserver["observe"]>;
      values.forEach((_, index) => {
        result = step(observer, values.slice(0, index + 1), index + 1);
      });
      expect(result.candidates.map(candidate => candidate.trigger_count)).toEqual([streakLength]);
      const detected = result.events.find(event => event.eventType === "opportunity_detected");
      expect(detected?.payload.streak_classification).toBe("EXACT_LENGTH");
    }
  });


  it("records a six-tick continuation sequence as OOEEEE", () => {
    const observer = new OpportunityObserver();
    step(observer,[1],1);
    step(observer,[1,3],2);
    step(observer,[1,3,1],3);
    step(observer,[1,3,1,3],4);
    step(observer,[1,3,1,3,2],5);
    step(observer,[1,3,1,3,2,4],6);
    step(observer,[1,3,1,3,2,4,6],7);
    const complete = step(observer,[1,3,1,3,2,4,6,8],8).events
      .filter(event=>event.payload.sequence_only===true);
    expect(complete).toHaveLength(1);
    expect(complete[0].payload.trigger_count).toBe(4);
    expect(complete[0].payload.sequence_pattern_6==="OOEEEE").toBe(true);
    expect(complete[0].payload.outcome==="WIN").toBe(true);
  });

  it("captures the full Even/Odd entry snapshot and seeds momentum from the initial 1,000 ticks", () => {
    const observer = new OpportunityObserver();
    const baseline = Array(1_000).fill(1);
    baseline[997] = 2;
    observer.reset(baseline);
    const values = [...baseline, 2];
    const result = observer.observe({
      marketSymbol: "R_75",
      digit: 2,
      quote: "123.42",
      observedAt: new Date(Date.UTC(2026, 11, 27, 0, 0, 1_001)).toISOString(),
      tickSequence: 1_001,
      values,
    });
    const detected = result.events.find(event =>
      event.eventType === "opportunity_detected" &&
      event.payload.strategy === "EVEN_ODD" &&
      event.payload.direction === "EVEN" &&
      event.payload.trigger_count === 2
    );
    expect(detected).toBeDefined();
    const snapshot = detected!.payload.feature_snapshot as Record<string, any>;
    expect(Object.keys(snapshot.windows)).toEqual([
      "5", "10", "15", "20", "30", "40", "50", "100", "200", "500",
    ]);
    expect(snapshot.baseline_1000.selected_pct).toBe(0.2);
    expect(snapshot.baseline_1000.rate_pp_per_tick).toBe(0.1);
    expect(snapshot.digit_distribution).toHaveLength(10);
    expect(snapshot.parity_sequence_last_1000).toHaveLength(1_000);
    expect(snapshot.parity_sequence_last_200).toHaveLength(200);
    expect(snapshot.parity_sequence_last_64).toHaveLength(64);
    expect(snapshot.green_blue.green).toBeDefined();
    expect(snapshot.green_blue.blue).toBeDefined();
  });
  it("distinguishes OOEEEE from OOEOEO while retaining the first next-tick result", () => {
    const observer = new OpportunityObserver();
    step(observer,[1],1);
    step(observer,[1,3],2);
    step(observer,[1,3,1],3);
    step(observer,[1,3,1,3],4);
    const touch = step(observer,[1,3,1,3,2],5);
    expect(touch.candidates.map(item=>item.trigger_count)).toEqual([4]);
    const first = step(observer,[1,3,1,3,2,1],6).events;
    expect(first.filter(event=>event.payload.sequence_only!==true).every(event=>event.payload.outcome==="LOSS")).toBe(true);
    step(observer,[1,3,1,3,2,1,2],7);
    const complete = step(observer,[1,3,1,3,2,1,2,1],8).events.filter(event=>event.payload.sequence_only===true);
    expect(complete).toHaveLength(1);
    expect(complete[0].payload.trigger_count).toBe(4);
    expect(complete[0].payload.sequence_pattern_6==="OOEOEO").toBe(true);
  });
});
