import type { Condition, CreatorProfile, Exitability, Frame, Lifecycle, SecurityReport, StrategyId, StrategySignal } from '../../../shared/types.ts';
import type { Settings } from '../config/settings.ts';
import { fmt } from '../core/util.ts';
import { buySellRatio, frameAt, growthPct, volumeAcceleration } from '../engines/market.ts';

export interface StrategyContext {
  now: number;
  frame: Frame;
  /** Oldest first, ending with `frame`. Must contain nothing newer than `now`. */
  history: Frame[];
  ageMs: number | null;
  poolAgeMs: number | null;
  lifecycle: Lifecycle;
  security: SecurityReport | null;
  creator: CreatorProfile | null;
  exit: Exitability | null;
  smart: { independentBuyers: number; avgScore: number | null; insiderLinked: number };
  /** Price-only backtests: conditions without data are left out of the score and reported, instead of failing the setup. */
  priceOnly?: boolean;
}
export interface StrategyDef { id: StrategyId; name: string; letter: string; goal: string; evaluate(c: StrategyContext): Omit<StrategySignal, 'strategy' | 'score' | 'triggered'> }

const MIN = 60_000;
const range = (x: number | null, lo: number, hi: number) => (x === null ? null : x >= lo && x <= hi);
const cond = (name: string, pass: boolean | null, value: string, weight: number, required = false): Condition => ({ name, pass, value, weight, required });
const pct = (x: number | null) => (x === null ? 'no data' : `${fmt(x, 1)}%`);
const val = (x: number | null, unit = '') => (x === null ? 'no data' : `${fmt(x)}${unit}`);
const priced = (h: Frame[]) => h.filter((f) => f.priceUsd !== null);

const earlyLaunch: StrategyDef = {
  id: 'early_launch', name: 'Early Launch Sniper', letter: 'A', goal: 'Find orderly new launches before the main expansion',
  evaluate(c) {
    const f = c.frame; const age = c.ageMs === null ? null : c.ageMs / MIN; const r = buySellRatio(f);
    const peak = Math.max(...priced(c.history).map((x) => x.priceUsd!), 0);
    const held = f.priceUsd && peak ? f.priceUsd / peak * 100 : null;
    const conc = c.security?.checks.find((k) => k.id === 'holders');
    return { summary: `Launch is ${val(age, ' min')} old with ${val(f.traders5m)} active traders`, conditions: [
      cond('Age 3-60 min', range(age, 3, 60), val(age, ' min'), 10, true),
      cond('At least 40 traders in 5m', f.traders5m === null ? null : f.traders5m >= 40, val(f.traders5m), 15, true),
      cond('Buy/sell ratio 1.05-3.5', range(r, 1.05, 3.5), val(r), 15, true),
      cond('5m change -10% to +80%', range(f.change5m, -10, 80), pct(f.change5m), 15, true),
      cond('Holding 65% of its high', held === null ? null : held >= 65, pct(held), 15, true),
      cond('Holders growing', c.history.length < 4 ? null : (growthPct(c.history, 'holders', c.now, 3 * MIN) ?? -1) > 0, pct(growthPct(c.history, 'holders', c.now, 3 * MIN)), 10),
      cond('Holder distribution acceptable', !conc || conc.status === 'unknown' ? null : conc.status !== 'fail', conc?.detail ?? 'no data', 10, true),
      cond('Creator without adverse record', c.creator?.score == null ? null : c.creator.score >= 40, val(c.creator?.score ?? null, '/100'), 10),
    ] };
  },
};

const momentum: StrategyDef = {
  id: 'momentum_breakout', name: 'Momentum Breakout', letter: 'B', goal: 'Join a verified price and volume expansion',
  evaluate(c) {
    const f = c.frame; const past = priced(c.history).filter((x) => x.ts <= c.now - MIN && x.ts >= c.now - 45 * MIN);
    const span = past.length ? (c.now - past[0]!.ts) / MIN : 0;
    const high = past.length >= 5 && span >= 6 ? Math.max(...past.map((x) => x.priceUsd!)) : null;
    const ext = high && f.priceUsd ? (f.priceUsd / high - 1) * 100 : null;
    const acc = volumeAcceleration(f, c.ageMs); const r = buySellRatio(f); const lg = growthPct(c.history, 'liquidityUsd', c.now, 10 * MIN);
    return { summary: ext === null ? 'Not enough price history to define a range' : `Price is ${pct(ext)} against the local high with ${val(acc, 'x')} volume`, conditions: [
      cond('Breaks the local high by 1.5%', ext === null ? null : ext >= 1.5, pct(ext), 20, true),
      cond('Not extended more than 45% past it', ext === null ? null : ext <= 45, pct(ext), 10, true),
      cond('Volume at least 1.6x its average', acc === null ? null : acc >= 1.6, val(acc, 'x'), 20, true),
      cond('Buy/sell ratio above 1.15', r === null ? null : r >= 1.15, val(r), 15, true),
      cond('Liquidity not shrinking', lg === null ? null : lg >= -3, pct(lg), 10, true),
      cond('More net buyers', f.netBuyers5m === null ? null : f.netBuyers5m > 0, val(f.netBuyers5m), 10),
      cond('5m change below 100%', f.change5m === null ? null : f.change5m <= 100, pct(f.change5m), 5, true),
      cond('1h trend is up', f.change1h === null ? null : f.change1h > 0, pct(f.change1h), 10),
    ] };
  },
};

const pullback: StrategyDef = {
  id: 'first_pullback', name: 'First Pullback Sniper', letter: 'C', goal: 'Buy a controlled pullback after a strong first impulse',
  evaluate(c) {
    const f = c.frame; const h = priced(c.history).filter((x) => x.ts >= c.now - 3 * 60 * MIN);
    let pi = 0; h.forEach((x, i) => { if (x.priceUsd! > h[pi]!.priceUsd!) pi = i; });
    const peak = h[pi]; const before = h.slice(0, pi); const after = h.slice(pi + 1);
    const low0 = before.length ? Math.min(...before.map((x) => x.priceUsd!)) : null;
    const impulse = peak && low0 ? (peak.priceUsd! / low0 - 1) * 100 : null;
    let lowF: Frame | null = null; for (const x of after) if (!lowF || x.priceUsd! < lowF.priceUsd!) lowF = x;
    const depth = peak && lowF ? (1 - lowF.priceUsd! / peak.priceUsd!) * 100 : null;
    const dur = peak && after.length ? (c.now - peak.ts) / MIN : null;
    const bounce = lowF && f.priceUsd ? (f.priceUsd / lowF.priceUsd! - 1) * 100 : null;
    const keep = peak?.liquidityUsd && f.liquidityUsd !== null ? f.liquidityUsd / peak.liquidityUsd * 100 : null;
    const r = buySellRatio(f);
    const contraction = peak?.vol5m && lowF?.vol5m != null ? lowF.vol5m / peak.vol5m : null;
    return { summary: impulse === null ? 'No completed impulse yet' : `Impulse ${pct(impulse)}, pullback ${pct(depth)}, bounce ${pct(bounce)}`, conditions: [
      cond('Impulse of at least 50%', impulse === null ? null : impulse >= 50, pct(impulse), 20, true),
      cond('Pullback of 18-50%', range(depth, 18, 50), pct(depth), 20, true),
      cond('Pullback lasted 2-60 min', range(dur, 2, 60), val(dur, ' min'), 10, true),
      cond('Bounce of 3-25% off the low', range(bounce, 3, 25), pct(bounce), 15, true),
      cond('Liquidity kept above 75%', keep === null ? null : keep >= 75, pct(keep), 10, true),
      cond('Buyers back in control', r === null ? null : r >= 1.1, val(r), 15, true),
      cond('Volume contracted into the low', contraction === null ? null : contraction < 0.85, val(contraction, 'x'), 10),
    ] };
  },
};

const smartMoney: StrategyDef = {
  id: 'smart_money', name: 'Smart Money Accumulation', letter: 'D', goal: 'Follow several independent wallets with a proven record',
  evaluate(c) {
    const f = c.frame; const s = c.smart; const r = buySellRatio(f);
    return { summary: `${s.independentBuyers} proven independent wallet(s) bought recently`, conditions: [
      cond('Two or more proven wallets', s.independentBuyers >= 2, String(s.independentBuyers), 35, true),
      cond('Average wallet score at least 50', s.avgScore === null ? null : s.avgScore >= 50, val(s.avgScore, '/100'), 20, true),
      cond('No insider-linked wallets among them', s.insiderLinked === 0, String(s.insiderLinked), 10, true),
      cond('Own momentum confirmation', f.change5m === null ? null : f.change5m > 0 && f.change5m < 80, pct(f.change5m), 15, true),
      cond('Buy/sell ratio above 1', r === null ? null : r > 1, val(r), 10),
      cond('Liquidity not shrinking', (growthPct(c.history, 'liquidityUsd', c.now, 10 * MIN) ?? 0) >= -5, pct(growthPct(c.history, 'liquidityUsd', c.now, 10 * MIN)), 10, true),
    ] };
  },
};

const resurrection: StrategyDef = {
  id: 'resurrection', name: 'Resurrection Scanner', letter: 'E', goal: 'Find older tokens with genuinely renewed activity',
  evaluate(c) {
    const f = c.frame; const days = c.ageMs === null ? null : c.ageMs / 86_400_000; const r = buySellRatio(f);
    const surge = f.vol1h !== null && f.vol24h ? f.vol1h / (f.vol24h / 24) : null;
    const lg = growthPct(c.history, 'liquidityUsd', c.now, 30 * MIN);
    return { summary: `Token is ${val(days, ' days')} old; hourly volume is ${val(surge, 'x')} its daily average`, conditions: [
      cond('Older than 3 days', days === null ? null : days >= 3, val(days, ' d'), 5, true),
      cond('Hourly volume 2.5x its daily average', surge === null ? null : surge >= 2.5, val(surge, 'x'), 25, true),
      cond('1h change +5% to +120%', range(f.change1h, 5, 120), pct(f.change1h), 20, true),
      cond('Buy/sell ratio above 1.15', r === null ? null : r >= 1.15, val(r), 15, true),
      cond('Liquidity stable or growing', lg === null ? null : lg >= -2, pct(lg), 15, true),
      cond('At least 40 traders in 5m', f.traders5m === null ? null : f.traders5m >= 40, val(f.traders5m), 10),
      cond('Net new buyers', f.netBuyers5m === null ? null : f.netBuyers5m > 0, val(f.netBuyers5m), 10),
    ] };
  },
};

export const BASE_STRATEGIES: StrategyDef[] = [earlyLaunch, momentum, pullback, smartMoney, resurrection];
export const STRATEGY_INFO: { id: StrategyId; name: string; letter: string; goal: string }[] = [
  ...BASE_STRATEGIES.map(({ id, name, letter, goal }) => ({ id, name, letter, goal })),
  { id: 'hybrid', name: 'Adaptive Hybrid', letter: 'F', goal: 'Weighted blend of A-E that still needs one of them to trigger' },
];
export const strategyEnabled = (s: Settings, id: StrategyId): boolean => ({ early_launch: s.strategyEarlyLaunch, momentum_breakout: s.strategyMomentum, first_pullback: s.strategyPullback, smart_money: s.strategySmartMoney, resurrection: s.strategyResurrection, hybrid: s.strategyHybrid })[id];
const weightOf = (s: Settings, id: StrategyId): number => ({ early_launch: s.weightEarlyLaunch, momentum_breakout: s.weightMomentum, first_pullback: s.weightPullback, smart_money: s.weightSmartMoney, resurrection: s.weightResurrection, hybrid: 0 })[id];

export function evaluateStrategy(def: StrategyDef, c: StrategyContext, minScore: number): StrategySignal {
  const e = def.evaluate(c);
  const usable = c.priceOnly ? e.conditions.filter((k) => k.pass !== null) : e.conditions;
  const total = usable.reduce((a, k) => a + k.weight, 0);
  const got = usable.filter((k) => k.pass === true).reduce((a, k) => a + k.weight, 0);
  const score = total ? Math.round(got / total * 100) : 0;
  const required = usable.filter((k) => k.required);
  // Missing data on a required condition blocks the trigger: null is not a pass.
  return { strategy: def.id, score, triggered: required.length > 0 && required.every((k) => k.pass === true) && score >= minScore, conditions: e.conditions, summary: e.summary };
}

export function evaluateAll(c: StrategyContext, s: Settings): StrategySignal[] {
  const base = BASE_STRATEGIES.map((d) => evaluateStrategy(d, c, s.minStrategyScore));
  const on = base.filter((b) => strategyEnabled(s, b.strategy));
  // Self-weighted mean: strong signals dominate, so four irrelevant setups do not dilute a good one.
  const num = on.reduce((a, b) => a + weightOf(s, b.strategy) * b.score * b.score, 0); const den = on.reduce((a, b) => a + weightOf(s, b.strategy) * b.score, 0);
  const score = den ? Math.round(num / den) : 0;
  const trig = on.filter((b) => b.triggered); const support = on.filter((b) => b.score >= 50).length;
  const hybrid: StrategySignal = { strategy: 'hybrid', score, triggered: trig.length > 0 && support >= 2 && score >= s.minStrategyScore, summary: trig.length ? `Triggered by ${trig.map((t) => t.strategy).join(', ')}` : 'No underlying strategy has triggered', conditions: [
    { name: 'An underlying strategy triggered', pass: trig.length > 0, required: true, weight: 50, value: trig.map((t) => t.strategy).join(', ') || 'none' },
    { name: 'Two strategies score 50 or more', pass: support >= 2, required: true, weight: 25, value: String(support) },
    { name: `Blended score at least ${s.minStrategyScore}`, pass: score >= s.minStrategyScore, required: true, weight: 25, value: String(score) },
  ] };
  return [...base, hybrid];
}
export const localHighBreak = (h: Frame[], now: number) => { const f = h.at(-1); const p = frameAt(h, now - MIN); return !!f?.priceUsd && !!p && h.length > 6 && f.priceUsd > 1.015 * Math.max(...h.filter((x) => x.ts <= now - MIN && x.priceUsd !== null).map((x) => x.priceUsd!), 0); };
