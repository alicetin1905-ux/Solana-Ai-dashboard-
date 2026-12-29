import { describe, expect, it } from 'vitest';
import type { Quote } from '../src/adapters/jupiter.ts';
import { toLamports } from '../src/core/util.ts';
import { buildLadder, curveIn, curveOut, exitScore, fitCurve } from '../src/engines/exitModel.ts';
import { simulateFill } from '../src/execution/fill.ts';
import { planRecovery, recoveryStages, sizeRecoverySale } from '../src/execution/recovery.ts';
import { decideRunner, type RunnerInput } from '../src/execution/runner.ts';
import { canTransition } from '../src/execution/stateMachine.ts';
import { settings } from './helpers.ts';

const q = (out: bigint, at = 1000): Quote => ({ inputMint: 'a', outputMint: 'b', inRaw: 1n, outRaw: out, minOutRaw: out, impact: 0, route: [], at, indicative: true });
describe('paper fills', () => {
  const s = settings();
  it('fills at the later quote less haircut, never the decision price', () => { const f = simulateFill(q(1_000_000n), q(980_000n), s, 'k', 1000, 'sell'); expect(f.ok).toBe(true); expect(f.out).toBe(975_100n); expect(f.slippage).toBe(24_900n); });
  it('fails without a route, on stale quotes and beyond tolerance', () => { expect(simulateFill(null, null, s, 'k', 0, 'buy').failure).toBe('NO_ROUTE'); expect(simulateFill(q(1n), null, s, 'k', 0, 'buy').failure).toBe('NO_ROUTE'); expect(simulateFill(q(100n), q(100n, 0), s, 'k', 60_000, 'buy').failure).toBe('STALE_QUOTE'); const f = simulateFill(q(1_000_000n), q(900_000n), s, 'k', 1000, 'buy'); expect(f.failure).toBe('SLIPPAGE_EXCEEDED'); expect(f.fee).toBeGreaterThan(0n); });
  it('charges fees when the transaction does not land, reproducibly', () => { const a = simulateFill(q(9n), q(9n), settings({ txFailurePct: 100 }), 'k', 1000, 'buy'); expect(a.failure).toBe('TX_NOT_LANDED'); expect(a.fee).toBe(toLamports(0.001005)); });
});
describe('exit model', () => {
  it('recovers the curve from two quotes', () => { const t = { a: 2, b: 1e-6 }; const c = fitCurve([1e5, 5e5].map((x) => ({ inRaw: x, out: curveOut(t, x) })))!; expect(c.a).toBeCloseTo(2, 6); expect(curveOut(c, 1e6)).toBeCloseTo(curveOut(t, 1e6), 1); expect(curveIn(c, curveOut(c, 3e5))).toBeCloseTo(3e5, 0); });
  it('cannot extract more than the pool holds', () => { expect(curveIn({ a: 2, b: 1e-6 }, 3e6)).toBeNull(); });
  it('no sell route scores zero', () => { expect(exitScore({ ladder: [], roundTripLossPct: null, sellRoute: false, liquidityUsd: 1e6, liquidityChange30mPct: 0, lpLockedPct: 100, quoteAgeMs: 0 }).score).toBe(0); expect(exitScore({ ladder: [], roundTripLossPct: null, sellRoute: null, liquidityUsd: 1e6, liquidityChange30mPct: 0, lpLockedPct: 100, quoteAgeMs: 0 }).score).toBe(0); });
});
describe('capital recovery', () => {
  const none = { volatility5mPct: null, exitability: null, verdict: null }; const L = toLamports;
  it('uses net exit value and waits for its trigger', () => { const st = recoveryStages('balanced', none); expect(planRecovery({ costLamports: L(1), recoveredLamports: 0n, netFullExitLamports: L(1.99), stages: st }).action).toBe('NONE'); const p = planRecovery({ costLamports: L(1), recoveredLamports: 0n, netFullExitLamports: L(2), stages: st }); expect(p.action).toBe('SELL'); expect(p.targetLamports).toBe(L(1)); });
  it('conservative recovers in two steps and stops when done', () => {
    const st = recoveryStages('conservative', none); expect(planRecovery({ costLamports: L(1), recoveredLamports: 0n, netFullExitLamports: L(1.35), stages: st }).targetLamports).toBe(L(0.5));
    expect(planRecovery({ costLamports: L(1), recoveredLamports: L(0.5), netFullExitLamports: L(0.9), stages: st }).action).toBe('NONE'); expect(planRecovery({ costLamports: L(1), recoveredLamports: L(0.5), netFullExitLamports: L(1.2), stages: st }).targetLamports).toBe(L(0.5)); expect(planRecovery({ costLamports: L(1), recoveredLamports: L(1), netFullExitLamports: L(9), stages: st }).action).toBe('NONE');
  });
  it('early sells a first slice at 1.2x and the rest of the cost at 2x', () => { const st = recoveryStages('early', none); const plan = (v: number, r = 0) => planRecovery({ costLamports: L(1), recoveredLamports: L(r), netFullExitLamports: L(v), stages: st }); expect(plan(1.19).action).toBe('NONE'); expect(plan(1.21).targetLamports).toBe(L(0.4)); expect(plan(1, 0.4).action).toBe('NONE'); expect(plan(1.7, 0.4).targetLamports).toBe(L(0.6)); });
  it('adaptive moves its trigger with conditions', () => { const calm = recoveryStages('adaptive', { volatility5mPct: 5, exitability: 90, verdict: 'PASS' })[0]!.atMultiple; const wild = recoveryStages('adaptive', { volatility5mPct: 40, exitability: 30, verdict: 'CAUTION' })[0]!.atMultiple; expect(calm).toBeGreaterThan(2.5); expect(wild).toBeLessThan(1.6); });
  it('sizes for slippage and fees: sells more than a price-only calculation would', async () => {
    const curve = { a: 3, b: 1e-9 }; const held = 1_000_000_000n; const fee = 1_005_000n; const net = (r: bigint) => BigInt(Math.floor(curveOut(curve, Number(r)))) - fee; const target = L(1);
    const r = await sizeRecoverySale(held, target, net(held), async (x) => ({ net: net(x), impact: 0 })); expect(r.feasible).toBe(true); expect(net(r.raw)).toBeGreaterThanOrEqual(target); expect(Number(net(r.raw))).toBeLessThan(Number(target) * 1.03); expect(Number(r.raw)).toBeGreaterThan(1e9 / 3); expect(r.quotes).toBeLessThanOrEqual(3);
  });
  it('explains when recovery is impossible', async () => { const r = await sizeRecoverySale(100n, L(1), L(0.4), async () => null); expect(r.feasible).toBe(false); expect(r.explanation).toMatch(/0.4 SOL/); });
});
describe('runner', () => {
  const base = (o: Partial<RunnerInput> = {}): RunnerInput => ({ profile: 'balanced', trailScale: 1, value: 1, peak: 1, volatility5mPct: 10, change5m: 0, buySell: 1, volumeAccel: 1, liquidityGrowth15m: 0, exitability: 80, support: null, price: null, reduceStage: 0, ageHours: 1, maxHours: 0, hard: { verdict: 'PASS', rejectionReason: null, liquidityDropPct: 0, liquidityCollapsePct: 40, noRouteMs: null, creatorDump: null }, ...o });
  it('has no upside cap', () => { for (const m of [10, 100, 100_000]) expect(decideRunner(base({ value: m, peak: m })).action).toBe('HOLD'); });
  it('trails wider in volatile markets', () => { expect(decideRunner(base({ volatility5mPct: 25 })).trailPct).toBeGreaterThan(decideRunner(base({ volatility5mPct: 5 })).trailPct); expect(decideRunner(base({ value: 0.5 })).action).toBe('EXIT'); expect(decideRunner(base({ value: 0.9 })).action).toBe('HOLD'); });
  it('exits a profitable runner when liquidity collapses', () => { const d = decideRunner(base({ value: 50, peak: 50, hard: { ...base().hard, liquidityDropPct: 60 } })); expect(d).toMatchObject({ action: 'EXIT', rug: true }); });
  it('exits on creator dump and security downgrade', () => { expect(decideRunner(base({ hard: { ...base().hard, creatorDump: 'Creator sold' } })).action).toBe('EXIT'); expect(decideRunner(base({ hard: { ...base().hard, verdict: 'REJECT' } })).action).toBe('EXIT'); });
  it('reduces in stages when momentum weakens', () => { expect(decideRunner(base({ value: 0.73, buySell: 0.6 })).action).toBe('REDUCE'); });
});
describe('state machine', () => { it('only allows defined moves', () => { expect(canTransition('OPEN_UNRECOVERED', 'RUNNER_ACTIVE')).toBe(false); expect(canTransition('CLOSED', 'OPEN_UNRECOVERED')).toBe(false); expect(canTransition('RECOVERY_TRIGGERED', 'CAPITAL_RECOVERED')).toBe(true); }); });

describe('exit ladder', () => {
  it('still shows a selling cost when the displayed price lags below the pool', () => {
    const curve = { a: 1.1, b: 0.01 }; const l = buildLadder(1, curve, []);
    for (const p of l) { expect(p.outSol).toBeLessThan(p.sizeSol); expect(p.lossPct).toBeGreaterThan(0); }
    expect(l.at(-1)!.lossPct!).toBeGreaterThan(l[0]!.lossPct!);
  });
});
