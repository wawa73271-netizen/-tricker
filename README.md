# TRICKER

TRICKER is a React + TypeScript web app for observing Deriv Volatility synthetic markets and, when a Deriv account is signed in, placing and monitoring supported digit contracts.

This README describes the behavior currently implemented in the application. It does not describe planned features as if they were available.

## Market data and analysis

- Discovers available Volatility synthetic markets from Deriv's public `active_symbols` response. The current filter keeps Volatility instruments in the `synthetic_index` / `synthetics` group that are not marked as suspended.
- Opens a public Deriv market-data WebSocket independently of the user's trading-account session. Market observation does not require login.
- Loads the selected market's initial tick history, then streams live ticks. After a market-data reconnect, it requests data from the last delivered timestamp and de-duplicates overlapping `(epoch, quote)` ticks rather than replacing the rolling sample with a new full history.
- Extracts the final displayed decimal digit from each quote while retaining the quote as decimal text.
- Maintains a separate rolling tick window for each market. The default window is 1,000 ticks; the analyzer's window-size control accepts 10–100,000 ticks.
- Displays digit frequencies and the Even/Odd and Over 4/Under 5 distributions from the selected rolling window. Over 4 represents digits 5–9; Under 5 represents digits 0–4.
- Shows recent momentum windows and Green/Blue digit information. Green/Blue ranks digits by frequency in up to the latest 1,000 available ticks and compares the latest 50 ticks with the preceding 50. That panel starts calculating after 100 ticks are available.
- Keeps the public market-data connection running independently of Run, Pause, Stop, and Deriv account login/logout.

## Deriv account and purchase connectivity

- Login uses Deriv's OAuth authorization-code flow with PKCE. The app exchanges the authorization code through the `deriv-oauth-exchange` Supabase Edge Function, loads the available Deriv accounts, and connects the selected account to the authenticated trading WebSocket.
- The public tick feed and authenticated trading connection are separate. Signing out disconnects the trading account but leaves public market observation running.
- Each supported purchase obtains or uses a Deriv proposal, sends the buy request, records the confirmed contract ID, and subscribes to the open contract for settlement updates.
- Confirmed purchases and settled outcomes are shown in the transaction list. Run profit/loss tracking uses settled contract results.

## Bot Builder and supported execution

The live execution paths currently supported by the Run controller are **Digits → Even/Odd**, **Digits → Over/Under**, and **Digits → Matches/Differs**. Rise/Fall can be selected in the builder but is not connected to live execution.

### Even/Odd

- Both starts from the majority in the latest 1,000 ticks. A manually selected Even or Odd side starts from that selected side.
- The configured entry rule watches for 2, 3, or 4 consecutive opposite-parity digits followed by the first return tick. AUTO evaluates 2, 3, and 4 and uses the earliest qualifying pattern.
- A 2-tick return also requires the selected side to have a strict majority in both the latest 10 ticks and latest 50 ticks. In Both mode, the 1,000-tick initial leader must agree with that side.
- In Both mode during ordinary Run, the selected direction can adapt when the opposite side exceeds 50% in both the latest 20- and 30-tick windows and the latest-20 share is not below the preceding-30 share. The 40/50/100/200-tick views are not direction-switch gates; they are still checked by the separate 40% Even/Odd purchase floor below.
- Before each automatic Even/Odd purchase, the app estimates the conditional outcome after the exact opposite-streak length using non-overlapping historical examples. At least 30 examples are required. The observed expected net is compared with the configured negative expected-net tolerance. The 95% Wilson lower bound is calculated and displayed, but is not itself a hard purchase veto.
- After entry-pattern and short-window checks qualify, normal Run and SWI require the selected Even/Odd side to be at least 40% in the fully populated 1,000-tick baseline and each of the 200, 100, 50, 40, 30, and 20-tick rolling windows. A single unavailable or failing window blocks the purchase.
- Normal Run additionally blocks an Even/Odd purchase when the opposite side is above 50% and gaining in both the latest 20-tick and latest 30-tick windows. This veto compares each latest window with the immediately preceding window of the same size. The 40/50/100/200-tick windows remain available as diagnostic context but cannot override the 20+30 veto.
- Momentum is rechecked immediately before each Normal or Fast Even/Odd purchase. Pause, Stop, a direction change, feed failure, or the short-window veto can cancel a pending purchase.

### Over 4 / Under 5

- Both starts from the latest 1,000-tick Over/Under majority. A manually selected Over 4 or Under 5 side starts from that selected side.
- Over 4 uses Deriv `DIGITOVER` with barrier 4; Under 5 uses `DIGITUNDER` with barrier 5.
- The configured 2-, 3-, or 4-tick opposite-side streak followed by the first return tick forms an entry candidate. AUTO evaluates 2, 3, and 4 and takes the earliest qualifying candidate.
- In Both mode during ordinary Run, an automatic direction change is triggered when the opposite side has more than 50% in the latest 20 ticks. The other displayed windows are not direction-switch gates; they are still checked by the separate 42% purchase floor below.
- A candidate is blocked when Green and Blue are both gaining but belong to opposite Over/Under sides. In addition, after the entry pattern qualifies, the selected Over/Under side must be at least 42% in the fully populated 1,000-tick baseline and each of the six 200-, 100-, 50-, 40-, 30-, and 20-tick rolling windows; any one window below 42% blocks the purchase. Green/Blue and longer-window readings continue to provide their separate conflict and direction context.

### Matches / Differs

- Run waits for a complete 1,000-tick sample, then requests live Deriv quotes and estimates expected net for candidate contracts.
- Both evaluates all 10 Matches and all 10 Differs digit barriers. Matches-only or Differs-only evaluates the selected side and selected digit.
- The highest candidate with positive estimated expected net is selected and locked for that Run. If no candidate has positive expected net, no purchase is sent.
- The configured purchase quantity is sent as one batch for that Run. The automatic scan is not repeated for later tick signals during the same Run.

### Shared automatic entry momentum floor

- The strategy-specific floor applies to automatic Even/Odd and Over/Under entries in ordinary Run and to the first SWI batch after its entry trigger qualifies: Even/Odd requires 40%; Over/Under requires 42%.
- The seven checked windows are the 1,000-tick baseline plus the 200, 100, 50, 40, 30, and 20-tick rolling windows. The selected contract side is measured independently in each window using parity for Even/Odd and digits 5–9 versus 0–4 for Over/Under.
- Every window must contain its full number of ticks. If the 1,000-tick baseline or any rolling window is not ready, no purchase is sent for that entry.
- Exactly the configured 40.0% or 42.0% floor passes. A lower value in even one window blocks the entire entry, even when the opposite-streak/return-touch trigger and all other checks pass.
- The block is recorded in Live Intelligence with the selected side and the window percentages that caused the rejection. A fresh qualifying entry is required; this filter does not alter the configured streak length, direction-switch rules, quote estimator, stake, purchase quantity, or FAST/NORMAL dispatch behavior.
- Manual purchases and Matches/Differs are not covered by this Even/Odd / Over/Under momentum floor.

### FAST and NORMAL modes in ordinary Run

- The configured purchase quantity is the number of individual contracts dispatched for a qualifying signal or selected Matches/Differs candidate.
- FAST starts the contracts in a batch concurrently. It does not wait for those contracts to settle before ordinary Run continues processing later ticks.
- For Even/Odd, a pending flag prevents another signal while the current batch's quote/buy requests are in progress. That flag is released when those requests finish, not when the contracts settle, so a later signal can start while earlier contracts remain open.
- Over/Under FAST has no equivalent batch-wide pending guard. A later qualifying tick can start another batch while earlier purchase requests or contracts are still active.
- Matches/Differs sends one automatic batch per Run. FAST sends that batch concurrently.
- NORMAL sends the contracts in each dispatch sequence one at a time and waits for each contract to settle before sending the next contract in that sequence. Over/Under does not have a global guard preventing a separate qualifying signal from starting another sequence while a previous sequence is active.
- Contract monitoring and settlement updates are independent for each confirmed contract.

## SWI

SWI is a separate batch controller, not the ordinary Run loop.

- SWI currently supports Digits → Even/Odd and Digits → Over/Under only. It requires a signed-in Deriv account, an available account balance, and a complete 1,000-tick market sample.
- It fixes its direction at startup: the manually selected side, or the 1,000-tick leader when Both is selected. Adaptive direction changes are disabled during SWI.
- It waits for the configured opposite-streak and first return-touch entry before sending the first batch. The configured entry trigger is not rechecked between later batches.
- `Purchases per signal` is the number of individual contracts in each batch. `SWI runs` is the number of initial batches. For example, 4 purchases per signal × 3 SWI runs means 12 initial contracts, sent as three batches of four.
- Each batch is submitted concurrently. SWI waits for every confirmed contract in that batch to settle before sending the next batch.
- If only part of a batch is confirmed, SWI waits for the confirmed contracts to settle and then stops rather than automatically retrying the failed purchases.
- After the configured initial batches, if the balance remains below its starting value, SWI continues with recovery batches. It stops when the starting balance is restored or the configured loss limit is reached.
- Turning SWI off or pressing Stop prevents further batches; already submitted contracts continue to be monitored.

## Run controls and limits

- Run, Pause, Resume, and Stop control purchase activity separately from the public market-data feed. Pause blocks new entry signals while market ticks and analysis continue; already-dispatched requests may still complete. Stop ends the active run and prevents new entry signals; requests already in progress may still complete, and confirmed contracts are not closed.
- Ordinary Run's configured profit target and loss limit are checked against accumulated settled Run profit/loss. Reaching either stops the Run.
- The manual purchase controls currently shown for Over/Under send the configured quantity as independent purchase requests and track each confirmed contract.
- The Sell Conditions selector is not connected to an early-sell request. Contracts are monitored until Deriv reports settlement.
- The Restart Trading Conditions choices are currently presentation-only; they are not part of the saved execution settings and do not change Run behavior.
- The Journal panel is present in the sidebar but is not currently populated by the application. There is no implemented journal CSV export or historical CSV replay workflow.
- No profitability or predictive-accuracy claim is made. The displayed statistics and estimates are descriptive calculations, not guarantees.

## Development

- React 19, TypeScript, and Vite.
- `npm install`
- `npm run dev`
- `npm test`
- `npm run build`

The test script is `vitest run --passWithNoTests`; a successful test command does not by itself prove that tests exist or that live Deriv execution has been validated.

## Deriv login configuration

- The Login flow reads `derivClientId`, `supabaseUrl`, and `supabasePublishableKey` from `/api/config`. If that request fails, it falls back to `VITE_DERIV_CLIENT_ID`, `VITE_SUPABASE_URL`, and `VITE_SUPABASE_PUBLISHABLE_KEY`.
- `VITE_DERIV_CLIENT_ID` is the OAuth Client ID. A legacy numeric `VITE_DERIV_APP_ID` is not used as a substitute by the current login component.
- Register this exact OAuth redirect URL in the Deriv application: `https://tricker.wawa73271.workers.dev/auth/deriv/callback`.
- The Supabase Edge Function name is `deriv-oauth-exchange`. Its current allowed origins include the production TRICKER origin and local Vite development origins.
- The public market-data feed does not require a Deriv account token. Never commit account tokens, OAuth secrets, or Supabase service-role keys.
