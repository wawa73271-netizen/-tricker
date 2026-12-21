# Tricker — Maziwa Traders Extreme Digit Imbalance

A standalone Deriv synthetic-indices market-intelligence and trading application.

## Build approach

Tricker is being created from scratch. It is independent of SEMA and will not reuse or modify SEMA strategy code.

### Initial release: observation engine (no live auto-trading)

- Subscribe to live Deriv tick streams.
- Maintain a separate rolling buffer of exactly the latest 1,000 consecutive ticks per selected market.
- Extract the final digit from each quote using decimal-safe string handling.
- Calculate Even/Odd and Over 4/Under 5 percentages from the same 1,000-tick sample.
- Track percentage-point changes, leaders, crossovers and proximity to 50/50.
- Track lower-share-side touches with an explicitly documented definition and reset policy.
- Display candle context as supporting evidence only; candle speed alone is not a signal.
- Record observations and simulated signals for validation.

### Strategy safeguards

- A 50/50 reading is an observation state, not an entry.
- Seven or more touches trigger reassessment, not an automatic reversal.
- The guide's touch-count thresholds are hypotheses and must be validated against recorded data.
- No martingale or loss-chasing logic.
- Live execution remains disabled until demo validation and risk controls are complete.

## Proposed technical foundation

- Frontend: React + TypeScript + Vite.
- Market feed: Deriv WebSocket API, with reconnect-safe subscriptions and per-market buffers.
- Strategy core: pure TypeScript modules with unit tests, independent of the UI.
- Persistence: start with local development storage; add authenticated backend persistence after the core data model is tested.
- Secrets: never commit Deriv tokens, app secrets, or database service-role keys.

## Development phases

1. Repository and application scaffold.
2. Deriv connection and tick ingestion.
3. Deterministic 1,000-tick analytics and tests.
4. Imbalance/touch/candle observation dashboard.
5. Historical replay, demo simulation and performance journal.
6. Risk controls and, only after validation, separately gated trade execution.

## Status

Project scaffold and strategy specification are the starting point. No profitability claim is made; the strategy must be tested using recorded, out-of-sample data and actual contract payouts.
