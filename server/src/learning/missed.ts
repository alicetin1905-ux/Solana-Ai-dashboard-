import { bestPairs, dexPairs } from '../adapters/dexscreener.ts';
import { PRIORITY } from '../core/limiter.ts';
import { chunk, numOrNull } from '../core/util.ts';
import type { Db } from '../db/client.ts';

const DAY = 86_400_000;
/** A displayed "peak" above this is nearly always a wrong price, for example of an almost empty pool. It is shown as unknown, not counted. */
export const MAX_PEAK = 100;
/** Highest price after the rejection as a multiple, for a query with `rejections r`. */
export const PEAK = `case when r.max_price_usd <= ${MAX_PEAK} * r.price_usd then r.max_price_usd / nullif(r.price_usd, 0) end`;
/** After a pool is emptied the displayed price is meaningless: often far higher than the last real one. Null means a bonding curve. */
export const isPriceUsable = (liquidityUsd: number | null) => liquidityUsd === null || liquidityUsd >= 1000;
/** Outcome of a rejected token after a day. Prices are displayed prices, not what a sale would have paid. */
export function classifyOutcome(r: { price: number | null; max: number | null; last: number | null; liquidity: number | null; liquidityAtRejection: number | null }): string {
  if (!r.price || !r.max || r.max > MAX_PEAK * r.price) return 'NO_DATA';
  const drained = r.liquidity !== null && r.liquidity < 1000 && (r.liquidityAtRejection ?? 0) > 5000; const peak = r.max / r.price; const now = (r.last ?? 0) / r.price;
  if (drained || now < 0.1) return peak >= 3 ? 'RAN_THEN_COLLAPSED' : 'COLLAPSED';
  return peak >= 5 ? 'MAJOR_RUNNER' : peak >= 2 ? 'RUNNER' : now < 0.5 ? 'DECLINED' : 'FLAT';
}

export async function trackRejections(db: Db) {
  const now = Date.now();
  const mints = (await db.query('select mint, min(last_checked_at) l from rejections where done = false group by mint order by l limit 120')).map((r) => r.mint as string);
  // A peak counts once two checks in a row reach it, so a single wrong price is not recorded as a missed runner.
  for (const part of chunk(mints, 30)) {
    const best = bestPairs(await dexPairs(part, PRIORITY.discovery));
    for (const m of part) { const p = best.get(m); const usd = isPriceUsable(numOrNull(p?.liquidity?.usd)) ? numOrNull(p?.priceUsd) : null; await db.query(`update rejections set last_checked_at = $2::bigint, last_price_usd = coalesce($3::float8, last_price_usd), last_liquidity_usd = coalesce($4::float8, last_liquidity_usd), max_at = case when least($3::float8, last_price_usd) > coalesce(max_price_usd, 0) and $3::float8 is not null then $2::bigint else max_at end, max_price_usd = case when $3::float8 is null then max_price_usd else greatest(max_price_usd, least($3::float8, last_price_usd)) end, min_price_usd = least(min_price_usd, $3::float8) where mint = $1 and done = false`, [m, now, usd, numOrNull(p?.liquidity?.usd)]); }
  }
  for (const r of await db.query('select id, price_usd, max_price_usd, last_price_usd, last_liquidity_usd, liquidity_usd from rejections where done = false and ts < $1', [now - DAY]))
    await db.query('update rejections set done = true, outcome = $2 where id = $1', [r.id, classifyOutcome({ price: r.price_usd, max: r.max_price_usd, last: r.last_price_usd, liquidity: r.last_liquidity_usd, liquidityAtRejection: r.liquidity_usd })]);
  return mints.length;
}

/** Per filter: how often it stopped losers and how often it stopped runners. Uses finished observations only. */
export async function filterEffectiveness(db: Db) {
  return db.query(`select reason_code, stage, count(*)::int total, count(*) filter (where done)::int finished, count(*) filter (where outcome in ('COLLAPSED','RAN_THEN_COLLAPSED'))::int collapsed, count(*) filter (where outcome in ('RUNNER','MAJOR_RUNNER') and ${PEAK} is not null)::int ran,
    percentile_cont(0.5) within group (order by ${PEAK}) median_peak, max(${PEAK}) best_peak, count(*) filter (where later_eligible_at is not null)::int later_eligible from rejections r group by reason_code, stage order by total desc`);
}
