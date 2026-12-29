import { describe, expect, it } from 'vitest';
import type { Frame } from '../../shared/types.ts';
import { candlesToFrames } from '../src/backtest/data.ts';
import { type BacktestConfig, computeMetrics, lastReport, runBacktest, type Series } from '../src/backtest/engine.ts';
import { withdrawnPct } from '../src/engines/market.ts';
import { frame, report, settings } from './helpers.ts';

const MIN = 60_000; const T0 = 1_700_000_000_000;
const cfg = (o: Partial<BacktestConfig> = {}): BacktestConfig => ({ settings: settings({ reentryCooldownMin: 0 }), strategy: 'momentum_breakout', recovery: 'balanced', runner: 'balanced', solUsd: 60, mode: 'recorded', assumedLiquidityUsd: 50_000, poolFeePct: 1, ...o });
const series = (prices: number[], o: (i: number) => Partial<Frame> = () => ({}), sec = [report({ ts: T0 })]): Series => ({ mint: 'm', symbol: 'M', dex: 'pumpswap', creator: null, createdAt: T0 - 2 * 3_600_000, poolCreatedAt: T0 - 2 * 3_600_000, frames: prices.map((p, i) => frame({ ts: T0 + i * 30_000, priceUsd: p * 1e-4, vol5m: 30_000, vol1h: 90_000, liquidityUsd: 80_000 * Math.sqrt(p), ...o(i) })), security: sec.map((s, i) => ({ ...s, ts: s.ts + i })) });
const flat = Array.from({ length: 24 }, () => 1); const fresh = Array.from({ length: 60 }, (_, i) => report({ ts: T0 + i * 60_000 }));
const up = [...flat, 1.1, 1.12, 1.3, 1.6, 2, 2.6, 3.4, 4, 4.5, 4, 3, 2, 1.5, 1.2];

describe('backtest', () => {
  it('trades a breakout, recovers capital and trails the runner', async () => { const r = await runBacktest([series(up, undefined, fresh)], cfg()); expect(r.trades).toHaveLength(1); const t = r.trades[0]!; expect(t.recovered).toBe(true); expect(t.runnerProceeds).toBeGreaterThan(0); expect(t.pnl).toBeGreaterThan(0); expect(r.metrics.final).toBeCloseTo(100 + t.pnl, 6); });
  it('has no look-ahead: the future cannot change what was decided before it', async () => {
    const a = await runBacktest([series(up, undefined, fresh)], cfg()); const b = await runBacktest([series([...up.slice(0, 27), 0.1, 0.05, 0.05], undefined, fresh)], cfg()); expect(a.trades[0]!.openedAt).toBe(b.trades[0]!.openedAt); expect(a.trades[0]!.cost).toBe(b.trades[0]!.cost); expect(b.trades[0]!.pnl).toBeLessThan(0);
  });
  it('fills on a later frame than the decision', async () => { const s = series(up, undefined, fresh); const r = await runBacktest([s], cfg()); const first = s.frames.findIndex((f) => f.priceUsd! > 1.05e-4); expect(r.trades[0]!.openedAt).toBeGreaterThan(s.frames[first]!.ts); });
  it('uses the security report known at the time', async () => { const late = [report({ ts: T0 + 20 * MIN })]; expect((await runBacktest([series(up, undefined, late)], cfg())).trades).toHaveLength(0); expect(lastReport(fresh, T0 + 90_000)!.ts).toBe(T0 + 60_000); expect(lastReport(late, T0)).toBeNull(); });
  it('a drained pool is a loss, not a frozen price', async () => { const r = await runBacktest([series([...flat, 1.1, 1.12, 1.15, 1.15, 1.15], (i) => (i > 26 ? { liquidityUsd: 10 } : {}), fresh)], cfg()); expect(r.metrics.rugLosses).toBe(1); expect(r.trades[0]!.multiple).toBeLessThan(0.1); });
  it('data ending while holding is flagged', async () => { const r = await runBacktest([series([...flat, 1.1, 1.12, 1.15], undefined, fresh)], cfg()); expect(r.trades[0]!.dataEnded).toBe(true); expect(r.warnings.join()).toMatch(/still open/); });
  it('rejected verdicts are never traded and appear as missed', async () => { const r = await runBacktest([series(up, undefined, fresh.map((x) => ({ ...x, verdict: 'REJECT' as const })))], cfg()); expect(r.trades).toHaveLength(0); expect(r.missed[0]!.maxMultipleAfter).toBeGreaterThan(3); expect(r.rejectedBy.SECURITY_VERDICT).toBeGreaterThan(0); });
  it('price-only mode says what it does not know', async () => { const s = series(up, () => ({ liquidityUsd: null, buys5m: null, sells5m: null, traders5m: null, netBuyers5m: null }), []); const r = await runBacktest([s], cfg({ mode: 'price_only' })); expect(r.trades.length).toBeGreaterThan(0); expect(r.warnings.join()).toMatch(/NOT applied/); });
  it('candles become visible only after they close', () => { expect(candlesToFrames([{ ts: 0, o: 1, h: 9, l: 1, c: 2, v: 5 }])[0]).toMatchObject({ ts: 60_000, priceUsd: 2, liquidityUsd: null, buys5m: null }); });
  it('metrics', () => { const t = (pnl: number, i: number) => ({ pnl, openedAt: i, closedAt: i + 1, rug: false, fees: 0, slippage: 0, recovered: false, recoveredAt: null, runnerProceeds: 0 }); const m = computeMetrics([5, -1, -1, -1, 2].map(t), 100, 60); expect(m).toMatchObject({ trades: 5, pnlSol: 4, median: -1, best: 5, worst: -1, maxConsecutiveLosses: 3 }); expect(m.profitFactor).toBeCloseTo(7 / 3); expect(m.winRateLow!).toBeLessThan(0.2); expect(computeMetrics([], 100, 60).winRate).toBeNull(); });
});
describe('liquidity withdrawal', () => {
  it('separates a sell-off from a rug', () => { const h = (p: number, l: number) => [frame({ ts: 0, priceUsd: 1, liquidityUsd: 100 }), frame({ ts: 1, priceUsd: p, liquidityUsd: l })]; expect(withdrawnPct(h(0.25, 50), 0)).toBeCloseTo(0); expect(withdrawnPct(h(1, 10), 0)).toBeCloseTo(90); expect(withdrawnPct(h(0.25, 10), 0)).toBeCloseTo(80); expect(withdrawnPct([frame()], 0)).toBeNull(); });
});
