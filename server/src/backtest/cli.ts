import { parseArgs } from 'node:util';
import { bestPairs, dexPairs } from '../adapters/dexscreener.ts';
import { env } from '../config/env.ts';
import { SettingsStore } from '../core/settingsStore.ts';
import { errMsg, SOL_MINT } from '../core/util.ts';
import { migrate, openDb } from '../db/client.ts';
import { backtestRequest, BacktestService } from './service.ts';

// Usage: npm run backtest -- --mode recorded --hours 24 --strategy all --recovery balanced --runner balanced
const { values: v } = parseArgs({ options: { mode: { type: 'string' }, hours: { type: 'string' }, strategy: { type: 'string' }, recovery: { type: 'string' }, runner: { type: 'string' }, tokens: { type: 'string' }, help: { type: 'boolean', short: 'h' } } });
if (v.help) {
  console.log(`Usage: npm run backtest -- [options]
  --mode      recorded | price_only
  --hours     how far back to go
  --strategy  all | early_launch | momentum_breakout | first_pullback | smart_money | resurrection | hybrid
  --recovery  quick | conservative | balanced | aggressive | adaptive
  --runner    conservative | balanced | aggressive
  --tokens    maximum number of tokens
The embedded database can be used by one process at a time: stop the server first, or use PostgreSQL.`);
  process.exit(0);
}
// The lock refuses a database that a running server is using.
let db: Awaited<ReturnType<typeof openDb>> | null = null;
try {
  db = await openDb({ url: env.databaseUrl, dataDir: env.dataDir }); await migrate(db);
  const st = new SettingsStore(db); await st.load();
  const sol = Number(bestPairs(await dexPairs([SOL_MINT])).get(SOL_MINT)?.priceUsd) || null;
  const svc = new BacktestService(db, () => st.get(), () => sol);
  const req = backtestRequest.parse({ name: 'CLI', ...(v.mode && { mode: v.mode }), ...(v.hours && { hours: Number(v.hours) }), ...(v.strategy && { strategy: v.strategy }), ...(v.recovery && { recovery: v.recovery }), ...(v.runner && { runner: v.runner }), ...(v.tokens && { maxTokens: Number(v.tokens) }) });
  const r = await svc.run(req);
  console.log(JSON.stringify({ tokens: r.tokens, frames: r.frames, signals: r.signals, rejected: r.rejected, rejectedBy: r.rejectedBy, metrics: r.metrics, splits: r.splits.map((x) => ({ name: x.name, trades: x.metrics.trades, pnlSol: x.metrics.pnlSol })), warnings: r.warnings }, null, 2));
} catch (e) { console.error(`Backtest failed: ${errMsg(e)}`); process.exitCode = 1; } finally { await db?.close(); }
