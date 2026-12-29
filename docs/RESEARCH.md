# Research summary

Research was done on 2026-12-29, before the design was fixed. Details are in [API_SOURCES.md](API_SOURCES.md) and [GITHUB_COMPONENTS.md](GITHUB_COMPONENTS.md).

## What we learned and what it changed

| Finding | Consequence in this project |
|---|---|
| Jupiter's `swap/v2/order` returns a quote without a transaction when no wallet (`taker`) is given. | All fills of the main paper account use two real, size-specific quotes. No wallet is needed, so none is supported. |
| Keyless Jupiter allows 30 requests a minute, shared by quotes and token data. | A priority queue puts exits first, then entries, then marks, then security, then discovery. |
| A displayed price can lag the pool, or stay high after the pool is emptied. | Positions are valued at what a full sale is quoted to pay. Prices from pools holding under $1,000 are ignored as peaks. |
| DexScreener reports no liquidity for bonding curves. | Such tokens show a dash and fail the liquidity gate. Missing is never treated as zero or as safe. |
| The public Solana RPC refuses `getTokenLargestAccounts`. | Holder data comes from RugCheck and is labelled "reported". Mint and freeze authority are read on-chain and labelled "verified". |
| PumpPortal streams creations and migrations for free; trades per token cost money. | Only the free events are used. |
| Another project's published paper data reports roughly 6 % round-trip cost, enough to erase its edge. | Fees, price impact, latency, a haircut and failed transactions are charged on every paper trade. |
| Several public "winning" memecoin bots show backtests of about 24 hours. | Backtests here split time into training, validation and out-of-sample, give an interval for the win rate, and warn about small samples. |

## What the first live runs taught us

These runs lasted minutes. They tested the software, not profitability.

- One position was lost completely, about 1.004 SOL, when a Meteora pool was emptied within seconds. The security report had already shown that 0 % of its liquidity was locked, but that only lowered the score. **Withdrawable liquidity on a token under 7 days old is now a critical failure**, as is an unknown age.
- Tournament accounts had escaped that same rug, because they sold on a price curve cached before it. They now need a real quote taken after the decision, and a regression test covers this.
- The rejection tracker counted a 78x "peak" on a token whose pool was already empty. Such prices are now ignored.
- Wallets trading a few dollars at a time reached perfect records. A wallet now needs at least $250 realized profit and a $50 average buy before its trades count as a signal.

## Open questions

- No profitability claim is possible yet. That needs weeks of recorded data covering different market conditions.
- Score weights and thresholds are reasoned starting values. They are not fitted to data.
