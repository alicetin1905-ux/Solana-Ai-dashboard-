import { describe, expect, it } from 'vitest';
import type { Frame } from '../../shared/types.ts';
import { alphaScore, classifyLifecycle, volatility5m } from '../src/engines/market.ts';
import { classifyWallet, isProven, walletStats, wilsonLower, type WTrade } from '../src/engines/walletStats.ts';
import { evaluateAll, type StrategyContext } from '../src/strategies/index.ts';
import { frame, settings } from './helpers.ts';

const MIN = 60_000; const now = 100 * MIN;
const path = (xs: number[], o: (i: number) => Partial<Frame> = () => ({})) => xs.map((p, i) => frame({ ts: now - (xs.length - 1 - i) * MIN, priceUsd: p, ...o(i) }));
const ctx = (h: Frame[], o: Partial<StrategyContext> = {}): StrategyContext => ({ now, frame: h.at(-1)!, history: h, ageMs: 2 * 3_600_000, poolAgeMs: null, lifecycle: 'EXPANSION', security: null, creator: null, exit: null, smart: { independentBuyers: 0, avgScore: null, insiderLinked: 0 }, ...o });
const get = (c: StrategyContext, id: string) => evaluateAll(c, settings()).find((s) => s.strategy === id)!;

describe('strategies', () => {
  it('breakout needs a real break with volume', () => {
    const flat = Array.from({ length: 20 }, () => 1); const up = path([...flat, 1.1], () => ({ vol5m: 30_000, vol1h: 90_000 }));
    expect(get(ctx(up), 'momentum_breakout').triggered).toBe(true); expect(get(ctx(path([...flat, 1.0])), 'momentum_breakout').triggered).toBe(false); expect(get(ctx(path([...flat, 1.1], () => ({ vol5m: 2000 }))), 'momentum_breakout').triggered).toBe(false);
  });
  it('missing required data never triggers', () => { const h = path([...Array.from({ length: 20 }, () => 1), 1.1], () => ({ vol5m: 30_000, buys5m: null, sells5m: null })); expect(get(ctx(h), 'momentum_breakout').triggered).toBe(false); });
  it('pullback needs impulse, dip and bounce', () => {
    const h = path([1, 1.2, 1.5, 1.8, 2, 1.8, 1.6, 1.4, 1.45, 1.52], (i) => ({ vol5m: i > 5 ? 8000 : 20_000 })); expect(get(ctx(h), 'first_pullback').triggered).toBe(true);
    expect(get(ctx(path([1, 1.2, 1.5, 1.8, 2, 1.5, 1, 0.6, 0.5, 0.52])), 'first_pullback').triggered).toBe(false);
  });
  it('smart money needs two independent proven wallets', () => { const h = path([1, 1, 1, 1.05]); expect(get(ctx(h, { smart: { independentBuyers: 2, avgScore: 70, insiderLinked: 0 } }), 'smart_money').triggered).toBe(true); expect(get(ctx(h, { smart: { independentBuyers: 2, avgScore: 70, insiderLinked: 1 } }), 'smart_money').triggered).toBe(false); expect(get(ctx(h), 'smart_money').triggered).toBe(false); });
  it('hybrid needs an underlying trigger', () => { expect(get(ctx(path([1, 1, 1])), 'hybrid').triggered).toBe(false); });
  it('alpha gives no points for missing data', () => { const a = alphaScore(frame({ traders5m: null, change5m: null }), [], null, 0, now); expect(a.factors.find((f) => f.name.startsWith('Active'))).toMatchObject({ raw: 'no data', points: 0 }); });
  it('classifies the lifecycle', () => { const c = (o: object, f = frame()) => classifyLifecycle({ frame: f, history: [], dex: 'pumpswap', createdAt: null, poolCreatedAt: null, now: 1e9, ...o }); expect(c({ dex: 'pumpfun' })).toBe('PRE_MIGRATION'); expect(c({ createdAt: 1e9 - 600_000 })).toBe('NEW_LAUNCH'); expect(c({ createdAt: 1e9 - 7_200_000, poolCreatedAt: 1e9 - 600_000 })).toBe('NEWLY_MIGRATED'); expect(c({}, frame({ liquidityUsd: 100 }))).toBe('DEAD'); });
  it('volatility needs enough points', () => { expect(volatility5m(path([1, 2]), now)).toBeNull(); expect(volatility5m(path([1, 1.1, 1, 1.1, 1, 1.1]), now)!).toBeGreaterThan(10); });
});
describe('wallet scoring', () => {
  const trip = (n: number, ret: number): WTrade[] => [{ mint: `m${n}`, side: 'buy', usd: 100, tokens: 10, ts: n * 1e6, tokenAgeMs: 1e6, atHigh: false }, { mint: `m${n}`, side: 'sell', usd: 100 * ret, tokens: 10, ts: n * 1e6 + 5e5, tokenAgeMs: 2e6, atHigh: false }];
  it('one lucky trade proves nothing', () => { const s = walletStats(trip(1, 100)); expect(s.winRate).toBe(1); expect(classifyWallet(s, false)).toEqual({ classification: 'UNVERIFIED', score: null }); });
  it('needs a consistent record', () => { const s = walletStats(Array.from({ length: 24 }, (_, i) => trip(i, i % 4 ? 1.5 : 0.7)).flat()); const c = classifyWallet(s, false); expect(c.classification).toBe('CONSISTENTLY_PROFITABLE'); expect(isProven(c.classification, c.score, s)).toBe(true); expect(isProven(c.classification, c.score, { ...s, avgBuyUsd: 3 })).toBe(false); expect(classifyWallet(s, true).classification).toBe('POTENTIAL_INSIDER'); });
  it('counts tokens still held after a rug as full losses', () => {
    const t = trip(1, 2); const s = walletStats([t[0]!], new Set(['m1'])); expect(s).toMatchObject({ closed: 1, wins: 0, realizedUsd: -100 }); expect(walletStats([t[0]!]).closed).toBe(0);
  });
  it('ignores sells whose buys were not seen', () => { expect(walletStats([{ mint: 'x', side: 'sell', usd: 1e6, tokens: 1, ts: 1, tokenAgeMs: null, atHigh: false }]).realizedUsd).toBe(0); });
  it('small samples have a low bound', () => { expect(wilsonLower(3, 3)).toBeLessThan(0.6); expect(wilsonLower(60, 100)).toBeGreaterThan(0.5); });
});
