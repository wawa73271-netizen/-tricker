# Tricker — Maziwa Traders Extreme Digit Imbalance

A standalone Deriv synthetic-indices observation and research application, created from scratch and independent of SEMA.

## Implemented document framework

- Select and observe one synthetic index at a time. Ticks from different markets are never combined.
- Keep exactly the latest 1,000 consecutive ticks in a rolling per-market buffer.
- Extract each quote's final displayed decimal digit without converting the quote to a floating-point value first.
- Calculate both permitted comparisons from the same sample:
  - Even = 0, 2, 4, 6, 8; Odd = 1, 3, 5, 7, 9.
  - Over 4 = 5, 6, 7, 8, 9; Under 5 = 0, 1, 2, 3, 4.
- Show percentage-point movement, narrowing/widening gap, 50/50 observations and leader crossovers.
- Build a forming one-minute OHLC candle from the selected market's live ticks. Candle direction is shown as a separate observation; the operator must judge whether it supports the percentage leader, moves against it, or is mixed. Candle speed is not used as a signal.
- Provide separate manual touch counters for the two comparisons. The guide requires counting a clear touch of the lower-percentage side/level consistently, but does not define a precise machine-readable price/level event. Tricker therefore does not invent one: the operator records each qualifying visual/platform touch and resets at the start of a new observation sequence.
- Display the guide's touch bands: 0–3 continuation watch; 4–6 caution and wait for percentage/candle confirmation; 7+ stand aside and reassess. Seven-plus is never an automatic reversal entry.
- Record observations, notes, both comparison percentages, candle direction and touch counts in a journal; export the journal to CSV.\n- Replay historical CSV tick data using the exact same rolling 1,000-tick calculations. The first 999 rows are warm-up only; every subsequent tick receives a replay observation. Export replay results to CSV for independent analysis.

## Deliberate limits

- A 50/50 balance is an observation point, not an automatic trade entry.
- The document does not specify a numerical tolerance for “approaching” 50/50. The app reports exact balance and measured gap narrowing rather than inventing a threshold.
- The guide does not define a formal mapping between candle price direction and a digit side. Tricker displays the candle independently and leaves that qualitative assessment to the observer.
- Touch counts are manual until a precise, repeatable event definition is supplied.
- The percentage and touch thresholds are educational hypotheses, not statistically validated predictions. No profitability claim is made.
- There is no live purchase execution, martingale, or loss-chasing logic.

## Technical foundation

- React + TypeScript + Vite.
- Public Deriv WebSocket tick feed using Deriv's no-auth public endpoint; no account login or App ID is required for observation.
- Separate rolling tick buffer and observation state per market.
- Pure TypeScript analytics with Vitest unit tests.
- No Deriv account token is required for public tick observation. Never commit account tokens, app secrets, or database service-role keys.

## Historical replay input\n\nUpload a CSV with a header row containing `epoch` and `quote` (aliases `time`/`timestamp` and `price`/`close` are accepted). Preserve the original tick order and quote decimals. Timestamps must be nondecreasing. Replay reports distributions, gaps, transitions and the forming one-minute candle; it does not calculate trade win rate or profit because the document does not specify executable entry/exit rules.\n\n## Validation before any execution feature

1. Run the automated tests and production build in CI.
2. Collect and retain complete observations, including unclear and unsuccessful cases.
3. Add historical replay and compare the rule against a simple baseline.
4. Evaluate net outcomes using actual contract payouts, not win rate alone.
5. Validate out-of-sample and demo results, then specify stake and maximum session-loss limits.
6. Keep any future execution feature separately gated and disabled until the above validation is complete.

## Commands

- `npm install`
- `npm test`
- `npm run build`
- `npm run dev`

The public tick feed uses Deriv's no-auth public WebSocket endpoint and does not require an App ID or a logged-in account. Set `VITE_DERIV_CLIENT_ID` to the OAuth Client ID from your Deriv application for the Login button. `VITE_DERIV_APP_ID` is a legacy numeric App ID and is not interchangeable with the OAuth Client ID. The registered OAuth redirect URL must be exactly `https://tricker.wawa73271.workers.dev/auth/deriv/callback`. The Deriv authorization-code exchange runs through the `deriv-oauth-exchange` Supabase Edge Function; only request the `trade` permission for account access.
