import { Source } from '../core/http.ts';
import { PRIORITY } from '../core/limiter.ts';
import { isAddress, SOL_MINT } from '../core/util.ts';
import type { PoolRef } from './geckoterminal.ts';

/** First-party pool listings from the DEXes themselves. Undocumented limits, so kept at a very low rate. */
export const meteora = new Source('meteora', 10, false);
export const raydium = new Source('raydium', 10, false);
export const orca = new Source('orca', 10, false);

interface MeteoraPool { address: string; name: string; created_at: number; tvl: number; token_x: { address: string; symbol: string }; token_y: { address: string; symbol: string } }
async function meteoraList(host: string, dex: string): Promise<PoolRef[]> {
  const r = await meteora.json<{ data: MeteoraPool[] }>(`https://${host}/pools?page_size=50&sort_by=pool_created_at:desc`, { priority: PRIORITY.discovery });
  return r.data.flatMap((p) => {
    const token = p.token_x.address === SOL_MINT ? p.token_y : p.token_y.address === SOL_MINT ? p.token_x : null;
    return token && isAddress(token.address) && p.tvl > 500 ? [{ mint: token.address, pool: p.address, dex, symbol: token.symbol, createdAt: p.created_at }] : [];
  });
}
export const meteoraNew = async () => [...await meteoraList('damm-v2.datapi.meteora.ag', 'meteora'), ...await meteoraList('dlmm.datapi.meteora.ag', 'meteora')];

export async function raydiumActive(): Promise<PoolRef[]> {
  const r = await raydium.json<{ data: { data: { id: string; type: string; openTime: string; mintA: { address: string; symbol: string }; mintB: { address: string; symbol: string } }[] } }>(
    'https://api-v3.raydium.io/pools/info/list?poolType=standard&poolSortField=volume24h&sortType=desc&pageSize=50&page=1', { priority: PRIORITY.discovery });
  return r.data.data.flatMap((p) => {
    const t = p.mintA.address === SOL_MINT ? p.mintB : p.mintB.address === SOL_MINT ? p.mintA : null;
    return t ? [{ mint: t.address, pool: p.id, dex: 'raydium', symbol: t.symbol, createdAt: Number(p.openTime) * 1000 }] : [];
  });
}

export async function orcaActive(): Promise<PoolRef[]> {
  const r = await orca.json<{ data: { address: string; tokenMintA: string; tokenMintB: string; tokenA?: { symbol: string }; tokenB?: { symbol: string } }[] }>(
    'https://api.orca.so/v2/solana/pools?size=50&sortBy=volume24h&sortDirection=desc', { priority: PRIORITY.discovery });
  return r.data.flatMap((p) => {
    const a = p.tokenMintA === SOL_MINT;
    if (!a && p.tokenMintB !== SOL_MINT) return [];
    return [{ mint: a ? p.tokenMintB : p.tokenMintA, pool: p.address, dex: 'orca', symbol: (a ? p.tokenB : p.tokenA)?.symbol ?? '', createdAt: 0 }];
  });
}
