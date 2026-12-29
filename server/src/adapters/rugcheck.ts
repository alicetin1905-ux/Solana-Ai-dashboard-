import { env } from '../config/env.ts';
import { HttpError, Source } from '../core/http.ts';
import { PRIORITY } from '../core/limiter.ts';

/** RugCheck: third-party security report. Everything it says is stored as "reported", not "verified". */
export const rugcheck = new Source('rugcheck', env.rugcheckRpm, true);
const BASE = 'https://api.rugcheck.xyz/v1';

export interface RugHolder { address: string; owner: string; pct: number; insider: boolean }
export interface RugMarket {
  pubkey: string; marketType: string; mintA: string; mintB: string; liquidityA: string; liquidityB: string;
  lp?: { lpLockedPct?: number; lpUnlocked?: number; quoteUSD?: number; baseUSD?: number; lpLockedUSD?: number; holders?: { owner: string; pct: number }[] | null };
}
export interface RugReport {
  mint: string; tokenProgram: string; creator: string | null; creatorBalance: number | null;
  token: { mintAuthority: string | null; freezeAuthority: string | null; supply: number; decimals: number } | null;
  token_extensions: Record<string, unknown> | null;
  tokenMeta: { mutable: boolean; updateAuthority: string; uri?: string } | null;
  topHolders: RugHolder[] | null; risks: { name: string; level: string; value: string; description: string; score: number }[] | null;
  score: number; score_normalised: number; markets: RugMarket[] | null; totalHolders: number; totalMarketLiquidity: number; totalLPProviders: number;
  rugged: boolean; knownAccounts: Record<string, { name: string; type: string }> | null;
  creatorTokens: { mint: string; marketCap: number; createdAt: string }[] | null;
  graphInsidersDetected: number; insiderNetworks: { id: string; size: number; type: string; tokenAmount: number; currentHolding: number; activeAccounts: number }[] | null;
  transferFee: { pct: number; authority: string } | null; detectedAt: string | null;
}

/** null = RugCheck has no report for this mint (yet). */
export async function rugReport(mint: string): Promise<RugReport | null> {
  try {
    return await rugcheck.json<RugReport>(`${BASE}/tokens/${mint}/report`, { priority: PRIORITY.security, maxWaitMs: 60_000 });
  } catch (e) {
    if (e instanceof HttpError && (e.status === 404 || e.status === 400)) return null;
    throw e;
  }
}
export const rugTrending = async () => (await rugcheck.json<{ mint: string }[] | null>(`${BASE}/stats/trending`, { priority: PRIORITY.discovery })) ?? [];
