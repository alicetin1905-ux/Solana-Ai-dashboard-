# Solana Memecoin AI Trading Lab

A paper-trading lab for Solana memecoins. It finds new tokens, checks them for scams, trades them with **pretend money at real market quotes**, and records why it did what it did.

![Overview](docs/images/overview.png)

> **Paper trading only.** There is no wallet, no private-key handling and no way to send a transaction. This is a research tool, not financial advice, and it has not been shown to be profitable.

## Start

You need [Node.js](https://nodejs.org) 22.12 or newer. No API key is required.

```bash
npm ci
npm run build
npm start
```

Open <http://127.0.0.1:8787>. Tokens appear within a minute. The first trade can take much longer, because most tokens are refused.

For development with live reload, run `npm run dev` and open the address Vite prints.

## Configure

| What | Where |
|---|---|
| Trading, risk, strategies, costs | **Settings** page. Every parameter is explained and every change is logged |
| Keys, port, database | Copy `.env.example` to `.env` |

All keys are optional. Two make the biggest difference: a free `JUPITER_API_KEY` (set `JUPITER_RPM=60` with it) and a dedicated `SOLANA_RPC_URL`.

The agents use fixed rules. With `ANTHROPIC_API_KEY` and `ANTHROPIC_MODEL` set, a language model also writes commentary. It cannot influence a decision.

For runs longer than a few days, use PostgreSQL: see [Deployment](docs/DEPLOYMENT.md).

## How it works

1. **Discover.** Jupiter, DexScreener, GeckoTerminal, PumpPortal, RugCheck, Meteora, Raydium and Orca supply tokens. They are de-duplicated and scored for activity.
2. **Check.** Each candidate gets a security verdict and real sell quotes for 0.1 to 5 SOL.
3. **Decide.** One of six strategies must trigger **and** every gate must pass.
4. **Buy** with 1 of 20 paper SOL, using a real quote taken after a delay, with fees, a haircut and possible failure.
5. **Recover the capital.** At 2x net (by default), just enough is sold to get the original SOL back.
6. **Let the rest run** with a trailing exit that adapts to volatility. There is no profit cap.

### Security verdicts

| Verdict | Meaning | Tradable |
|---|---|---|
| PASS | No known problem and the required data is present | Yes |
| CAUTION | Concerns, but no critical failure | Only if allowed in Settings (on by default) |
| REJECT | Critical failure | Never |
| UNKNOWN | Required data is missing | Never |
| DATA DEGRADED | A security source is down | Never |

No score, strategy or agent can override a refusal. Details are in [Security model](docs/SECURITY_MODEL.md).

## Using the dashboard

- **Overview:** a 3D view with the market agent in the middle and every agent around it. Particles fly only when data really moves. **Tiles** switches to a flat view. **Stop entries** at the top blocks new trades at once.
- **Live radar:** all tracked tokens. Click one for its chart, checks and sale simulator.
- **Trading arena / Runners:** open positions and how close they are to an exit.
- **Trade history:** click a trade for its complete record.
- **Research:** tournament, backtests, replay, missed opportunities and learning proposals.

A dash always means "not observed". See [Dashboard](docs/DASHBOARD.md) for all pages.

## Backtests

Start one under **Research → Backtests**, or run `npm run backtest -- --help`.

*Recorded* mode replays what your own lab has stored, including security checks. It becomes useful after some days of running. *Price only* mode uses historical candles and cannot check security, so it looks better than reality.

## Tests

```bash
npm run typecheck
npm run lint
npm test
npm run build && npm run test:e2e
```

The browser tests start their own server with an empty database and use live market data, so they need internet access. Run `npx playwright install chromium` once first, or set `CHROMIUM_PATH`.

## Known limitations

- **No evidence of profit.** It has only run for short periods. In early test runs the main account lost money, including one position lost entirely to a rug pull.
- **Rug pulls can still win.** Pools can be emptied in one transaction, faster than any check.
- **Quotes are not transactions.** A quote cannot prove that a sale would succeed on-chain.
- **Free data is slow.** Jupiter allows 30 requests a minute without a key, so not every token is reviewed in time.
- **Smart money starts empty.** Wallet records are built only from trades this lab sees, which takes days or weeks.
- **Much security data comes from RugCheck,** a third party. Mint and freeze authority are read on-chain.
- **Tournament exits are modelled** from a shared real quote. The main account uses exact quotes.
- **Backtest fills are approximations,** because historical quotes do not exist.
- **One server per database.**

## Documentation

[Research](docs/RESEARCH.md) · [API sources](docs/API_SOURCES.md) · [GitHub components](docs/GITHUB_COMPONENTS.md) · [Architecture](docs/ARCHITECTURE.md) · [Security model](docs/SECURITY_MODEL.md) · [Strategies](docs/TRADING_STRATEGIES.md) · [Paper execution](docs/PAPER_EXECUTION.md) · [Backtesting](docs/BACKTESTING.md) · [Dashboard](docs/DASHBOARD.md) · [Deployment](docs/DEPLOYMENT.md)

Market data by Jupiter, DexScreener, GeckoTerminal, RugCheck and PumpPortal. Charts by [TradingView Lightweight Charts](https://www.tradingview.com).
