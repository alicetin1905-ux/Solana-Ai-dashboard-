import type { Exitability, LadderPoint } from '../../../shared/types.ts';
import { clamp, toSol } from '../core/util.ts';

/**
 * Selling into one pool follows out(q) = a*q / (1 + b*q). Quotes give points on that curve, which lets us estimate other sizes.
 * Interpolated values are always labelled as such and are never used to fill the main account.
 */
export interface Curve { a: number; b: number }
export function fitCurve(p: { inRaw: number; out: number; impact?: number | null }[]): Curve | null {
  const pts = p.filter((x) => x.inRaw > 0 && x.out > 0).sort((x, y) => x.inRaw - y.inRaw);
  if (!pts.length) return null;
  const last = pts.at(-1)!; const first = pts[0]!;
  if (pts.length > 1 && last.inRaw > first.inRaw * 1.05) {
    // q/out = 1/a + (b/a) q is a straight line
    const y1 = first.inRaw / first.out; const y2 = last.inRaw / last.out;
    const slope = Math.max(0, (y2 - y1) / (last.inRaw - first.inRaw));
    const icpt = y2 - slope * last.inRaw;
    if (icpt > 0) return { a: 1 / icpt, b: slope / icpt };
  }
  const imp = clamp(last.impact ?? 0, 0, 0.95);
  const b = imp / (1 - imp) / last.inRaw;
  return { a: (last.out / last.inRaw) * (1 + b * last.inRaw), b };
}
export const curveOut = (c: Curve, q: number) => (c.a * q) / (1 + c.b * q);
/** Quantity needed to receive `out`, or null if the pool can never pay that much. */
export const curveIn = (c: Curve, out: number) => (c.a - c.b * out <= 0 ? null : out / (c.a - c.b * out));

export const LADDER_SIZES = [0.1, 0.5, 1, 2, 5] as const;

/**
 * Sizes and losses are measured against the higher of the displayed price and the curve's own marginal price.
 * The displayed price can lag the pool; measuring against a stale low price would hide the cost of selling.
 */
export function buildLadder(displayedSolPerRaw: number | null, curve: Curve | null, quoted: { inRaw: bigint; outLamports: bigint; impact: number | null }[], fullRaw?: bigint): LadderPoint[] {
  if (!curve || !displayedSolPerRaw || displayedSolPerRaw <= 0) return [];
  const spotSolPerRaw = Math.max(displayedSolPerRaw, curve.a);
  const mk = (raw: number, sizeSol: number, isFull = false): LadderPoint => {
    const hit = quoted.find((q) => Math.abs(Number(q.inRaw) / raw - 1) < 0.02);
    const out = hit ? toSol(hit.outLamports) * (raw / Number(hit.inRaw)) : curveOut(curve, raw);
    const loss = (1 - out / (raw * spotSolPerRaw)) * 100;
    return { sizeSol, ...(isFull ? { isFullPosition: true } : {}), tokensRaw: Math.round(raw).toString(), outSol: out, impactPct: (1 - 1 / (1 + curve.b * raw)) * 100, lossPct: Math.max(0, loss), basis: hit ? 'quote' : 'interpolated' };
  };
  const pts = LADDER_SIZES.map((s) => mk(s / spotSolPerRaw, s));
  if (fullRaw && fullRaw > 0n) pts.push(mk(Number(fullRaw), Number(fullRaw) * spotSolPerRaw, true));
  return pts;
}

/** Liquidity Survival Score, 0-100. */
export function exitScore(i: { ladder: LadderPoint[]; roundTripLossPct: number | null; sellRoute: boolean | null; liquidityUsd: number | null; liquidityChange30mPct: number | null; lpLockedPct: number | null; quoteAgeMs: number }): { score: number; notes: string[] } {
  const notes: string[] = [];
  if (i.sellRoute === false) return { score: 0, notes: ['No sell route'] };
  if (i.sellRoute === null || !i.ladder.length) return { score: 0, notes: ['No sell quote available: treated as not exitable'] };
  let score = 100;
  const one = i.ladder.find((p) => p.sizeSol === 1); const five = i.ladder.find((p) => p.sizeSol === 5);
  if (one?.lossPct) { score -= clamp(one.lossPct * 2, 0, 50); notes.push(`Selling 1 SOL worth costs ${one.lossPct.toFixed(1)}% (${one.basis})`); }
  if (five?.lossPct) { score -= clamp(five.lossPct * 0.7, 0, 25); notes.push(`Selling 5 SOL worth costs ${five.lossPct.toFixed(1)}% (${five.basis})`); }
  if ((i.roundTripLossPct ?? 0) > 8) score -= clamp((i.roundTripLossPct! - 8) * 1.5, 0, 25);
  if (i.liquidityUsd !== null && i.liquidityUsd < 20_000) { score -= clamp((20_000 - i.liquidityUsd) / 1000, 0, 20); notes.push('Thin pool'); }
  if ((i.liquidityChange30mPct ?? 0) < -10) { score -= clamp(-i.liquidityChange30mPct!, 0, 40); notes.push(`Liquidity changed ${i.liquidityChange30mPct!.toFixed(0)}% in 30 minutes`); }
  if (i.lpLockedPct !== null && i.lpLockedPct < 50) { score -= 15; notes.push('Liquidity can be withdrawn'); }
  if (i.lpLockedPct === null) { score -= 5; notes.push('Liquidity lock unknown'); }
  if (i.quoteAgeMs > 120_000) { score -= 15; notes.push('Quote is old'); }
  return { score: Math.round(clamp(score, 0, 100)), notes };
}
export type { Exitability };
