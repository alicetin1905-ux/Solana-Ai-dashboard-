import { env } from '../config/env.ts';
import { HttpError, Source } from '../core/http.ts';
import { PRIORITY } from '../core/limiter.ts';
import { numOrNull, SOL_MINT } from '../core/util.ts';

/**
 * Jupiter: token metadata + stats (Tokens v2) and executable-route pricing.
 * Docs: https://developers.jup.ag/docs . Keyless = 0.5 req/s shared by all endpoints.
 * GET /swap/v2/order without `taker` returns a quote and no transaction, so this adapter cannot trade.
 */
export const jupiter = new Source('jupiter', env.jupiterRpm, true);
const BASE = 'https://api.jup.ag';
const headers: Record<string, string> = env.jupiterKey ? { 'x-api-key': env.jupiterKey } : {};

export interface JupStats { priceChange?: number; holderChange?: number; liquidityChange?: number; volumeChange?: number; buyVolume?: number; sellVolume?: number; numBuys?: number; numSells?: number; numTraders?: number; numNetBuyers?: number; numOrganicBuyers?: number }
export interface JupToken {
  id: string; name: string; symbol: string; icon?: string; decimals: number; dev?: string; tokenProgram?: string; launchpad?: string;
  mintAuthority?: string; freezeAuthority?: string; holderCount?: number; fdv?: number; mcap?: number; usdPrice?: number; liquidity?: number;
  stats5m?: JupStats; stats1h?: JupStats; stats24h?: JupStats; firstPool?: { id: string; createdAt: string };
  audit?: { mintAuthorityDisabled?: boolean; freezeAuthorityDisabled?: boolean; topHoldersPercentage?: number; devBalancePercentage?: number; devMigrations?: number; devMints?: number };
  organicScore?: number; tags?: string[]; createdAt?: string; graduatedAt?: string; graduatedPool?: string; twitter?: string; website?: string; telegram?: string;
}

export interface Quote {
  inputMint: string; outputMint: string; inRaw: bigint; outRaw: bigint; minOutRaw: bigint;
  /** Fraction, 0.01 = 1 %. */
  impact: number | null;
  route: { pool: string; dex: string }[];
  at: number;
  /** Quote without a taker wallet: priced on live pool state but not a signed, landed transaction. */
  indicative: true;
}

const get = <T>(path: string, priority: number, maxWaitMs?: number) => jupiter.json<T>(BASE + path, { priority, maxWaitMs, headers });

export const jupRecent = () => get<JupToken[]>('/tokens/v2/recent', PRIORITY.discovery);
export const jupTop = (kind: 'toptrending' | 'toptraded' | 'toporganicscore', interval: '5m' | '1h' | '6h') =>
  get<JupToken[]>(`/tokens/v2/${kind}/${interval}?limit=50`, PRIORITY.discovery);
/** Up to 100 mints per call. */
export const jupTokens = (mints: string[], priority: number = PRIORITY.enrich) => get<JupToken[]>(`/tokens/v2/search?query=${mints.join(',')}`, priority);

export async function solPriceUsd(): Promise<number | null> {
  const r = await get<Record<string, { usdPrice?: number }>>(`/price/v3?ids=${SOL_MINT}`, PRIORITY.mark);
  return numOrNull(r[SOL_MINT]?.usdPrice);
}

interface OrderResponse { inAmount: string; outAmount: string; otherAmountThreshold: string; priceImpactPct?: string; priceImpact?: number; routePlan?: { swapInfo?: { ammKey?: string; label?: string } }[]; errorCode?: number; errorMessage?: string; error?: string }

/** Returns null when Jupiter answers that no route exists. Throws when Jupiter could not be asked. */
export async function quote(inputMint: string, outputMint: string, amountRaw: bigint, slippageBps: number, priority: number, maxWaitMs = 20_000): Promise<Quote | null> {
  if (amountRaw <= 0n) return null;
  try {
    const r = await get<OrderResponse>(`/swap/v2/order?inputMint=${inputMint}&outputMint=${outputMint}&amount=${amountRaw}&slippageBps=${slippageBps}`, priority, maxWaitMs);
    if (!r.outAmount || BigInt(r.outAmount) <= 0n) return null;
    const impact = numOrNull(r.priceImpactPct);
    return {
      inputMint, outputMint, inRaw: BigInt(r.inAmount), outRaw: BigInt(r.outAmount), minOutRaw: BigInt(r.otherAmountThreshold ?? r.outAmount),
      impact: impact === null ? null : Math.abs(impact),
      route: (r.routePlan ?? []).map((x) => ({ pool: x.swapInfo?.ammKey ?? '', dex: x.swapInfo?.label ?? '' })), at: Date.now(), indicative: true,
    };
  } catch (e) {
    if (e instanceof HttpError && e.status >= 400 && e.status < 500 && ![401, 403, 408, 429].includes(e.status)) return null;
    throw e;
  }
}
