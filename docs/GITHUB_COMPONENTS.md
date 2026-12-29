# GitHub components

Repository facts were read on 2026-12-29. **No source code was copied from any trading bot.** Ideas are listed where they influenced the design. ScreenerBot was cloned and inspected; the others were assessed from public metadata and descriptions only, so their code quality and security were not audited.

| Repository | License | Activity / stars | Decision |
|---|---|---|---|
| [farfary/ScreenerBot](https://github.com/farfary/ScreenerBot) | BSL 1.1 | Nov 2026 / 26 | Ideas only: prioritised quoting, staged filters, separate paper ledger. The license is not open source, it is a large Rust code base (about 431,000 lines), it handles live wallets and contains referral-fee code |
| [swcstudiospace/PumpDesk](https://github.com/swcstudiospace/PumpDesk) | AGPL-3.0 | Dec 2026 / 355 | Not used: AGPL obligations |
| [OnlyTerp/papertrench](https://github.com/OnlyTerp/papertrench) | MIT | Nov 2026 / 85 | Reference for paper-trading scope |
| [blixtrade/memecoin-paper-trading](https://github.com/blixtrade/memecoin-paper-trading) | MIT | Dec 2026 / 15 | Confirms that fills from real Jupiter quotes are workable. Implemented independently |
| [blixtrade/smart-money-tracker](https://github.com/blixtrade/smart-money-tracker) | MIT | 17 | Reference only |
| [golddexzy-create/grok-memecoin-desk](https://github.com/golddexzy-create/grok-memecoin-desk) | MIT | 7 | Reference for multi-agent layout |
| [onlyjepe/solami-watcher-bot](https://github.com/onlyjepe/solami-watcher-bot) | MIT | 13 | Reference only |
| [AtlasOnchain/Atlas](https://github.com/AtlasOnchain/Atlas) | None | 37 | Not usable: no license |
| [nirholas/kol-quest](https://github.com/nirholas/kol-quest) | Unclear | 34 | Not usable: license not recognised |
| [chainstacklabs/pumpfun-bonkfun-bot](https://github.com/chainstacklabs/pumpfun-bonkfun-bot) | Apache-2.0 | Dec 2026 / 1131 | Not used: live execution with keys |
| [cxcx-ai/solana-dex-parser](https://github.com/cxcx-ai/solana-dex-parser) | MIT | Oct 2025 / 114 | Candidate if a dedicated RPC stream is added later |
| [DefaultPerson/solana-dex-parser-go](https://github.com/DefaultPerson/solana-dex-parser-go) | MIT | 15 | Not used: Go |
| [flint-research/RugLens](https://github.com/flint-research/RugLens) | Apache-2.0 | 3 | Reference for check categories |
| [JacksonDejong111/rugpull-detector](https://github.com/JacksonDejong111/rugpull-detector) | MIT | 1 | Reference only |
| [degenfrends/solana-rugchecker](https://github.com/degenfrends/solana-rugchecker) | None | 2024 / 77 | Not usable: no license, unmaintained |
| m3n4ce-dev/meme_traderv1 | GPL-3.0 | – | Not used: license |
| Spirittocrack/wzvuel | MIT | – | Its published paper results informed the cost model. Code not inspected (no access) |
| jMSN95/solana-trading-bot | None | 0 | Not usable. Code not inspected (no access) |

## Dependencies

All installed from npm with a lockfile.

| Package | Use | License |
|---|---|---|
| Fastify, ws, static | HTTP and WebSocket server | MIT |
| PGlite / pg | Embedded or external PostgreSQL | Apache-2.0 / MIT |
| zod, pino, tsx | Validation, logging, TypeScript runtime | MIT |
| React, Vite, Tailwind CSS, Motion, Zustand, TanStack Virtual, Recharts | Dashboard | MIT |
| [lightweight-charts](https://github.com/tradingview/lightweight-charts) | Price charts. The TradingView logo stays visible, as its license asks | Apache-2.0 |
| lucide-react, Geist font | Icons, typeface | ISC, OFL-1.1 |
| @anthropic-ai/sdk | Optional commentary | MIT |
