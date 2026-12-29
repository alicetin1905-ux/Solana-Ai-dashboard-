# Architecture

One Node.js process runs the engine, the API and the dashboard. PostgreSQL holds all state.

```
 discovery sources ─► Universe ─► scores + strategies ─► security review ─► risk gates ─► paper order
                        │                                    │                                │
                        ▼                                    ▼                                ▼
                    snapshots                        reports, creators,              orders, positions,
                                                      wallets, exit quotes             ledger, events
                                                                                              │
                          recovery ─► runner ◄── position manager ◄───── real sell quotes ◄───┘
                                                                                              
 REST + WebSocket ─► dashboard        recorded data ─► backtests, replay, missed trades, learning
```

## Components

| Requirement | Where |
|---|---|
| Token discovery, new and migrated pools | `server/src/engines/universe.ts`, `adapters/*`, sources registered in `main.ts` |
| Market data | `engines/universe.ts`, `engines/market.ts` |
| Token security | `engines/security.ts` (pure rules), `engines/intel.ts` (data collection) |
| Creator intelligence, wallet intelligence | `engines/creatorScore.ts`, `engines/walletStats.ts`, `engines/intel.ts` |
| Alpha, lifecycle, categories | `engines/market.ts` |
| Strategies | `strategies/index.ts` |
| Risk manager | `engines/risk.ts` |
| Paper execution and wallet | `execution/fill.ts`, `execution/paperEngine.ts` |
| Position manager and state machine | `execution/positionManager.ts`, `execution/stateMachine.ts` |
| Capital recovery, runner | `execution/recovery.ts`, `execution/runner.ts` |
| Exitability | `engines/exitModel.ts` |
| Agents | `agents/runtime.ts`, `agents/llm.ts` |
| Tournament | `engines/tournament.ts` |
| Backtests and replay | `backtest/*` |
| Learning, missed opportunities, reports | `learning/*` |
| Settings and audit | `config/settings.ts`, `core/settingsStore.ts` |
| API, dashboard | `api/server.ts`, `web/` |

## Rules the code enforces

- **Decision code is pure.** Security, risk, strategy, recovery and runner functions take data and return a result. Live trading and backtests call the same functions.
- **Money is integer.** SOL is stored in lamports and tokens in raw units, as `bigint` in code and `NUMERIC` in the database.
- **The balance changes only with a ledger entry**, in the same transaction as the order and the position.
- **One order per intent.** Unique keys and partial unique indexes prevent a second entry for the same token or two open sells for one position.
- **States are explicit.** `ENTRY_PENDING → OPEN_UNRECOVERED → RECOVERY_TRIGGERED → RECOVERY_PARTIAL → CAPITAL_RECOVERED → RUNNER_ACTIVE → EXITING → CLOSED`, plus `RUG_EXIT` and `TRADE_FAILED`. Other transitions throw.

## Restart and failure

On start, tokens, reports, positions and accounts are loaded. Orders still pending from a crash are marked failed, and no fill is invented for them. Old security reports keep their time stamps, so an entry needs a new review. The equity history keeps a gap for the downtime.

Each source has its own rate limiter, timeout, retries and circuit breaker. Every background task is supervised and never overlaps itself. A lock prevents two servers from using one database.

## Choices

- **PostgreSQL, with an embedded build by default.** The same SQL and migrations run on both. Plain tables were fast enough here, so TimescaleDB was not added.
- **No Redis.** With one process there is nothing to share.
- **TypeScript on both sides**, with shared types in `shared/types.ts`.
