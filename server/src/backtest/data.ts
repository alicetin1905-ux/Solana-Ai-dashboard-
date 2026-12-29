import type { Frame, SecurityReport } from '../../../shared/types.ts';
import { type Candle, gtCandles } from '../adapters/geckoterminal.ts';
import { errMsg } from '../core/util.ts';
import type { Db } from '../db/client.ts';
import { rowToFrame } from '../engines/universe.ts';
import type { Series } from './engine.ts';

/** Every token we recorded in the window, dead and rugged ones included, exactly as seen at the time. */
export async function recordedSeries(db: Db, from: number, to: number, maxTokens = 400): Promise<Series[]> {
  // Selection uses only activity in the first frames after discovery, not anything that happened later.
  const toks = await db.query(`select t.mint, t.symbol, t.dex, t.creator, t.created_at, t.pool_created_at from tokens t join (select mint, count(*) n, min(ts) t0 from snapshots where ts between $1 and $2 group by mint having count(*) >= 6) s on s.mint = t.mint order by s.t0 limit $3`, [from, to, maxTokens]);
  const out: Series[] = [];
  for (const t of toks) {
    const frames = (await db.query('select * from snapshots where mint = $1 and ts between $2 and $3 order by ts', [t.mint, from, to])).map(rowToFrame);
    const security = (await db.query('select report from security_reports where mint = $1 and ts <= $2 order by ts', [t.mint, to])).map((r) => r.report as SecurityReport);
    out.push({ mint: t.mint, symbol: t.symbol, dex: t.dex, creator: t.creator, createdAt: t.created_at, poolCreatedAt: t.pool_created_at, frames, security });
  }
  return out;
}

const EMPTY: Omit<Frame, 'ts' | 'priceUsd'> = { priceSol: null, liquidityUsd: null, mcapUsd: null, fdvUsd: null, vol5m: null, vol1h: null, vol24h: null, buys5m: null, sells5m: null, buys1h: null, sells1h: null, change5m: null, change1h: null, change24h: null, holders: null, traders5m: null, netBuyers5m: null, organicScore: null, source: 'geckoterminal-ohlcv' };
/** A candle is only known once it has closed, so its frame is stamped at the end of the minute. */
export function candlesToFrames(cs: Candle[]): Frame[] {
  const sum = (i: number, ms: number) => { let v = 0; for (let k = i; k >= 0 && cs[k]!.ts > cs[i]!.ts - ms; k--) v += cs[k]!.v; return v; };
  const chg = (i: number, ms: number) => { for (let k = i; k >= 0; k--) if (cs[k]!.ts <= cs[i]!.ts - ms) return (cs[i]!.c / cs[k]!.c - 1) * 100; return null; };
  return cs.map((c, i) => ({ ...EMPTY, ts: c.ts + 60_000, priceUsd: c.c, vol5m: sum(i, 300_000), vol1h: sum(i, 3_600_000), change5m: chg(i, 300_000), change1h: chg(i, 3_600_000) }));
}

/**
 * Minute candles for tokens our own scanner discovered in the window, taken in order of discovery. Because the list was fixed
 * before the outcome was known, tokens that died are included. Candles are cached in the database.
 */
export async function candleSeries(db: Db, from: number, to: number, maxTokens: number, progress: (s: string) => void): Promise<{ series: Series[]; errors: string[] }> {
  const toks = await db.query('select mint, symbol, dex, creator, created_at, pool_created_at, pool_address from tokens where first_seen_at between $1 and $2 and pool_address is not null and pool_created_at is not null order by first_seen_at limit $3', [from, to, maxTokens]);
  const series: Series[] = []; const errors: string[] = [];
  for (const [i, t] of toks.entries()) {
    let cs = (await db.query('select ts, o, h, l, c, v from candles where pool = $1 and ts between $2 and $3 order by ts', [t.pool_address, from, to])) as unknown as Candle[];
    if (cs.length < 10) {
      progress(`Fetching candles ${i + 1}/${toks.length}`);
      try { cs = (await gtCandles(t.pool_address, { before: to })).filter((c) => c.ts >= from); } catch (e) { errors.push(`${t.symbol}: ${errMsg(e)}`); continue; }
      for (let k = 0; k < cs.length; k += 200) { const p = cs.slice(k, k + 200); await db.query(`insert into candles (pool, ts, o, h, l, c, v) values ${p.map((_, n) => `($${n * 7 + 1},$${n * 7 + 2},$${n * 7 + 3},$${n * 7 + 4},$${n * 7 + 5},$${n * 7 + 6},$${n * 7 + 7})`).join(',')} on conflict do nothing`, p.flatMap((c) => [t.pool_address, c.ts, c.o, c.h, c.l, c.c, c.v])); }
    }
    if (cs.length >= 10) series.push({ mint: t.mint, symbol: t.symbol, dex: t.dex, creator: t.creator, createdAt: t.created_at, poolCreatedAt: t.pool_created_at, frames: candlesToFrames(cs), security: [] });
  }
  return { series, errors };
}
