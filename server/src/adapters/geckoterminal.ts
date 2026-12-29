import { env } from '../config/env.ts';
import { Source } from '../core/http.ts';
import { PRIORITY } from '../core/limiter.ts';
import { isAddress, numOrNull } from '../core/util.ts';

/** GeckoTerminal: new pools, per-wallet trades, minute candles. Keyless is ~5 calls/min and dynamic. Attribution required. */
export const gecko = new Source('geckoterminal', env.geckoRpm, false);
const BASE = 'https://api.geckoterminal.com/api/v2/networks/solana';

interface GtPool { attributes: { address: string; name: string; pool_created_at: string }; relationships: { base_token: { data: { id: string } }; dex: { data: { id: string } } } }
export interface PoolRef { mint: string; pool: string; dex: string; symbol: string; createdAt: number }

async function pools(path: string): Promise<PoolRef[]> {
  const r = await gecko.json<{ data: GtPool[] }>(`${BASE}/${path}`, { priority: PRIORITY.discovery, maxWaitMs: 90_000 });
  return r.data.map((p) => ({
    mint: p.relationships.base_token.data.id.replace(/^solana_/, ''), pool: p.attributes.address, dex: p.relationships.dex.data.id,
    symbol: p.attributes.name.split(' / ')[0] ?? '', createdAt: Date.parse(p.attributes.pool_created_at),
  })).filter((p) => isAddress(p.mint));
}
export const gtNewPools = () => pools('new_pools');
export const gtTrending = () => pools('trending_pools?duration=5m');

export interface PoolTrade { tx: string; wallet: string; side: 'buy' | 'sell'; tokens: number; sol: number | null; usd: number | null; priceUsd: number | null; ts: number; slot: number }
interface GtTrade { attributes: { block_number: number; block_timestamp: string; tx_hash: string; tx_from_address: string; kind: 'buy' | 'sell'; from_token_address: string; to_token_address: string; from_token_amount: string; to_token_amount: string; price_from_in_usd: string; price_to_in_usd: string; volume_in_usd: string } }

/** Latest 300 trades (24 h max) with the signing wallet. */
export async function gtTrades(pool: string, mint: string, solMint: string, priority: number = PRIORITY.discovery): Promise<PoolTrade[]> {
  const r = await gecko.json<{ data: GtTrade[] }>(`${BASE}/pools/${pool}/trades`, { priority, maxWaitMs: 90_000 });
  const out: PoolTrade[] = [];
  for (const { attributes: a } of r.data) {
    const isBuy = a.to_token_address === mint;
    if (!isBuy && a.from_token_address !== mint) continue;
    const other = isBuy ? a.from_token_address : a.to_token_address;
    const tokens = numOrNull(isBuy ? a.to_token_amount : a.from_token_amount);
    if (tokens === null || tokens <= 0) continue;
    out.push({
      tx: a.tx_hash, wallet: a.tx_from_address, side: isBuy ? 'buy' : 'sell', tokens,
      sol: other === solMint ? numOrNull(isBuy ? a.from_token_amount : a.to_token_amount) : null,
      usd: numOrNull(a.volume_in_usd), priceUsd: numOrNull(isBuy ? a.price_to_in_usd : a.price_from_in_usd), ts: Date.parse(a.block_timestamp), slot: a.block_number,
    });
  }
  return out;
}

export interface Candle { ts: number; o: number; h: number; l: number; c: number; v: number }
/** Up to 1000 one-minute candles, oldest first. Prices in USD, volume in USD. */
export async function gtCandles(pool: string, opts: { before?: number; limit?: number; unit?: 'minute' | 'hour'; aggregate?: number; maxWaitMs?: number } = {}): Promise<Candle[]> {
  const q = new URLSearchParams({ aggregate: String(opts.aggregate ?? 1), limit: String(opts.limit ?? 1000), currency: 'usd' });
  if (opts.before) q.set('before_timestamp', String(Math.floor(opts.before / 1000)));
  const r = await gecko.json<{ data: { attributes: { ohlcv_list: number[][] } } }>(`${BASE}/pools/${pool}/ohlcv/${opts.unit ?? 'minute'}?${q}`, { priority: PRIORITY.enrich, maxWaitMs: opts.maxWaitMs ?? 90_000 });
  return r.data.attributes.ohlcv_list.map(([ts, o, h, l, c, v]) => ({ ts: ts! * 1000, o: o!, h: h!, l: l!, c: c!, v: v! })).reverse();
}
