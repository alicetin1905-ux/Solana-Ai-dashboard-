# API sources

Everything below was called live on 2026-12-29. No key is needed to start. Limits are enforced by our own limiter, below the provider's limit.

| Source | Used for | Limit | Critical |
|---|---|---|---|
| [Jupiter](https://developers.jup.ag) `api.jup.ag` | Quotes, SOL price, token statistics, trending and recent tokens | Keyless 30/min; free key 60/min; paid plans from 10/s | Yes |
| [DexScreener](https://docs.dexscreener.com/api/reference) | Price, liquidity, volume and trade counts for 30 tokens per call; profiles; boosts | 300/min for pairs, 60/min for profiles. We use 200/min | Yes |
| [RugCheck](https://api.rugcheck.xyz/swagger/index.html) | Holders, liquidity locks, insider clusters, creator history | Header shows 15 per window. We use 12/min | Yes |
| Solana JSON-RPC | Mint account, pool vaults, launch transactions | Public node: about 10 calls per method per window | Yes |
| [GeckoTerminal](https://apiguide.geckoterminal.com) | New and trending pools, candles, latest 300 trades with wallets | Keyless about 5/min, varies. Attribution required | No |
| [PumpPortal](https://pumpportal.fun/data-api/real-time) | WebSocket events for new tokens and migrations | One connection, free events only | No |
| Meteora, Raydium, Orca public pool lists | Extra discovery | We use 10/min each | No |
| [Claude API](https://platform.claude.com/docs) | Optional commentary | Off without key and model; capped per hour | No |

When a **critical** source degrades, new entries stop. Open positions are still managed. An unavailable optional source reduces coverage and is shown on the System page.

## How each answer is treated

- Jupiter quotes are **indicative**: a route and an amount, not a simulated or landed transaction. The output already includes Jupiter's fee.
- A sell quote shows that routing sees a path. It cannot prove that a token's own program would allow the transfer, which is why token extensions are checked separately.
- RugCheck is a third party. Its answers are labelled "reported", and a lock it reports is displayed as "reported burned or locked".
- `null` means "not observed" everywhere, from the adapter to the screen.

## Evaluated and not used

| Source | Reason |
|---|---|
| Pump.fun website endpoints | Undocumented, and the path tried returned 404 |
| PumpPortal token trades | Paid |
| Helius, Birdeye, Bitquery, SolanaTracker | Need an account or a paid plan. A Helius or other RPC URL can be set with `SOLANA_RPC_URL` |
| dRPC and OnFinality public nodes | Refused or rate-limited in our test |
