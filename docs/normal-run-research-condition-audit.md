# TRICKER normal Run: executable condition audit

**Scope:** The normal Bot Builder **Run** button only. This audit does not cover other execution controls.

**Purpose:** Record what the current source actually does so research observations can be grouped by the conditions that were active. This document describes the implementation at the repository base revision inspected for the research branch; it is not a strategy proposal.

## 1. Run initialization

Verified in `src/App.tsx`:

- Run returns immediately if no market is selected. If market discovery is still running, it displays a waiting message.
- Run resets the Even/Odd and Over/Under direction locks and streaks, purchase-pending state, comparison selection/scan flags, unsupported-mode notice, and the run-profit accumulator.
- It does not require a Deriv trading connection before setting the Run state. Market analysis can start without a signed-in trading account; an authenticated trading client is required before purchases can be sent.
- The current market feed is reused when it is already active for the same market. Run does not need a second market-data subscription.
- The initial direction is selected from the Bot Builder direction setting. For Even/Odd Both, the initial reference is the latest 1,000-tick parity majority when the runtime window is ready; an exact tie has no leader. For Over/Under Both, the initial leader comes from the runtime window snapshot when that window is ready.
- The Analyzer tick-window setting is adjustable from 10 to 100,000. The runtime window is not necessarily 1,000 just because the Bot Builder text says “1,000 ticks”; the actual runtime window size is recorded separately.

## 2. Global purchase gates

The current normal Run path checks these conditions before an automatic purchase can proceed:

- A selected market must exist.
- The market feed must be healthy/connected.
- Run must be active and not paused.
- `LIVE_EXECUTION_VERIFIED` must be true (currently true in source).
- The trade type must be `Digits`.
- The digit contract must be one of `Even / Odd`, `Over / Under`, or `Matches / Differs`.
- A connected Deriv trading client is required to request quotes and submit purchases.
- Quote/purchase work is rejected if the market-feed generation or Even/Odd run generation has changed while the request is in progress.
- Pause and direction/market changes are checked again before quote authorization and/or purchase submission.

Rise/Fall remains an analysis-only selection in this normal Run path; it is not one of the supported live purchase branches.

The visible “Check market before starting · ON · REQUIRED” text is not a separate pre-Run blocking function in `startRun`. The executable code applies branch-specific sample-readiness checks described below.

## 3. Even/Odd conditions

Verified in `src/App.tsx`, `src/core/digit-strategies.ts`, and `src/core/even-odd-intelligence.ts`:

### Sample and direction

- The normal Run Even/Odd entry path waits until its runtime tick window contains at least 1,000 digits. Because the Analyzer window can be set below 1,000 and the runtime TickWindow is capped at that configured size, choosing a window below 1,000 prevents this Even/Odd sample gate from becoming ready. The research recorder separately uses the existing latest-1,000 comparison-history buffer, so it can continue collecting the full research context while the strategy itself remains gated.
- Initial Both direction uses the latest 1,000-tick majority. An exact 50/50 tie produces no initial leader.
- A manually selected Even or Odd side establishes that selected side as the lock; the Both-mode adaptive direction rule is not used for a manually selected side.
- The entry setting is 2, 3, 4, or Auto. Auto evaluates the 2-, 3-, and 4-opposite-streak candidates and selects the first candidate whose decision qualifies. If none qualifies on that tick, the evaluator falls back to the 2-tick candidate for the current streak state; the recorder stores all three candidate results.

### Entry pattern and momentum checks

- The evaluator uses the configured consecutive opposite-parity streak followed by the first return tick on the locked/selected side.
- For a manually selected side, the return tick additionally requires the selected side to be above 25% in both the newest 20 and newest 30 ticks.
- For Both mode, the return tick requires the selected side to be above 50% in both the newest 20 and newest 30 ticks, with the newest-20 share not below its preceding-30 share.
- Both-mode adaptive direction switching can be confirmed either by the full newest-20/newest-30-above-50% test with a non-negative newest-20 versus preceding-30 change, or by the additional code-path alternative of newest-20 above 50% with a strictly positive change. A confirmed switch does not buy on that same tick.
- The `confirmTwoTickEntry` helper exists in the strategy module, but the normal Run Even/Odd call uses the return-touch branch. The 2/3/4 return-touch path therefore uses the return-touch momentum conditions above rather than a separate 10/50-tick confirmation.

### Historical quote assessment

- The purchase controller uses a 1,000-digit sample for the conditional parity quote assessment.
- The conditional estimator counts non-overlapping historical occurrences of the exact configured opposite-streak pattern.
- At least 30 historical examples are required before a quote can be accepted for assessment.
- The live quote is checked against the configured stake-relative negative expected-net tolerance. The allowed negative amount is `stake × negativeEvTolerancePercent / 100`.
- An estimate below that tolerance is blocked. A slightly negative estimate inside the configured allowance can proceed.
- The 95% Wilson lower-bound estimate is displayed as diagnostic information; it is not a separate purchase veto in this path.

### Execution

- Purchases per signal are clamped in executable code to 1–100. The visible Bot Builder choices are 1, 2, 3, 4, 5, 7, 10, 15 and 20.
- FAST requests the configured batch concurrently. It gets a quote for the first purchase and obtains fresh eligible quotes for subsequent purchases. It waits for the proposal/buy request promises to resolve, not for contract settlement.
- NORMAL submits sequentially and waits for each contract to settle before proceeding to the next purchase.
- The Even/Odd pending flag prevents another Even/Odd batch from entering quote/purchase dispatch while the current batch dispatch is in progress. In FAST, that flag clears after all purchase requests resolve; it does not wait for settlement.

## 4. Over/Under conditions

Verified in `src/App.tsx` and `src/core/digit-strategies.ts`:

- Over 4 means digits 5–9; Under 5 means digits 0–4.
- A manually selected Over 4 or Under 5 direction is locked to that side. Manual Over/Under does not have the Even/Odd 1,000-tick entry gate; its return-touch evaluator can run before 50 ticks, while the Over/Under momentum helper returns no momentum value until 50 ticks are available and Green/Blue conflict detection starts at 100 ticks.
- Both mode establishes an initial direction from the runtime window leader once the runtime window is ready. The relevant sample size is the configured runtime window size, not necessarily 1,000. A small Analyzer window can therefore establish an initial Over/Under direction from a much smaller sample.
- The return-touch evaluator uses the configured opposite-streak length and the first return tick on the locked side.
- For a manually selected Over/Under side, the return-touch branch does not add a separate percentage momentum threshold.
- Both-mode adaptive direction switching uses the opposite side's Over/Under momentum. In the current helper, `gaining` means the newest 20-tick share is above 50%; the 30/40/50/100/200 values are also calculated/displayed but are not all required for this switch.
- Green/Blue tracking starts after 100 ticks. Digit ranks use up to the latest 1,000 ticks; momentum compares the newest 50 with the preceding 50.
- A Green/Blue conflict blocks a qualified Over/Under candidate when Green and Blue are both gaining but belong to different Over/Under sides.
- FAST launches the configured Over/Under purchases concurrently. NORMAL submits sequentially and waits for each contract settlement. The Over/Under Run path does not use the same Even/Odd pending-batch flag, so its overlap behaviour is different and must be recorded rather than assumed to match Even/Odd.

## 5. Matches/Differs conditions

Verified in `src/App.tsx`:

- Run waits until the comparison history contains exactly 1,000 digits before scanning.
- A connected Deriv trading client is required for automatic quote selection; otherwise market analysis continues and the app displays a sign-in notice. Matches/Differs uses the separate latest-1,000 comparison-history buffer, so it still requires 1,000 ticks even when the Analyzer runtime window is configured smaller.
- Both ranks the available Matches/Differs quote candidates. A manually selected Matches or Differs side uses the configured comparison digit.
- The best candidate must have positive estimated expected profit. If the best candidate is zero or negative, no purchase is sent.
- After selection, the Run path sends one configured purchase batch and marks the comparison purchase as started; it does not repeatedly scan for another candidate in the same Run.
- FAST sends the configured batch concurrently. NORMAL submits sequentially and waits for each contract to settle.
- The normal Run Matches/Differs path is driven by the 1,000-tick quote scan; it does not use the Even/Odd or Over/Under return-touch entry evaluator.

## 6. Execution, stake, and stop conditions

- The current settings include stake, profit target, loss limit, purchases per signal, execution mode, entry mode/count, contract branch/side, comparison digit, and negative-EV tolerance.
- Profit target and loss limit are checked when contracts settle. The run-profit accumulator resets when Run starts and is updated from settled automatic contracts. A positive target stops Run when cumulative run profit reaches/exceeds it; a positive loss limit stops Run when cumulative run profit reaches/below the negative limit. A value of zero disables that corresponding limit.
- These are settled-profit checks, not mark-to-market checks on open contracts.
- No normal Run recovery-mode/debt/automatic-recovery setting or recovery-stake calculation was found in the current executable settings and Run path. The current normal Run stake is the configured stake. Account balance is available as account state but is not a normal Run recovery-debt input.
- No normal Run global “seven purchases per run” cap was found. The configured purchases-per-signal value is clamped to 1–100 in the purchase controllers.
- A contract is excluded from normal Run profit accumulation when it is identified as a manual contract. The research recorder records only automatic Run purchases.

## 7. Pause, Resume, Stop, and mid-Run changes

- Pause sets the purchase controller to paused while leaving the public market-data feed connected. The tick stream and contract monitoring can continue; new entry evaluation/purchases are paused.
- Resume re-enables purchase evaluation without requiring a new market-data subscription.
- Stop disables new Run signals and increments the Run generation. It does not close already-confirmed contracts, and purchase requests already in progress may still complete. The public market-data feed remains connected.
- Changing market while Run is active resets the direction locks/streaks and comparison state, disconnects the previous feed, and changes the selected market; it does not itself set Run inactive.
- Changing the Analyzer tick-window size clears the runtime/comparison history and reconnects the feed; it does not itself set Run inactive.
- Saving Bot Builder settings while Run is active increments the Run generation and resets direction/streak state while updating the active settings; it does not itself stop Run.
- Execution mode can be changed while Run is active.
- Losing or logging out of the trading account does not itself stop the market-data feed. The trading client is disconnected, so purchases cannot be completed until the trading connection is available again.
- If an earlier Run's automatic contract settles after a later Run has started, the current source's shared run-profit accumulator can apply that settlement to the currently active Run's profit/limit calculation. The research recorder retains the contract's original Run ID so this cross-session effect can be identified.

## 8. Display-only or non-operative settings

The following UI text/settings are not executable normal Run gates in the inspected source:

- The “Check market before starting” label is displayed as required, but there is no separate start-button pre-check function; the actual branch sample checks above govern qualification.
- The Bot Builder's displayed 1,000-tick sample label is not the same as the Analyzer's adjustable runtime window-size state.
- Analyzer threshold digit is a display/statistics control, not an automatic Run entry gate.
- Analyzer match-digit display state is not the active Matches/Differs comparison setting until Bot Builder settings are saved.
- The Bot Builder's local sell/restart display rules are not included in the active execution settings and do not change the current Run purchase path.

## 9. Live Intelligence window interpretation

- Live Intelligence displays six rolling windows: 200, 100, 50, 40, 30 and 20 ticks, plus a separate overall context snapshot based on the active runtime window.
- The Even/Odd intelligence module also calculates a weighted diagnostic score from 20/30/40/50 (40%, 30%, 20%, 10%). That score is not a combined seven-window purchase score and is not the direct entry gate.
- The Even/Odd adaptive switch uses the explicit alternatives described above; the full 20/30 condition and the shorter 20-only positive-change alternative are both present in executable code.
- The Even/Odd Green/Blue panel is a display diagnostic; it is not a normal Run purchase veto.
- Over/Under uses its own independent classification and momentum; parity percentages are not used to choose Over/Under direction.

## 10. Research recorder behaviour

The research additions are telemetry only:

- A research session starts from the normal Run button when the selected Deriv account identity is available. If there is no signed-in Deriv account identity, Run continues unchanged but research data cannot be persisted and the app displays a recording-unavailable notice.
- It stores the Run settings snapshot and initial parity tick sample.
- It records both Even and Odd percentages for 1,000/200/100/50/40/30/20 windows from the existing tick-history buffer, plus per-side run-length distributions (1, 2, 3, 4, 5+), clustered transitions, interrupted singleton runs, and the current trailing pattern.
- It records clustering/interruption classification, current streaks, Green/Blue ranks, tick timing, live Run conditions, entry evaluations, decision events, automatic purchase confirmations, and contract settlements.
- It records market/window/settings/execution-mode changes and Run pause/resume/stop transitions.
- It batches writes asynchronously. The tick callback does not await database writes or create a second market-data subscription.
- Research storage uses a server-side Edge Function. The browser sends the existing Deriv session token to that function; the function validates the token against the selected Deriv account before writing. The token is never stored in research tables.
- If research storage fails, the recorder retries a limited number of times and records dropped-write counts in subsequent observations. Trading decisions and purchase calls do not wait for the database.
- This first collection implementation does not include a research-analysis dashboard; the stored data is intended for a later analysis phase.

