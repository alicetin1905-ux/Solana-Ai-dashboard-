# Backtesting

Run one on the Research page or from the command line:

```bash
npm run backtest -- --help
```

The embedded database allows one process at a time. Stop the server before using the command line, or use PostgreSQL.

## Modes

| | Recorded | Price only |
|---|---|---|
| Data | Snapshots and security reports stored by this lab | One-minute candles from GeckoTerminal |
| Security gates | Applied, with the report known at that moment | **Cannot be applied** |
| Pool depth | As recorded | One constant you choose |
| Good for | Testing the whole system | Testing entry timing only |

Price-only results understate rug risk, and each result says so.

## How bias is prevented

- **Look-ahead:** events are processed in time order. A strategy sees only earlier data, and an order fills on data after the latency.
- **Survivorship:** recorded runs include every observed token, dead ones too. A position whose pool disappears is valued at what is left of it.
- **Costs:** the live fee, haircut, tolerance and failure rules apply.
- **Over-fitting:** results are split by time into training (first 50 %), validation (next 25 %) and out-of-sample (last 25 %). Judge a setup on the last.
- **Small samples:** win rates come with a 95 % interval, and fewer than 30 trades produce a warning.

## Known limits

- Fills use a constant-product model of the recorded depth. Historical quotes do not exist.
- Creator, smart-money and exit-quote inputs are not replayed. Conditions that need them do not pass.
- SOL/USD is held constant.
- Reports are replayed as they were judged at the time. A later change to the security rules does not re-judge them.
- Snapshots are kept for 14 days by default.

## Replay

Replay moves through one token's history. The chart and the event list show only what had been recorded up to the selected moment, including why the lab bought or refused.

## Missed opportunities

Every rejected token is followed for 24 hours and then classified. This shows for each filter how many tokens later collapsed and how many ran. Peaks are displayed prices, and a real sale would have paid less.
