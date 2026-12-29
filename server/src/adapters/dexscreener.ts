import { env } from '../config/env.ts';
import { Source } from '../core/http.ts';
import { PRIORITY } from '../core/limiter.ts';

/** DexScreener: main market feed. 300 req/min on pair endpoints, 60 req/min on profile/boost lists. Up to 30 mints per call. */
export const dexscreener = new Source('dexscreener', env.dexscreenerRpm, true);
const BASE = 'https://api.dexscreener.com';

export interface DexPair {
  chainId: string; dexId: string; pairAddress: string; labels?: string[];
  baseToken: { address: string; name: string; symbol: string }; quoteToken: { address: string; symbol: string };
  priceNative?: string; priceUsd?: string; txns?: Record<string, { buys: number; sells: number }>; volume?: Record<string, number>;
  priceChange?: Record<string, number>; liquidity?: { usd?: number; base?: number; quote?: number }; fdv?: number; marketCap?: number; pairCreatedAt?: number;
  info?: { imageUrl?: string; websites?: { url: string }[]; socials?: { url: string; type?: string }[] };
}
interface Listing { chainId: string; tokenAddress: string }

export const dexPairs = (mints: string[], priority: number = PRIORITY.enrich) => dexscreener.json<DexPair[]>(`${BASE}/tokens/v1/solana/${mints.join(',')}`, { priority });

export async function dexListings(kind: 'token-profiles' | 'token-boosts'): Promise<string[]> {
  const r = await dexscreener.json<Listing[]>(`${BASE}/${kind}/latest/v1`, { priority: PRIORITY.discovery });
  return r.filter((x) => x.chainId === 'solana').map((x) => x.tokenAddress);
}

/** Deepest pool per mint. Pools without a reported liquidity (bonding curves) rank last. */
export function bestPairs(pairs: DexPair[]): Map<string, DexPair> {
  const best = new Map<string, DexPair>();
  for (const p of pairs) {
    if (p.chainId !== 'solana') continue;
    const cur = best.get(p.baseToken.address);
    if (!cur || (p.liquidity?.usd ?? -1) > (cur.liquidity?.usd ?? -1)) best.set(p.baseToken.address, p);
  }
  return best;
}
