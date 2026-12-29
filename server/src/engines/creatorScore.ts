import type { CreatorProfile } from '../../../shared/types.ts';
import { clamp, fmt } from '../core/util.ts';

export interface CreatorInput {
  wallet: string; now: number; launches: number | null; migrations: number | null;
  tokens: { mint: string; marketCap: number | null; createdAt: number | null }[];
  rugHistoryReported: boolean | null; balancePct: number | null; soldObserved: boolean | null; fundingSource: string | null; insiderPct: number | null;
}

/** Score 0-100 (higher = less adverse history). Null when there is nothing to base a score on. */
export function scoreCreator(i: CreatorInput): CreatorProfile {
  const evidence: string[] = []; const missing: string[] = [];
  let score = 70; let informative = 0;
  if (i.launches === null) missing.push('launch count');
  else {
    informative++;
    const rate = i.migrations === null || i.launches === 0 ? null : i.migrations / i.launches;
    evidence.push(`${fmt(i.launches, 0)} launch(es)${i.migrations === null ? '' : `, ${fmt(i.migrations, 0)} migrated`}`);
    if (i.launches > 500) score -= 40; else if (i.launches > 50) score -= 28; else if (i.launches > 10) score -= 12; else if (i.launches <= 2) score += 5;
    if (rate !== null && i.launches >= 5) score += rate > 0.3 ? 15 : rate < 0.02 ? -12 : 0;
  }
  // A launch older than a day that still carries value counts as surviving.
  const aged = i.tokens.filter((t) => t.createdAt !== null && t.marketCap !== null && i.now - t.createdAt > 86_400_000);
  const survivalRate = aged.length >= 3 ? aged.filter((t) => t.marketCap! > 20_000).length / aged.length : null;
  if (survivalRate === null) missing.push('survival rate (needs 3 launches older than a day)');
  else { informative++; evidence.push(`${fmt(survivalRate * 100, 0)}% of ${aged.length} older launches still above $20k`); score += survivalRate > 0.3 ? 10 : survivalRate === 0 ? -15 : 0; }
  if (i.rugHistoryReported === null) missing.push('reported rug history');
  else { informative++; if (i.rugHistoryReported) { evidence.push('RugCheck reports previous rugged tokens'); score -= 40; } }
  if (i.balancePct === null) missing.push('current balance'); else if (i.balancePct > 10) { evidence.push(`still holds ${fmt(i.balancePct)}%`); score -= 15; }
  if (i.soldObserved) { evidence.push('has sold this token'); score -= 8; }
  if (i.insiderPct !== null && i.insiderPct > 20) { evidence.push(`linked clusters hold ${fmt(i.insiderPct)}%`); score -= 12; }
  if (i.fundingSource === null) missing.push('funding source');
  return {
    wallet: i.wallet, ts: i.now, launches: i.launches, migrations: i.migrations, knownTokens: i.tokens.slice(0, 50), rugHistoryReported: i.rugHistoryReported,
    survivalRate, balancePct: i.balancePct, sold: i.soldObserved, fundingSource: i.fundingSource, score: informative ? Math.round(clamp(score, 0, 100)) : null, evidence, missing,
    limited: survivalRate === null && (i.launches === null || i.launches <= 2) && score >= 70,
  };
}
