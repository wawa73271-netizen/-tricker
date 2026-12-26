export const RUN_RESEARCH_WINDOWS = [1_000, 200, 100, 50, 40, 30, 20] as const;

export type ResearchParitySide = "EVEN" | "ODD";
export type ResearchTick = { symbol: string; quote: string; epoch: number };

type RunResearchInput = {
  values: readonly number[];
  tick: ResearchTick;
  runState: Record<string, unknown>;
  tickIntervalSeconds?: number | null;
  receivedAt?: string;
};

function sideOf(digit: number): ResearchParitySide {
  return digit % 2 === 0 ? "EVEN" : "ODD";
}

function encodeRuns(values: readonly number[]) {
  const runs: Array<{ side: ResearchParitySide; length: number }> = [];
  for (const digit of values) {
    const side = sideOf(digit);
    const last = runs[runs.length - 1];
    if (last?.side === side) last.length += 1;
    else runs.push({ side, length: 1 });
  }
  return runs;
}

function classifyPattern(values: readonly number[], target: ResearchParitySide) {
  const runs = encodeRuns(values.slice(-30));
  const last = runs[runs.length - 1];
  const previous = runs[runs.length - 2];
  const third = runs[runs.length - 3];
  const opposite: ResearchParitySide = target === "EVEN" ? "ODD" : "EVEN";
  let patternType = "OTHER";
  if (last?.side === target && last.length >= 2 &&
      previous?.side === opposite && previous.length >= 2) {
    patternType = "CLUSTERED";
  } else if (last?.side === opposite && previous?.side === target &&
      third?.side === opposite && third.length >= 2) {
    patternType = "INTERRUPTED";
  } else if (last?.side === target && last.length === 1 &&
      previous?.side === opposite && previous.length >= 2) {
    patternType = "SINGLE_TARGET";
  }
  return {
    pattern_type: patternType,
    current_run_length: last?.side === target ? last.length : 0,
    preceding_opposite_run_length: previous?.side === opposite ? previous.length : 0,
    tail_runs: runs.slice(-5),
    tail_sequence: values.slice(-12).map(sideOf).map(side => side === "EVEN" ? "E" : "O").join(""),
  };
}

function currentStreak(values: readonly number[], side: ResearchParitySide) {
  let count = 0;
  for (let index = values.length - 1; index >= 0; index -= 1) {
    if (sideOf(values[index]) !== side) break;
    count += 1;
  }
  return count;
}

function getGreenBlue(values: readonly number[]) {
  if (values.length < 100) return { status: "COLLECTING", green: null, blue: null };
  const baseline = values.slice(-1_000);
  const counts = Array(10).fill(0) as number[];
  baseline.forEach(digit => { counts[digit] += 1; });
  const ranked = counts.map((count, digit) => ({ digit, count }))
    .sort((a, b) => b.count - a.count || a.digit - b.digit);
  const previous = values.slice(-100, -50);
  const latest = values.slice(-50);
  const measure = (digit: number) => {
    const currentShare = latest.filter(value => value === digit).length / 50 * 100;
    const previousShare = previous.filter(value => value === digit).length / 50 * 100;
    const changePp = currentShare - previousShare;
    return {
      digit,
      side: sideOf(digit),
      baseline_count: counts[digit],
      baseline_share: baseline.length ? counts[digit] / baseline.length * 100 : 0,
      previous_share: previousShare,
      current_share: currentShare,
      change_pp: changePp,
      trend: changePp > 0 ? "GAINING" : changePp < 0 ? "LOSING" : "STABLE",
    };
  };
  const green = measure(ranked[0].digit);
  const blue = measure(ranked[1].digit);
  let status = "MIXED";
  if (green.trend === "GAINING" && blue.trend === "GAINING") {
    status = green.side === blue.side
      ? (green.side === "EVEN" ? "STRONG_EVEN" : "STRONG_ODD")
      : "CONFLICT";
  } else if (green.trend === "GAINING" && blue.trend === "LOSING" && green.side !== blue.side) {
    status = green.side === "EVEN" ? "GREEN_DOMINANT_EVEN" : "GREEN_DOMINANT_ODD";
  }
  return { status, green, blue };
}

export function buildParityResearchMetrics(values: readonly number[]) {
  const valid = values.filter(value => Number.isInteger(value) && value >= 0 && value <= 9);
  const context = valid.slice(-1_000);
  const evenCount = context.filter(value => value % 2 === 0).length;
  const oddCount = context.length - evenCount;
  const windows = Object.fromEntries(RUN_RESEARCH_WINDOWS.map(size => {
    const sample = valid.slice(-size);
    const even = sample.filter(value => value % 2 === 0).length;
    const odd = sample.length - even;
    return [String(size), {
      requested_ticks: size,
      sample_ticks: sample.length,
      ready: sample.length === size,
      even_count: even,
      odd_count: odd,
      even_percent: sample.length ? even / sample.length * 100 : null,
      odd_percent: sample.length ? odd / sample.length * 100 : null,
    }];
  }));
  const digitCounts = Array(10).fill(0) as number[];
  context.forEach(value => { digitCounts[value] += 1; });
  const contextRuns = encodeRuns(context);
  const summarizeRuns = (side: ResearchParitySide) => {
    const opposite: ResearchParitySide = side === "EVEN" ? "ODD" : "EVEN";
    const sideRuns = contextRuns.filter(run => run.side === side);
    const lengthCounts: Record<string, number> = { "1": 0, "2": 0, "3": 0, "4": 0, "5_plus": 0 };
    for (const run of sideRuns) {
      const key = run.length >= 5 ? "5_plus" : String(run.length);
      lengthCounts[key] += 1;
    }
    const clusteredTransitions = contextRuns.filter((run, index) =>
      run.side === side && run.length >= 2 &&
      contextRuns[index - 1]?.side === opposite && contextRuns[index - 1].length >= 2
    ).length;
    const interruptedSingletons = contextRuns.filter((run, index) =>
      run.side === side && run.length === 1 &&
      contextRuns[index - 1]?.side === opposite && contextRuns[index - 1].length >= 2 &&
      contextRuns[index + 1]?.side === opposite
    ).length;
    return {
      total_runs: sideRuns.length,
      run_length_counts: lengthCounts,
      runs_2_plus: sideRuns.filter(run => run.length >= 2).length,
      runs_3_plus: sideRuns.filter(run => run.length >= 3).length,
      runs_4_plus: sideRuns.filter(run => run.length >= 4).length,
      runs_5_plus: sideRuns.filter(run => run.length >= 5).length,
      max_run_length: sideRuns.reduce((maximum, run) => Math.max(maximum, run.length), 0),
      clustered_transitions: clusteredTransitions,
      interrupted_singletons: interruptedSingletons,
    };
  };
  return {
    sample_size: valid.length,
    context_sample_size: context.length,
    parity_counts: { EVEN: evenCount, ODD: oddCount },
    parity_percentages: {
      EVEN: context.length ? evenCount / context.length * 100 : null,
      ODD: context.length ? oddCount / context.length * 100 : null,
    },
    windows,
    digit_counts: digitCounts,
    green_blue: getGreenBlue(valid),
    recent_parity_sequence: valid.slice(-100).map(value => sideOf(value) === "EVEN" ? "E" : "O").join(""),
    current_streaks: {
      EVEN: currentStreak(valid, "EVEN"),
      ODD: currentStreak(valid, "ODD"),
    },
    pattern_state: {
      EVEN: classifyPattern(valid, "EVEN"),
      ODD: classifyPattern(valid, "ODD"),
    },
    run_statistics: {
      EVEN: summarizeRuns("EVEN"),
      ODD: summarizeRuns("ODD"),
    },
    data_quality: {
      valid_digit_count: valid.length,
      invalid_digit_count: values.length - valid.length,
      context_1000_ready: context.length === 1_000,
      windows_ready: Object.fromEntries(RUN_RESEARCH_WINDOWS.map(size => [String(size), valid.length >= size])),
    },
  };
}

export function buildRunResearchObservation(input: RunResearchInput) {
  const metrics = buildParityResearchMetrics(input.values);
  const digit = input.values[input.values.length - 1];
  return {
    market_symbol: input.tick.symbol,
    tick_epoch: input.tick.epoch,
    tick_quote: input.tick.quote,
    final_digit: Number.isInteger(digit) && digit >= 0 && digit <= 9 ? digit : null,
    ...metrics,
    tick_interval_seconds: input.tickIntervalSeconds ?? null,
    run_state: input.runState,
    is_seed: false,
    observed_at: input.receivedAt ?? new Date().toISOString(),
  };
}
