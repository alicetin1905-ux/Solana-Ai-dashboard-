import { clamp, mean, median } from '../core/util.ts';

export type WalletClass = 'EARLY_LAUNCH_SPECIALIST' | 'MOMENTUM_TRADER' | 'BREAKOUT_TRADER' | 'SWING_TRADER' | 'HIGH_RISK_GAMBLER' | 'POTENTIAL_INSIDER' | 'CONSISTENTLY_PROFITABLE' | 'UNVERIFIED';
export interface WTrade { mint: string; side: 'buy' | 'sell'; usd: number; tokens: number; ts: number; tokenAgeMs: number | null; atHigh: boolean }
export interface WalletStats {
  tokens: number; closed: number; wins: number; winRate: number | null; realizedUsd: number; avgWinUsd: number; avgLossUsd: number; medianReturnPct: number | null;
  profitFactor: number | null; maxDrawdownUsd: number; avgHoldMs: number | null; medianEntryAgeMs: number | null; tradesPerDay: number; concentration: number; avgBuyUsd: number; rugExposure: number | null; breakoutShare: number;
}

/**
 * Realised results from trades we observed ourselves. A token counts as closed only when at least 70 % of the tokens we saw
 * bought were also seen sold, so sells of a position whose buys we missed never look like pure profit. Tokens still held after
 * the pool was rugged are closed at zero: leaving them out would hide exactly the losses that matter.
 */
export function walletStats(trades: WTrade[], ruggedMints: Set<string> = new Set()): WalletStats {
  const by = new Map<string, WTrade[]>();
  for (const t of [...trades].sort((a, b) => a.ts - b.ts)) by.set(t.mint, [...(by.get(t.mint) ?? []), t]);
  const results: { pnl: number; ret: number; hold: number; end: number; cost: number }[] = [];
  const entryAges: number[] = [];
  for (const [mint, list] of by) {
    let bought = 0; let cost = 0; let sold = 0; let proceeds = 0; let first = 0; let last = 0;
    for (const t of list) {
      if (t.side === 'buy') { if (!bought) { first = t.ts; if (t.tokenAgeMs !== null) entryAges.push(t.tokenAgeMs); } bought += t.tokens; cost += t.usd; }
      else if (bought > sold) { const q = Math.min(t.tokens, bought - sold); sold += q; proceeds += t.usd * (q / t.tokens); last = t.ts; }
    }
    if (bought > 0 && sold / bought >= 0.7) { const c = cost * (sold / bought); results.push({ pnl: proceeds - c, ret: (proceeds / c - 1) * 100, hold: last - first, end: last, cost: c }); }
    else if (bought > 0 && ruggedMints.has(mint)) results.push({ pnl: proceeds - cost, ret: (proceeds / cost - 1) * 100, hold: list.at(-1)!.ts - first, end: list.at(-1)!.ts, cost });
  }
  results.sort((a, b) => a.end - b.end);
  let cum = 0; let peak = 0; let dd = 0;
  for (const r of results) { cum += r.pnl; peak = Math.max(peak, cum); dd = Math.max(dd, peak - cum); }
  const wins = results.filter((r) => r.pnl > 0); const losses = results.filter((r) => r.pnl <= 0);
  const buys = trades.filter((t) => t.side === 'buy'); const spent = buys.reduce((a, t) => a + t.usd, 0);
  const perMint = new Map<string, number>(); for (const t of buys) perMint.set(t.mint, (perMint.get(t.mint) ?? 0) + t.usd);
  const span = trades.length ? Math.max(3_600_000, Math.max(...trades.map((t) => t.ts)) - Math.min(...trades.map((t) => t.ts))) : 1;
  const lossSum = Math.abs(losses.reduce((a, r) => a + r.pnl, 0));
  return {
    tokens: by.size, closed: results.length, wins: wins.length, winRate: results.length ? wins.length / results.length : null, realizedUsd: cum,
    avgWinUsd: mean(wins.map((r) => r.pnl)), avgLossUsd: mean(losses.map((r) => r.pnl)), medianReturnPct: results.length ? median(results.map((r) => r.ret)) : null,
    profitFactor: lossSum > 0 ? wins.reduce((a, r) => a + r.pnl, 0) / lossSum : null, maxDrawdownUsd: dd, avgHoldMs: results.length ? mean(results.map((r) => r.hold)) : null,
    medianEntryAgeMs: entryAges.length ? median(entryAges) : null, tradesPerDay: trades.length / (span / 86_400_000), concentration: spent > 0 ? Math.max(...perMint.values()) / spent : 0,
    avgBuyUsd: buys.length ? spent / buys.length : 0, rugExposure: by.size ? [...by.keys()].filter((m) => ruggedMints.has(m)).length / by.size : null, breakoutShare: buys.length ? buys.filter((t) => t.atHigh).length / buys.length : 0,
  };
}

/** Lower bound of the 90 % Wilson interval: small samples are pulled towards zero. */
export function wilsonLower(wins: number, n: number, z = 1.645): number {
  if (!n) return 0;
  const p = wins / n;
  return Math.max(0, (p + z * z / (2 * n) - z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / (1 + z * z / n));
}

export function classifyWallet(s: WalletStats, insiderLinked: boolean): { classification: WalletClass; score: number | null } {
  if (insiderLinked) return { classification: 'POTENTIAL_INSIDER', score: null };
  if (s.closed < 5) return { classification: 'UNVERIFIED', score: null };
  const pf = s.profitFactor ?? (s.realizedUsd > 0 ? 5 : 0);
  const score = Math.round(clamp(wilsonLower(s.wins, s.closed) * 60 + clamp((pf - 1) / 2, 0, 1) * 20 + clamp(s.closed / 30, 0, 1) * 20 - (s.rugExposure ?? 0) * 30, 0, 100));
  let classification: WalletClass;
  if (s.closed >= 10 && s.realizedUsd > 0 && s.winRate! >= 0.5 && pf >= 1.5 && s.medianReturnPct! > 0 && s.concentration < 0.5) classification = 'CONSISTENTLY_PROFITABLE';
  else if ((s.rugExposure ?? 0) > 0.4 || (s.realizedUsd < 0 && s.winRate! < 0.3)) classification = 'HIGH_RISK_GAMBLER';
  else if (s.medianEntryAgeMs !== null && s.medianEntryAgeMs < 10 * 60_000) classification = 'EARLY_LAUNCH_SPECIALIST';
  else if ((s.avgHoldMs ?? 0) > 6 * 3_600_000) classification = 'SWING_TRADER';
  else classification = s.breakoutShare >= 0.5 ? 'BREAKOUT_TRADER' : 'MOMENTUM_TRADER';
  return { classification, score };
}
/** Only these count as "smart money" for signals. Bots trading a few dollars can show a perfect record that means nothing, so size matters too. */
export const isProven = (c: string, score: number | null, s: Pick<WalletStats, 'realizedUsd' | 'avgBuyUsd'>) =>
  s.realizedUsd >= 250 && s.avgBuyUsd >= 50 && (c === 'CONSISTENTLY_PROFITABLE' || (score !== null && score >= 55 && c !== 'HIGH_RISK_GAMBLER' && c !== 'POTENTIAL_INSIDER'));
