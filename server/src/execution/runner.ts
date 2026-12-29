import type { RunnerProfileId } from '../../../shared/types.ts';
import { clamp, fmt } from '../core/util.ts';

interface Profile { base: number; volK: number; min: number; max: number; reduceAt: number; reduceFraction: number; maxStages: number; supportMinutes: number }
export const RUNNER_PROFILES: Record<RunnerProfileId, Profile> = {
  conservative: { base: 14, volK: 0.8, min: 10, max: 35, reduceAt: 0.55, reduceFraction: 0.5, maxStages: 2, supportMinutes: 10 },
  balanced: { base: 24, volK: 1.2, min: 18, max: 55, reduceAt: 0.65, reduceFraction: 0.33, maxStages: 2, supportMinutes: 20 },
  aggressive: { base: 36, volK: 1.6, min: 28, max: 72, reduceAt: 0.75, reduceFraction: 0.2, maxStages: 1, supportMinutes: 45 },
};

export interface RunnerInput {
  profile: RunnerProfileId; trailScale: number;
  /** Net exit value now and its peak, both for the quantity held today. */
  value: number; peak: number;
  volatility5mPct: number | null; change5m: number | null; buySell: number | null; volumeAccel: number | null; liquidityGrowth15m: number | null; exitability: number | null;
  /** Lowest price over the profile's support window, excluding the newest minute, and the current price. */
  support: number | null; price: number | null;
  reduceStage: number; ageHours: number; maxHours: number;
  hard: HardExitInput;
}
export interface HardExitInput { verdict: string | null; rejectionReason: string | null; liquidityDropPct: number | null; liquidityCollapsePct: number; noRouteMs: number | null; creatorDump: string | null }
export interface RunnerDecision { action: 'HOLD' | 'REDUCE' | 'EXIT'; fraction: number; trailPct: number; drawdownPct: number; reason: string; rug: boolean; factors: string[] }

/** Matches liquidity that was withdrawn or a known rug, not a warning that liquidity can be withdrawn. */
export const RUG_REASON = /liquidity withdrawn|as rugged/i;
/** Safety exits shared by recovered and unrecovered positions. No profile can switch these off. */
export function hardExit(h: HardExitInput): { reason: string; rug: boolean } | null {
  if (h.liquidityDropPct !== null && h.liquidityDropPct >= h.liquidityCollapsePct) return { reason: `Liquidity collapsed ${fmt(h.liquidityDropPct, 0)}% from its peak`, rug: true };
  if (h.noRouteMs !== null && h.noRouteMs > 60_000) return { reason: `No sell route for ${fmt(h.noRouteMs / 1000, 0)} s`, rug: true };
  if (h.verdict === 'REJECT') return { reason: `Security veto: ${h.rejectionReason ?? 'token rejected'}`, rug: RUG_REASON.test(h.rejectionReason ?? '') };
  if (h.creatorDump) return { reason: h.creatorDump, rug: false };
  return null;
}

export function trailWidth(i: Pick<RunnerInput, 'profile' | 'trailScale' | 'volatility5mPct' | 'change5m' | 'buySell' | 'volumeAccel' | 'liquidityGrowth15m' | 'exitability'>): { pct: number; factors: string[]; weakening: boolean } {
  const p = RUNNER_PROFILES[i.profile]; const factors: string[] = [];
  const vol = i.volatility5mPct ?? 15;
  let w = p.base + p.volK * vol;
  factors.push(`base ${p.base}% + ${p.volK} x volatility ${fmt(vol, 1)}%${i.volatility5mPct === null ? ' (assumed)' : ''}`);
  const strong = (i.change5m ?? 0) > 8 && (i.buySell ?? 0) > 1.2;
  const weakening = (i.buySell !== null && i.buySell < 0.8) || ((i.volumeAccel ?? 1) < 0.5 && (i.change5m ?? 0) < 0);
  if (strong) { w *= 1.15; factors.push('wider: strong momentum'); }
  if (weakening) { w *= 0.8; factors.push('tighter: momentum weakening'); }
  if ((i.liquidityGrowth15m ?? 0) > 10) { w *= 1.08; factors.push('wider: liquidity growing'); }
  if ((i.liquidityGrowth15m ?? 0) < -10) { w *= 0.8; factors.push('tighter: liquidity shrinking'); }
  if (i.exitability !== null && i.exitability < 45) { w *= 0.75; factors.push('tighter: poor exitability'); }
  return { pct: clamp(w * i.trailScale, p.min * Math.min(1, i.trailScale), Math.min(90, p.max * Math.max(1, i.trailScale))), factors, weakening };
}

export function decideRunner(i: RunnerInput): RunnerDecision {
  const p = RUNNER_PROFILES[i.profile]; const t = trailWidth(i);
  const dd = i.peak > 0 ? clamp((1 - i.value / i.peak) * 100, 0, 100) : 0;
  const base = { trailPct: t.pct, drawdownPct: dd, factors: t.factors, rug: false };
  const h = hardExit(i.hard);
  if (h) return { ...base, action: 'EXIT', fraction: 1, reason: h.reason, rug: h.rug };
  if (i.exitability !== null && i.exitability < 12) return { ...base, action: 'EXIT', fraction: 1, reason: `Exitability fell to ${i.exitability}/100` };
  if (dd >= t.pct) return { ...base, action: 'EXIT', fraction: 1, reason: `Fell ${fmt(dd, 1)}% from its peak, trailing distance is ${fmt(t.pct, 1)}%` };
  if (i.maxHours > 0 && i.ageHours >= i.maxHours) return { ...base, action: 'EXIT', fraction: 1, reason: `Maximum runner duration of ${i.maxHours} h reached` };
  const broke = i.support !== null && i.price !== null && i.price < i.support;
  if (i.reduceStage < p.maxStages && dd >= t.pct * (p.reduceAt + i.reduceStage * 0.2) && (t.weakening || broke)) return { ...base, action: 'REDUCE', fraction: p.reduceFraction, reason: `Down ${fmt(dd, 1)}% from peak with ${broke ? 'broken support' : 'weakening momentum'}: reduce by ${p.reduceFraction * 100}%` };
  return { ...base, action: 'HOLD', fraction: 0, reason: `Holding: ${fmt(dd, 1)}% below peak, exit at ${fmt(t.pct, 1)}%` };
}
