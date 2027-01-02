import type { RecoveryPolicyId } from '../../../shared/types.ts';
import type { Settings } from '../config/settings.ts';
import { clamp } from '../core/util.ts';
import { type Curve, curveIn } from '../engines/exitModel.ts';

export interface RecoveryStage { atMultiple: number; /** cumulative share of cost to have recovered after this stage */ recoverPct: number }

/** Multiples are measured on net exit value (what a full sell would really pay), never on the displayed price. */
export function recoveryStages(policy: RecoveryPolicyId, m: { volatility5mPct: number | null; exitability: number | null; verdict: string | null }, smallWinPct = 13): RecoveryStage[] {
  switch (policy) {
    case 'small': return [{ atMultiple: 1 + smallWinPct / 100, recoverPct: 100 }]; // sold in one go, see takeAll
    case 'quick': return [{ atMultiple: 1.25, recoverPct: 50 }, { atMultiple: 1.6, recoverPct: 100 }];
    case 'conservative': return [{ atMultiple: 1.3, recoverPct: 50 }, { atMultiple: 1.6, recoverPct: 100 }];
    case 'early': return [{ atMultiple: 1.2, recoverPct: 40 }, { atMultiple: 2, recoverPct: 100 }]; // tournament only, not a setting
    case 'balanced': return [{ atMultiple: 2, recoverPct: 100 }];
    case 'aggressive': return [{ atMultiple: 3, recoverPct: 100 }];
    case 'adaptive': {
      // Riskier conditions pull the trigger closer; calm, liquid, clean tokens get more room.
      let x = 2.2;
      x -= clamp(((m.volatility5mPct ?? 15) - 10) / 25, -0.4, 0.6);
      x += clamp(((m.exitability ?? 40) - 60) / 60, -0.4, 0.5);
      x += m.verdict === 'PASS' ? 0.25 : -0.15;
      return [{ atMultiple: Math.round(clamp(x, 1.4, 3) * 100) / 100, recoverPct: 100 }];
    }
  }
}

/** Small win only: the whole position is sold once a full sale would really pay this much more than the cost. Nothing is left to run. */
export const takeAll = (policy: RecoveryPolicyId, multiple: number, smallWinPct: number): boolean => policy === 'small' && (multiple - 1) * 100 >= smallWinPct;

/** Quick only: once a first part is sold at a profit, the tokens still held may lose at most this share of what they cost. */
export const QUICK_REST_STOP_PCT = 5;
/** How far the tokens still held are below their own share of the cost, when that is a reason to sell them; otherwise null. */
export function restStop(policy: RecoveryPolicyId, i: { cost: number; recovered: number; heldShare: number; netFullExit: number }): number | null {
  if (policy !== 'quick' || i.recovered <= 0 || i.heldShare <= 0) return null;
  const below = (1 - i.netFullExit / (i.cost * i.heldShare)) * 100; return below >= QUICK_REST_STOP_PCT ? below : null;
}

export interface RecoveryPlan { action: 'NONE' | 'SELL'; stage: number; targetLamports: bigint; reason: string }

/** Decides whether a stage is due and how many net lamports it still has to bring in. */
export function planRecovery(i: { costLamports: bigint; recoveredLamports: bigint; netFullExitLamports: bigint; stages: RecoveryStage[] }): RecoveryPlan {
  const none = (reason: string): RecoveryPlan => ({ action: 'NONE', stage: -1, targetLamports: 0n, reason });
  if (i.recoveredLamports >= i.costLamports) return none('Capital already recovered');
  // total position value including what was already taken out
  const multiple = Number(i.netFullExitLamports + i.recoveredLamports) / Number(i.costLamports);
  let due: { s: RecoveryStage; idx: number } | null = null;
  i.stages.forEach((s, idx) => { if (multiple >= s.atMultiple) due = { s, idx }; });
  if (!due) return none(`Net value ${multiple.toFixed(2)}x is below the ${i.stages[0]!.atMultiple}x trigger`);
  const d = due as { s: RecoveryStage; idx: number };
  const want = (i.costLamports * BigInt(Math.round(d.s.recoverPct * 100))) / 10_000n - i.recoveredLamports;
  // A few lamports short of a partial stage is not worth another sale and its fee.
  if (want <= (d.s.recoverPct < 100 ? i.costLamports / 100n : 0n)) return none(`Stage ${d.idx + 1} already completed`);
  return { action: 'SELL', stage: d.idx, targetLamports: want, reason: `Net value reached ${multiple.toFixed(2)}x (trigger ${d.s.atMultiple}x): recover ${d.s.recoverPct}% of cost` };
}

export type SellQuoter = (raw: bigint) => Promise<{ net: bigint; impact: number | null } | null>;
export interface SizedSale { feasible: boolean; raw: bigint; net: bigint; quotes: number; explanation: string }

/**
 * Finds the smallest token quantity whose *net* quoted proceeds (after haircut and fees) reach the target.
 * Each guess is checked with a real quote, so the answer never rests on the curve alone.
 */
export async function sizeRecoverySale(held: bigint, target: bigint, fullNet: bigint, quote: SellQuoter, maxQuotes = 3): Promise<SizedSale> {
  if (held <= 0n) return { feasible: false, raw: 0n, net: 0n, quotes: 0, explanation: 'No tokens held' };
  if (fullNet < target) return { feasible: false, raw: held, net: fullNet, quotes: 0, explanation: `Selling the entire position would return ${Number(fullNet) / 1e9} SOL net, less than the ${Number(target) / 1e9} SOL needed` };
  // Fees are fixed per sale, so proportional sizing slightly undershoots the fee part; the headroom covers it.
  let guess = clampRaw(BigInt(Math.ceil(Number(held) * (Number(target) / Number(fullNet)) * 1.002)), held);
  let best: { raw: bigint; net: bigint } | null = null;
  const pts: { inRaw: number; out: number }[] = [{ inRaw: Number(held), out: Number(fullNet) }];
  let used = 0;
  while (used < maxQuotes) {
    const q = await quote(guess); used++;
    if (!q) return { feasible: false, raw: 0n, net: 0n, quotes: used, explanation: 'Sell quote became unavailable while sizing the recovery' };
    pts.push({ inRaw: Number(guess), out: Number(q.net) });
    if (q.net >= target) { if (!best || guess < best.raw) best = { raw: guess, net: q.net }; if (Number(q.net) <= Number(target) * 1.01) break; }
    const c = fit(pts, Number(target));
    const next = c === null ? null : clampRaw(BigInt(Math.ceil(c * 1.003)), held);
    if (next === null || next === guess || (best && next >= best.raw)) { if (best) break; guess = clampRaw(guess + guess / 50n + 1n, held); } else guess = next;
  }
  if (!best) return { feasible: true, raw: held, net: fullNet, quotes: used, explanation: 'No smaller size reached the target within the quote budget: the whole position would have to be sold' };
  return { feasible: true, raw: best.raw, net: best.net, quotes: used, explanation: `Selling ${(Number(best.raw) / Number(held) * 100).toFixed(1)}% returns ${(Number(best.net) / 1e9).toFixed(4)} SOL net` };
}
const clampRaw = (x: bigint, held: bigint) => (x > held ? held : x < 1n ? 1n : x);
/** Curve through the two points closest to the target. */
function fit(p: { inRaw: number; out: number }[], target: number): number | null {
  const s = [...p].sort((a, b) => Math.abs(a.out - target) - Math.abs(b.out - target)).slice(0, 2).sort((a, b) => a.inRaw - b.inRaw);
  if (s.length < 2 || s[0]!.inRaw === s[1]!.inRaw || s[0]!.out <= 0) return null;
  const y1 = s[0]!.inRaw / s[0]!.out; const y2 = s[1]!.inRaw / s[1]!.out;
  const slope = Math.max(0, (y2 - y1) / (s[1]!.inRaw - s[0]!.inRaw)); const icpt = y1 - slope * s[0]!.inRaw;
  if (icpt <= 0) return null;
  const c: Curve = { a: 1 / icpt, b: slope / icpt };
  return curveIn(c, target);
}
export type { Settings };
