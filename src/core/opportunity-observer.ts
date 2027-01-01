export type ResearchStrategy = "EVEN_ODD" | "OVER_UNDER";
export type ResearchDirection = "EVEN" | "ODD" | "OVER_4" | "UNDER_5";
export type OpportunityCandidate = {
  candidate_id: string;
  strategy: ResearchStrategy;
  direction: ResearchDirection;
  trigger_count: 2 | 3 | 4;
  tick_sequence: number;
  observed_at: string;
};
export type OpportunityEvent = { eventType: string; payload: Record<string, unknown>; eventAt: string };
type PendingCandidate = OpportunityCandidate & {
  quote: string; latest_digit: number; sequenceBeforeTouch: string; sequenceAtTouch: string;
  digitsAtTouch: number[]; followupDigits: number[]; firstOutcomeAt?: string;
  firstOutcomeDigit?: number; firstOutcomeQuote?: string; firstOutcomeTickSequence?: number;
};
type TickInput = { marketSymbol: string; digit: number; quote: string; observedAt: string; tickSequence: number; values: readonly number[] };
type WindowFeature = { sample_size: number; selected_count: number; selected_pct: number | null; opposite_pct: number | null; rate_pp_per_tick: number | null; opposite_rate_pp_per_tick: number | null; relative_momentum_gap_pp_per_tick: number | null; acceleration_pp_per_tick2: number | null };
const EVEN_ODD_WINDOWS = [5, 10, 15, 20, 30, 40, 50, 100, 200, 500] as const;
const EVEN_ODD_SIZES = [...EVEN_ODD_WINDOWS, 1_000] as const;
const OVER_UNDER_SIZES = [5, 10, 20, 30, 40, 50, 100, 150, 200, 1_000] as const;
const sideFor = (strategy: ResearchStrategy, digit: number): ResearchDirection =>
  strategy === "EVEN_ODD" ? (digit % 2 === 0 ? "EVEN" : "ODD") : (digit > 4 ? "OVER_4" : "UNDER_5");
const opposite = (direction: ResearchDirection): ResearchDirection =>
  direction === "EVEN" ? "ODD" : direction === "ODD" ? "EVEN" : direction === "OVER_4" ? "UNDER_5" : "OVER_4";
const isSelected = (strategy: ResearchStrategy, direction: ResearchDirection, digit: number) =>
  sideFor(strategy, digit) === direction;
const paritySequence = (digits: readonly number[]) => digits.map(value => value % 2 === 0 ? "E" : "O").join("");

export class OpportunityObserver {
  private pending: PendingCandidate[] = [];
  private previousShare = new Map<string, number>();
  private previousRate = new Map<string, number>();
  private lastTickAt = 0;

  reset(initialValues: readonly number[] = []): void {
    this.pending = [];
    this.previousShare.clear();
    this.previousRate.clear();
    this.lastTickAt = 0;
    for (const direction of ["EVEN", "ODD"] as const) {
      for (const size of EVEN_ODD_SIZES) {
        const sample = initialValues.slice(-size);
        if (!sample.length) continue;
        const selectedCount = sample.filter(value => isSelected("EVEN_ODD", direction, value)).length;
        this.previousShare.set("EVEN_ODD:" + direction + ":" + size, selectedCount / sample.length * 100);
      }
    }
  }

  observe(input: TickInput): { candidates: OpportunityCandidate[]; events: OpportunityEvent[] } {
    const { digit, quote, observedAt, tickSequence, values } = input;
    const events: OpportunityEvent[] = [];
    const tickTime = Date.parse(observedAt);
    const tickIntervalMs = this.lastTickAt && tickTime > this.lastTickAt ? tickTime - this.lastTickAt : null;
    if (tickTime) this.lastTickAt = tickTime;

    const stillPending: PendingCandidate[] = [];
    for (const pending of this.pending) {
      if (pending.followupDigits.length === 0) {
        pending.firstOutcomeAt = observedAt;
        pending.firstOutcomeDigit = digit;
        pending.firstOutcomeQuote = quote;
        pending.firstOutcomeTickSequence = tickSequence;
      }
      pending.followupDigits.push(digit);
      const firstOutcomeDigit = pending.firstOutcomeDigit!;
      const result = isSelected(pending.strategy, pending.direction, firstOutcomeDigit) ? "WIN" : "LOSS";
      const baseOutcome = {
        candidate_id: pending.candidate_id,
        strategy: pending.strategy,
        direction: pending.direction,
        trigger_count: pending.trigger_count,
        outcome_type: "SIMULATED_NEXT_TICK",
        outcome: result,
        candidate_tick_sequence: pending.tick_sequence,
        outcome_tick_sequence: pending.firstOutcomeTickSequence!,
        outcome_digit: firstOutcomeDigit,
        outcome_quote: pending.firstOutcomeQuote,
        ticks_to_outcome: pending.firstOutcomeTickSequence! - pending.tick_sequence,
        model: "first_market_tick_after_return_touch",
        sequence_before_touch: pending.sequenceBeforeTouch,
        sequence_at_touch: pending.sequenceAtTouch,
        parity_transition: result === "WIN" ? "SELECTED_SIDE_CONTINUED" : "OPPOSITE_SIDE_CONTINUED",
      };
      if (pending.followupDigits.length === 1) {
        events.push({
          eventType: "opportunity_outcome",
          eventAt: pending.firstOutcomeAt!,
          payload: { ...baseOutcome, sequence_after_outcome: paritySequence(values.slice(-64)) },
        });
      }
      if (pending.followupDigits.length >= 3) {
        const sequencePattern6 = paritySequence([
          ...pending.digitsAtTouch.slice(-3),
          ...pending.followupDigits.slice(0, 3),
        ]);
        events.push({
          eventType: "opportunity_outcome",
          eventAt: observedAt,
          payload: {
            ...baseOutcome, sequence_only: true,
            sequence_after_3_ticks: paritySequence([...pending.digitsAtTouch, ...pending.followupDigits.slice(0, 3)]),
            sequence_pattern_6: sequencePattern6,
            sequence_followup_3: paritySequence(pending.followupDigits.slice(0, 3)),
            sequence_completed_at: observedAt,
            sequence_completion_tick_sequence: tickSequence,
          },
        });
      } else {
        stillPending.push(pending);
      }
    }
    this.pending = stillPending;

    const featureFor = (strategy: ResearchStrategy, direction: ResearchDirection) => {
      const windows: Record<string, WindowFeature> = {};
      let baseline1000: WindowFeature | null = null;
      for (const size of strategy === "EVEN_ODD" ? EVEN_ODD_SIZES : OVER_UNDER_SIZES) {
        const sample = values.slice(-size);
        const selectedCount = sample.filter(value => isSelected(strategy, direction, value)).length;
        const selectedPct = sample.length ? selectedCount / sample.length * 100 : null;
        const key = strategy + ":" + direction + ":" + size;
        const prior = this.previousShare.get(key);
        const rate = selectedPct !== null && prior !== undefined ? selectedPct - prior : null;
        const previousRate = this.previousRate.get(key);
        const acceleration = rate !== null && previousRate !== undefined ? rate - previousRate : null;
        if (selectedPct !== null) this.previousShare.set(key, selectedPct);
        if (rate !== null) this.previousRate.set(key, rate);
        const feature: WindowFeature = {
          sample_size: sample.length,
          selected_count: selectedCount,
          selected_pct: selectedPct === null ? null : Number(selectedPct.toFixed(3)),
          opposite_pct: selectedPct === null ? null : Number((100 - selectedPct).toFixed(3)),
          rate_pp_per_tick: rate === null ? null : Number(rate.toFixed(5)),
          opposite_rate_pp_per_tick: rate === null ? null : Number((-rate).toFixed(5)),
          relative_momentum_gap_pp_per_tick: rate === null ? null : Number((2 * rate).toFixed(5)),
          acceleration_pp_per_tick2: acceleration === null ? null : Number(acceleration.toFixed(5)),
        };
        if (size === 1_000) baseline1000 = feature;
        else windows[String(size)] = feature;
      }

      const counts = Array(10).fill(0) as number[];
      values.slice(-1_000).forEach(value => { if (Number.isInteger(value) && value >= 0 && value <= 9) counts[value] += 1; });
      const ranked = counts.map((count, value) => ({ digit: value, count })).sort((a, b) => b.count - a.count || a.digit - b.digit);
      const previous50 = values.slice(-100, -50);
      const latest50 = values.slice(-50);
      const strongDigits = ranked.slice(0, 2).map((item, index) => {
        const before = previous50.length ? previous50.filter(value => value === item.digit).length / previous50.length * 100 : null;
        const now = latest50.length ? latest50.filter(value => value === item.digit).length / latest50.length * 100 : null;
        return {
          rank: index + 1,
          digit: item.digit,
          side: sideFor(strategy, item.digit),
          count_1000: item.count,
          previous_50_pct: before === null ? null : Number(before.toFixed(3)),
          latest_50_pct: now === null ? null : Number(now.toFixed(3)),
          change_pp: before === null || now === null ? null : Number((now - before).toFixed(3)),
          trend: before === null || now === null ? "COLLECTING" : now > before ? "GAINING" : now < before ? "LOSING" : "STABLE",
        };
      });
      const bothSameSide = strongDigits.length === 2 && strongDigits[0].side === strongDigits[1].side;
      const bothGaining = strongDigits.length === 2 && strongDigits.every(item => item.trend === "GAINING");
      const digitDistribution = strategy === "EVEN_ODD" ? counts.map((count, value) => {
        const previousCount = previous50.filter(item => item === value).length;
        const latestCount = latest50.filter(item => item === value).length;
        const previousPct = previous50.length ? previousCount / previous50.length * 100 : null;
        const latestPct = latest50.length ? latestCount / latest50.length * 100 : null;
        return {
          digit: value, side: sideFor(strategy, value), count_1000: count,
          share_1000_pct: values.length ? Number((count / Math.min(values.length, 1_000) * 100).toFixed(3)) : null,
          previous_50_count: previousCount, latest_50_count: latestCount,
          previous_50_pct: previousPct === null ? null : Number(previousPct.toFixed(3)),
          latest_50_pct: latestPct === null ? null : Number(latestPct.toFixed(3)),
          change_pp: previousPct === null || latestPct === null ? null : Number((latestPct - previousPct).toFixed(3)),
        };
      }) : null;
      return {
        windows,
        baseline_1000: baseline1000,
        green_blue: {
          green: strongDigits[0] ?? null,
          blue: strongDigits[1] ?? null,
          status: bothGaining && bothSameSide ? "STRONG_SAME_SIDE" : bothGaining ? "CONFLICT" : "MIXED",
        },
        ...(strategy === "EVEN_ODD" ? {
          digit_distribution: digitDistribution,
          parity_sequence_last_64: paritySequence(values.slice(-64)),
          parity_sequence_last_200: paritySequence(values.slice(-200)),
          parity_sequence_last_1000: paritySequence(values.slice(-1_000)),
        } : {}),
      };
    };

    // Update every side's rolling rates on every captured tick, not only when
    // an opportunity appears. This keeps rate and acceleration truly per-tick.
    const featureSnapshots = new Map<string, ReturnType<typeof featureFor>>();
    for (const strategy of ["EVEN_ODD"] as const) {
      const directions = strategy === "EVEN_ODD" ? ["EVEN", "ODD"] as const : ["OVER_4", "UNDER_5"] as const;
      for (const direction of directions) {
        featureSnapshots.set(strategy + ":" + direction, featureFor(strategy, direction));
      }
    }

    const candidates: OpportunityCandidate[] = [];
    for (const strategy of ["EVEN_ODD"] as const) {
      const direction = sideFor(strategy, digit);
      const oppositeDirection = opposite(direction);
      let oppositeStreak = 0;
      for (let index = values.length - 2; index >= 0; index -= 1) {
        if (sideFor(strategy, values[index]) !== oppositeDirection) break;
        oppositeStreak += 1;
      }
      if (oppositeStreak < 2) continue;
      const features = featureSnapshots.get(strategy + ":" + direction)!;
      for (const triggerCount of [2, 3, 4] as const) {
        if (oppositeStreak !== triggerCount) continue;
        const candidate: OpportunityCandidate = {
          candidate_id: crypto.randomUUID(),
          strategy,
          direction,
          trigger_count: triggerCount,
          tick_sequence: tickSequence,
          observed_at: observedAt,
        };
        candidates.push(candidate);
        const sequenceBeforeTouch = paritySequence(values.slice(-65, -1));
        const sequenceAtTouch = paritySequence(values.slice(-64));
        this.pending.push({
          ...candidate, quote, latest_digit: digit, sequenceBeforeTouch, sequenceAtTouch,
          digitsAtTouch: values.slice(-6), followupDigits: [],
        });
        events.push({
          eventType: "opportunity_detected",
          eventAt: observedAt,
          payload: {
            ...candidate,
            market_symbol: input.marketSymbol,
            market_digit: digit,
            market_quote: quote,
            opposite_streak_length: oppositeStreak,
            opposite_side: oppositeDirection,
            sequence_before_touch: sequenceBeforeTouch,
            sequence_at_touch: sequenceAtTouch,
            recent_parity_sequence: paritySequence(values.slice(-64)),
            opposite_streak_sequence: paritySequence(values.slice(-(oppositeStreak + 1), -1)),
            feature_snapshot: {
              ...features,
              tick_interval_ms: tickIntervalMs,
              tick_rate_per_second: tickIntervalMs && tickIntervalMs > 0 ? Number((1_000 / tickIntervalMs).toFixed(4)) : null,
              sample_ready_1000: values.length >= 1_000,
              captured_tick_count: values.length,
            },
            observer_version: 2,
            streak_classification: "EXACT_LENGTH",
            window_semantics: "Each rolling window includes the trigger tick; the 1,000-tick baseline is separate.",
          },
        });
      }
    }
    return { candidates, events };
  }
}
