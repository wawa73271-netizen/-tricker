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
    expect(complete).toHaveLength(3);
    expect(complete.every(event=>event.payload.sequence_pattern_6==="OOEEEE")).toBe(true);
    expect(complete.every(event=>event.payload.outcome==="WIN")).toBe(true);
  });
  it("distinguishes OOEEEE from OOEOEO while retaining the first next-tick result", () => {
    const observer = new OpportunityObserver();
    step(observer,[1],1);
    step(observer,[1,3],2);
    step(observer,[1,3,1],3);
    step(observer,[1,3,1,3],4);
    const touch = step(observer,[1,3,1,3,2],5);
    expect(touch.candidates.map(item=>item.trigger_count)).toEqual([2,3,4]);
    const first = step(observer,[1,3,1,3,2,1],6).events;
    expect(first.filter(event=>event.payload.sequence_only!==true).every(event=>event.payload.outcome==="LOSS")).toBe(true);
    step(observer,[1,3,1,3,2,1,2],7);
    const complete = step(observer,[1,3,1,3,2,1,2,1],8).events.filter(event=>event.payload.sequence_only===true);
    expect(complete).toHaveLength(3);
    expect(complete.every(event=>event.payload.sequence_pattern_6==="OOEOEO")).toBe(true);
  });
});
