import type { AlphaScore, Category, Frame, Lifecycle, Verdict } from '../../../shared/types.ts';
import { clamp, fmt, stdev } from '../core/util.ts';

/** Bonding-curve venues: the token has not migrated to an open AMM yet. */
const CURVES = new Set(['pumpfun', 'pump-fun', 'pump.fun', 'launchlab', 'raydium-launchlab', 'meteoradbc', 'meteora-dbc', 'moonshot', 'moonit', 'boop-fun', 'heaven']);
export const isCurve = (dex: string | null) => dex !== null && CURVES.has(dex.toLowerCase());

export const buySellRatio = (f: Frame): number | null => (f.buys5m === null || f.sells5m === null || f.buys5m + f.sells5m === 0 ? null : f.buys5m / Math.max(1, f.sells5m));
/** 5-minute volume against the average 5 minutes of the last hour. For tokens younger than an hour the divisor is their age. */
export function volumeAcceleration(f: Frame, ageMs: number | null): number | null {
  if (f.vol5m === null || f.vol1h === null || f.vol1h <= 0) return null;
  const buckets = clamp((ageMs ?? 3_600_000) / 300_000, 1, 12);
  return f.vol5m / (f.vol1h / buckets);
}
/** Last frame at or before `ts`. */
export function frameAt(h: Frame[], ts: number): Frame | null {
  for (let i = h.length - 1; i >= 0; i--) if (h[i]!.ts <= ts) return h[i]!;
  return null;
}
export function growthPct(h: Frame[], key: 'liquidityUsd' | 'holders' | 'priceUsd', now: number, windowMs: number): number | null {
  const last = h.at(-1)?.[key] ?? null;
  const past = frameAt(h, now - windowMs)?.[key] ?? null;
  return last === null || past === null || past <= 0 ? null : (last / past - 1) * 100;
}
/**
 * Share of pool liquidity that was withdrawn since `since`, in percent. In a constant-product pool the USD depth moves with the
 * square root of price, so that part is removed first: a plain sell-off is not a rug.
 */
export function withdrawnPct(h: Frame[], since: number): number | null {
  const now = h.at(-1); if (!now || now.liquidityUsd === null) return null;
  let worst: number | null = null;
  for (const f of h) {
    if (f.ts < since || !f.liquidityUsd || f === now) continue;
    const move = f.priceUsd && now.priceUsd ? Math.sqrt(Math.min(1, now.priceUsd / f.priceUsd)) : 1;
    worst = Math.max(worst ?? 0, (1 - now.liquidityUsd / (f.liquidityUsd * move)) * 100);
  }
  return worst;
}
/** Volatility of log returns scaled to a five-minute horizon, in percent. */
export function volatility5m(h: Frame[], now: number, windowMs = 30 * 60_000): number | null {
  const xs = h.filter((f) => f.ts >= now - windowMs && f.priceUsd);
  if (xs.length < 5) return null;
  const rets: number[] = [];
  for (let i = 1; i < xs.length; i++) {
    const dt = (xs[i]!.ts - xs[i - 1]!.ts) / 300_000;
    if (dt > 0) rets.push(Math.log(xs[i]!.priceUsd! / xs[i - 1]!.priceUsd!) / Math.sqrt(dt));
  }
  return rets.length < 4 ? null : stdev(rets) * 100;
}

export function classifyLifecycle(a: { frame: Frame | null; history: Frame[]; dex: string | null; createdAt: number | null; poolCreatedAt: number | null; now: number }): Lifecycle {
  const { frame: f, now } = a;
  if (!f) return 'UNKNOWN';
  const born = a.createdAt ?? a.poolCreatedAt;
  const age = born === null ? null : now - born;
  const curve = isCurve(a.dex);
  if ((f.liquidityUsd !== null && f.liquidityUsd < 1500 && !curve) || (age !== null && age > 2 * 3_600_000 && f.vol1h !== null && f.vol1h < 100)) return 'DEAD';
  if (curve) return 'PRE_MIGRATION';
  const poolAge = a.poolCreatedAt === null ? null : now - a.poolCreatedAt;
  if (poolAge !== null && poolAge < 3_600_000 && a.createdAt !== null && a.poolCreatedAt! - a.createdAt > 120_000) return 'NEWLY_MIGRATED';
  if (age !== null && age < 3_600_000) return 'NEW_LAUNCH';
  const hourly = f.vol24h !== null && f.vol1h !== null && f.vol24h > 0 ? f.vol1h / (f.vol24h / 24) : null;
  if (age !== null && age > 3 * 86_400_000 && hourly !== null && hourly > 3 && (f.change1h ?? 0) > 10) return 'RESURRECTION';
  if ((growthPct(a.history, 'liquidityUsd', now, 15 * 60_000) ?? 0) > 30) return 'FRESH_LIQUIDITY';
  if ((f.change1h ?? 0) > 20) return 'EXPANSION';
  if ((f.change1h ?? 0) < -25) return 'EXHAUSTED';
  return age === null ? 'UNKNOWN' : 'ESTABLISHED';
}

/** Market-quality score. Raw values are always shown beside the points they earned. */
export function alphaScore(f: Frame, history: Frame[], ageMs: number | null, smartBuyers: number, now: number): AlphaScore {
  const factors: AlphaScore['factors'] = [];
  const add = (name: string, raw: number | null, unit: string, max: number, curve: (x: number) => number) =>
    factors.push({ name, raw: raw === null ? 'no data' : `${fmt(raw)}${unit}`, points: raw === null ? 0 : Math.round(clamp(curve(raw), 0, 1) * max * 10) / 10, max });
  add('Price momentum (5m)', f.change5m, '%', 20, (x) => (x <= 0 ? 0 : x <= 60 ? x / 30 : 1 - (x - 60) / 120));
  add('Volume acceleration', volumeAcceleration(f, ageMs), 'x', 20, (x) => (x - 0.8) / 2);
  add('Buy/sell ratio (5m)', buySellRatio(f), '', 15, (x) => (x - 0.8) / 1.2);
  add('Active traders (5m)', f.traders5m, '', 15, (x) => x / 120);
  add('Liquidity', f.liquidityUsd, ' USD', 10, (x) => Math.log10(Math.max(1, x) / 5000) / 1.3);
  add('Liquidity growth (15m)', growthPct(history, 'liquidityUsd', now, 900_000), '%', 10, (x) => x / 25);
  add('Holder growth (15m)', growthPct(history, 'holders', now, 900_000), '%', 5, (x) => x / 10);
  add('Proven wallets buying', smartBuyers, '', 5, (x) => x / 3);
  const score = Math.round(factors.reduce((a, x) => a + x.points, 0));
  const top = [...factors].sort((a, b) => b.points / b.max - a.points / a.max).slice(0, 2).map((x) => x.name.toLowerCase());
  const missing = factors.filter((x) => x.raw === 'no data').length;
  return { score, factors, interpretation: `${score >= 65 ? 'Strong' : score >= 45 ? 'Moderate' : 'Weak'} market activity, led by ${top.join(' and ')}${missing ? `; ${missing} factor(s) had no data and earned nothing` : ''}.` };
}

export function categorize(a: { lifecycle: Lifecycle; frame: Frame | null; alpha: number | null; verdict: Verdict | null; smartBuyers: number; trending: boolean; ageMs: number | null; breakout: boolean }): Category[] {
  const out: Category[] = [];
  const f = a.frame;
  const map: Partial<Record<Lifecycle, Category>> = { PRE_MIGRATION: 'PRE_MIGRATION', NEW_LAUNCH: 'NEW_LAUNCH', NEWLY_MIGRATED: 'NEWLY_MIGRATED', FRESH_LIQUIDITY: 'FRESH_LIQUIDITY', EXHAUSTED: 'EXHAUSTED', RESURRECTION: 'RESURRECTION' };
  if (map[a.lifecycle]) out.push(map[a.lifecycle]!);
  if (a.trending) out.push('TRENDING');
  if (a.breakout) out.push('MOMENTUM_BREAKOUT');
  if (a.smartBuyers >= 2) out.push('SMART_MONEY');
  if (f && (volumeAcceleration(f, a.ageMs) ?? 0) > 2.5 && (f.vol5m ?? 0) > 3000) out.push('VOLUME_EXPANSION');
  if ((a.alpha ?? 0) >= 60 && a.ageMs !== null && a.ageMs < 6 * 3_600_000 && a.verdict !== 'REJECT') out.push('EARLY_RUNNER');
  if (a.verdict === 'REJECT') out.push('SECURITY_REJECTED');
  else if (a.verdict === 'CAUTION' || a.verdict === 'UNKNOWN' || a.verdict === 'DATA_DEGRADED') out.push('HIGH_RISK');
  return out;
}
