import type { AlphaScore, Category, CreatorProfile, Exitability, Frame, Lifecycle, RadarRow, SecurityReport, StrategySignal, TokenMeta } from '../../../shared/types.ts';
import { bestPairs, type DexPair, dexListings, dexPairs } from '../adapters/dexscreener.ts';
import { meteoraNew, orcaActive, raydiumActive } from '../adapters/dexPools.ts';
import { gtNewPools, gtTrending, type PoolRef } from '../adapters/geckoterminal.ts';
import { jupRecent, type JupToken, jupTokens, jupTop } from '../adapters/jupiter.ts';
import type { PumpCreate, PumpMigrate } from '../adapters/pumpportal.ts';
import { rugTrending } from '../adapters/rugcheck.ts';
import type { AgentRuntime } from '../agents/runtime.ts';
import { PRIORITY } from '../core/limiter.ts';
import { chunk, isAddress, numOrNull, SOL_MINT } from '../core/util.ts';
import type { Db, Row } from '../db/client.ts';
import { buySellRatio, isCurve } from './market.ts';

export interface SmartView { independentBuyers: number; avgScore: number | null; insiderLinked: number }
export interface TokenState {
  meta: TokenMeta; frames: Frame[]; jup: JupToken | null; jupAt: number; dexAt: number; savedAt: number; misses: number;
  lifecycle: Lifecycle; signals: StrategySignal[]; alpha: AlphaScore | null; security: SecurityReport | null; creator: CreatorProfile | null; exit: Exitability | null; smart: SmartView;
  categories: Category[]; trendingAt: number; deepAt: number; analysing: boolean; intelAt: number; tradesAt: number; persisted: boolean;
}

/** Large, non-memecoin assets that trending lists return all the time. */
const EXCLUDED_TAGS = new Set(['stocks', 'rwa', 'lst', 'stable', 'stablecoin']);
const EXCLUDED = new Set([SOL_MINT, 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', '7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs', '3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh', 'cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij', '27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4']);
const MAX_TOKENS = 420; const HISTORY = 400;

const COLS: [keyof Frame, string][] = [['priceSol', 'price_sol'], ['priceUsd', 'price_usd'], ['liquidityUsd', 'liquidity_usd'], ['mcapUsd', 'mcap_usd'], ['fdvUsd', 'fdv_usd'], ['vol5m', 'vol5m'], ['vol1h', 'vol1h'], ['vol24h', 'vol24h'], ['buys5m', 'buys5m'], ['sells5m', 'sells5m'], ['buys1h', 'buys1h'], ['sells1h', 'sells1h'], ['change5m', 'change5m'], ['change1h', 'change1h'], ['change24h', 'change24h'], ['holders', 'holders'], ['traders5m', 'traders5m'], ['netBuyers5m', 'net_buyers5m'], ['organicScore', 'organic_score'], ['source', 'source']];
export const rowToFrame = (r: Row): Frame => Object.fromEntries([['ts', r.ts], ...COLS.map(([k, c]) => [k, r[c]])]) as unknown as Frame;

/** In-memory working set of tokens under observation, backed by the database. */
export class Universe {
  readonly tokens = new Map<string, TokenState>();
  solUsd: number | null = null;
  solUsdAt = 0;
  readonly counters = { discovered: 0, duplicates: 0, evicted: 0, frames: 0 };
  /** Mints that must stay: open positions. */
  held = new Set<string>();
  onFrame: (t: TokenState) => void = () => {};
  private seenAt = new Map<string, number>();

  constructor(private readonly db: Db, private readonly agents: AgentRuntime) {}

  get(mint: string) { return this.tokens.get(mint) ?? null; }

  add(a: { mint: string; source: string; symbol?: string; name?: string; creator?: string | null; createdAt?: number | null; pool?: string | null; dex?: string | null; launchpad?: string | null; trending?: boolean }): TokenState | null {
    if (!isAddress(a.mint) || EXCLUDED.has(a.mint)) return null;
    this.agents.did('discovery'); const now = Date.now(); let t = this.tokens.get(a.mint);
    if (t) {
      this.counters.duplicates++;
      if (!t.meta.sources.includes(a.source)) { t.meta.sources.push(a.source); t.persisted = false; }
      if (a.trending) t.trendingAt = now;
      t.meta.creator ??= a.creator ?? null; t.meta.createdAt ??= a.createdAt ?? null;
      return t;
    }
    const again = this.seenAt.get(a.mint);
    if (again && now - again < 30 * 60_000 && !a.trending) return null; // recently evicted as inactive
    t = {
      meta: { mint: a.mint, symbol: a.symbol ?? '?', name: a.name ?? '', decimals: null, icon: null, tokenProgram: null, creator: a.creator ?? null, launchpad: a.launchpad ?? null, createdAt: a.createdAt || null, poolAddress: a.pool ?? null, dex: a.dex ?? null, poolCreatedAt: null, links: [], firstSeenAt: now, sources: [a.source] },
      frames: [], jup: null, jupAt: 0, dexAt: 0, savedAt: 0, misses: 0, lifecycle: 'UNKNOWN', signals: [], alpha: null, security: null, creator: null, exit: null, smart: { independentBuyers: 0, avgScore: null, insiderLinked: 0 }, categories: [], trendingAt: a.trending ? now : 0, deepAt: 0, analysing: false, intelAt: 0, tradesAt: 0, persisted: false,
    };
    this.tokens.set(a.mint, t); this.counters.discovered++;
    return t;
  }

  // ------------------------------------------------------------- discovery
  onCreate(m: PumpCreate) { this.add({ mint: m.mint, source: 'pumpportal', symbol: m.symbol, name: m.name, creator: m.traderPublicKey, createdAt: Date.now(), pool: m.bondingCurveKey ?? null, dex: m.pool === 'bonk' ? 'launchlab' : 'pumpfun', launchpad: m.pool ?? 'pump' }); }
  onMigrate(m: PumpMigrate) {
    const t = this.add({ mint: m.mint, source: 'pumpportal-migration', trending: true });
    if (t) { t.dexAt = 0; this.agents.report('discovery', { state: 'Scanning', task: 'Migration stream', conclusion: `${t.meta.symbol && t.meta.symbol !== '?' ? t.meta.symbol : 'An unnamed token'} migrated to an open pool`, mint: m.mint, confidence: 1, refs: ['pumpportal', m.signature] }); }
  }
  private addPools(xs: PoolRef[], source: string, trending = false) { let n = 0; for (const p of xs) if (!this.tokens.has(p.mint) && this.add({ mint: p.mint, source, symbol: p.symbol, pool: p.pool, dex: p.dex, createdAt: null, trending })) n++; return n; }
  private addJup(xs: JupToken[], source: string, trending: boolean) {
    let n = 0;
    for (const j of xs) { if (j.tags?.some((x) => EXCLUDED_TAGS.has(x))) continue; const had = this.tokens.has(j.id); const t = this.add({ mint: j.id, source, symbol: j.symbol, name: j.name, trending }); if (t) { this.applyJup(t, j); if (!had) n++; } }
    return n;
  }
  /** One discovery source per call; the caller schedules them independently so one failure never blocks another. */
  readonly discovery: Record<string, { everyMs: number; run: () => Promise<number> }> = {
    'jupiter recent': { everyMs: 60_000, run: async () => this.addJup(await jupRecent(), 'jupiter-recent', false) },
    'jupiter trending': { everyMs: 75_000, run: async () => this.addJup(await jupTop('toptrending', '5m'), 'jupiter-trending', true) },
    'jupiter organic': { everyMs: 240_000, run: async () => this.addJup(await jupTop('toporganicscore', '1h'), 'jupiter-organic', false) },
    'dexscreener profiles': { everyMs: 45_000, run: async () => { let n = 0; for (const m of await dexListings('token-profiles')) if (!this.tokens.has(m) && this.add({ mint: m, source: 'dexscreener-profiles' })) n++; return n; } },
    'dexscreener boosts': { everyMs: 60_000, run: async () => { let n = 0; for (const m of await dexListings('token-boosts')) if (!this.tokens.has(m) && this.add({ mint: m, source: 'dexscreener-boosts' })) n++; return n; } },
    'geckoterminal new pools': { everyMs: 60_000, run: async () => this.addPools(await gtNewPools(), 'geckoterminal-new') },
    'geckoterminal trending': { everyMs: 180_000, run: async () => this.addPools(await gtTrending(), 'geckoterminal-trending', true) },
    'rugcheck trending': { everyMs: 600_000, run: async () => { let n = 0; for (const x of await rugTrending()) if (!this.tokens.has(x.mint) && this.add({ mint: x.mint, source: 'rugcheck-trending' })) n++; return n; } },
    'meteora new pools': { everyMs: 90_000, run: async () => this.addPools(await meteoraNew(), 'meteora') },
    'raydium active': { everyMs: 300_000, run: async () => this.addPools(await raydiumActive(), 'raydium') },
    'orca active': { everyMs: 300_000, run: async () => this.addPools(await orcaActive(), 'orca') },
  };

  // ------------------------------------------------------------- market data
  private interval(t: TokenState) {
    if (this.held.has(t.meta.mint)) return 10_000;
    if ((t.alpha?.score ?? 0) >= 45 || t.signals.some((s) => s.score >= 60)) return 14_000;
    const f = t.frames.at(-1);
    return (f?.vol5m ?? 0) > 1000 ? 25_000 : 60_000;
  }

  async refreshSolPrice() {
    const r = await dexPairs([SOL_MINT], PRIORITY.mark);
    const p = r.filter((x) => x.baseToken.address === SOL_MINT && ['USDC', 'USDT'].includes(x.quoteToken.symbol)).sort((a, b) => (b.liquidity?.usd ?? 0) - (a.liquidity?.usd ?? 0))[0];
    const usd = numOrNull(p?.priceUsd);
    if (usd) { this.solUsd = usd; this.solUsdAt = Date.now(); }
  }

  /** Refreshes the most overdue tokens, 30 per request. */
  async refreshMarket(maxBatches = 6) {
    const now = Date.now();
    const due = [...this.tokens.values()].map((t) => ({ t, late: (now - t.dexAt) / this.interval(t) })).filter((x) => x.late >= 1).sort((a, b) => (this.held.has(b.t.meta.mint) ? 1 : 0) - (this.held.has(a.t.meta.mint) ? 1 : 0) || b.late - a.late).slice(0, 30 * maxBatches).map((x) => x.t);
    const res = await Promise.allSettled(chunk(due, 30).map(async (batch) => {
      const pairs = await dexPairs(batch.map((t) => t.meta.mint), batch.some((t) => this.held.has(t.meta.mint)) ? PRIORITY.mark : PRIORITY.enrich);
      const best = bestPairs(pairs); const at = Date.now(); const fresh: TokenState[] = [];
      for (const t of batch) { t.dexAt = at; const p = best.get(t.meta.mint); if (p) { this.applyPair(t, p, at); fresh.push(t); } else t.misses++; }
      await this.save(fresh);
      for (const t of fresh) this.onFrame(t);
    }));
    const bad = res.find((r) => r.status === 'rejected');
    if (bad && res.every((r) => r.status === 'rejected')) throw (bad as PromiseRejectedResult).reason;
  }

  async refreshJupiter() {
    const now = Date.now();
    const due = [...this.tokens.values()].filter((t) => now - t.jupAt > 55_000 && t.frames.length > 0).sort((a, b) => (b.frames.at(-1)?.vol5m ?? 0) - (a.frames.at(-1)?.vol5m ?? 0)).slice(0, 100);
    if (!due.length) return;
    const got = await jupTokens(due.map((t) => t.meta.mint), PRIORITY.security);
    const by = new Map(got.map((j) => [j.id, j]));
    for (const t of due) { t.jupAt = now; const j = by.get(t.meta.mint); if (j) this.applyJup(t, j); }
  }

  private applyJup(t: TokenState, j: JupToken) {
    t.jup = j; t.jupAt = Date.now(); const m = t.meta;
    const before = `${m.decimals}|${m.creator}|${m.symbol}|${m.createdAt}`;
    m.symbol = j.symbol || m.symbol; m.name = j.name || m.name; m.decimals = j.decimals ?? m.decimals; m.icon ??= j.icon ?? null; m.tokenProgram ??= j.tokenProgram ?? null; m.creator ??= j.dev ?? null; m.launchpad ??= j.launchpad ?? null;
    const c = Date.parse(j.createdAt ?? ''); if (Number.isFinite(c)) m.createdAt = c;
    for (const l of [j.website, j.twitter, j.telegram]) if (l && !m.links.includes(l)) m.links.push(l);
    if (before !== `${m.decimals}|${m.creator}|${m.symbol}|${m.createdAt}`) t.persisted = false;
  }

  private applyPair(t: TokenState, p: DexPair, ts: number) {
    const m = t.meta; t.misses = 0;
    if (m.poolAddress !== p.pairAddress || m.dex !== p.dexId) { m.poolAddress = p.pairAddress; m.dex = p.dexId; m.poolCreatedAt = p.pairCreatedAt ?? null; t.persisted = false; }
    if (m.symbol === '?' || !m.name) { m.symbol = p.baseToken.symbol; m.name = p.baseToken.name; t.persisted = false; }
    m.icon ??= p.info?.imageUrl ?? null;
    for (const u of [...(p.info?.websites ?? []), ...(p.info?.socials ?? [])]) if (u.url && !m.links.includes(u.url)) { m.links.push(u.url); t.persisted = false; }
    const usd = numOrNull(p.priceUsd); const j = t.jup && ts - t.jupAt < 150_000 ? t.jup : null; const s5 = j?.stats5m;
    const f: Frame = {
      ts, priceUsd: usd, priceSol: p.quoteToken.address === SOL_MINT ? numOrNull(p.priceNative) : usd && this.solUsd ? usd / this.solUsd : null,
      // DexScreener omits liquidity for bonding curves; Jupiter reports it.
      liquidityUsd: numOrNull(p.liquidity?.usd) ?? numOrNull(j?.liquidity), mcapUsd: numOrNull(p.marketCap), fdvUsd: numOrNull(p.fdv), vol5m: numOrNull(p.volume?.m5), vol1h: numOrNull(p.volume?.h1), vol24h: numOrNull(p.volume?.h24),
      buys5m: numOrNull(p.txns?.m5?.buys), sells5m: numOrNull(p.txns?.m5?.sells), buys1h: numOrNull(p.txns?.h1?.buys), sells1h: numOrNull(p.txns?.h1?.sells), change5m: numOrNull(p.priceChange?.m5), change1h: numOrNull(p.priceChange?.h1), change24h: numOrNull(p.priceChange?.h24),
      holders: numOrNull(j?.holderCount), traders5m: numOrNull(s5?.numTraders), netBuyers5m: numOrNull(s5?.numNetBuyers), organicScore: numOrNull(j?.organicScore), source: j ? 'dexscreener+jupiter' : 'dexscreener',
    };
    t.frames.push(f); if (t.frames.length > HISTORY) t.frames.splice(0, t.frames.length - HISTORY);
    this.counters.frames++;
  }

  // ------------------------------------------------------------- persistence
  private async save(ts: TokenState[]) {
    const now = Date.now();
    const meta = ts.filter((t) => !t.persisted); const frames = ts.filter((t) => now - t.savedAt >= (this.held.has(t.meta.mint) ? 18_000 : (t.alpha?.score ?? 0) >= 40 ? 28_000 : 110_000));
    if (!meta.length && !frames.length) return;
    await this.db.tx(async (q) => {
      for (const { meta: m, lifecycle } of meta) await q.query(`insert into tokens (mint, symbol, name, decimals, icon, token_program, creator, launchpad, created_at, links, sources, first_seen_at, pool_address, dex, pool_created_at, lifecycle, updated_at)
        values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,$12,$13,$14,$15,$16,$17) on conflict (mint) do update set symbol=excluded.symbol, name=excluded.name, decimals=coalesce(excluded.decimals,tokens.decimals), icon=coalesce(excluded.icon,tokens.icon), token_program=coalesce(excluded.token_program,tokens.token_program),
        creator=coalesce(excluded.creator,tokens.creator), launchpad=coalesce(excluded.launchpad,tokens.launchpad), created_at=coalesce(excluded.created_at,tokens.created_at), links=excluded.links, sources=excluded.sources, pool_address=excluded.pool_address, dex=excluded.dex, pool_created_at=excluded.pool_created_at, lifecycle=excluded.lifecycle, updated_at=excluded.updated_at`,
      [m.mint, m.symbol.slice(0, 64), m.name.slice(0, 200), m.decimals, m.icon, m.tokenProgram, m.creator, m.launchpad, m.createdAt, JSON.stringify(m.links.slice(0, 10)), JSON.stringify(m.sources), m.firstSeenAt, m.poolAddress, m.dex, m.poolCreatedAt, lifecycle, now]);
      if (frames.length) {
        const w = COLS.length + 2; const vals: unknown[] = []; const rows = frames.map((t, i) => { const f = t.frames.at(-1)!; vals.push(t.meta.mint, f.ts, ...COLS.map(([k]) => f[k])); return `(${Array.from({ length: w }, (_, k) => `$${i * w + k + 1}`).join(',')})`; });
        await q.query(`insert into snapshots (mint, ts, ${COLS.map((c) => c[1]).join(',')}) values ${rows.join(',')} on conflict do nothing`, vals);
      }
    });
    for (const t of meta) t.persisted = true; for (const t of frames) t.savedAt = now;
  }

  /** Reloads recently active and held tokens so a restart does not start blind. */
  async restore(heldMints: string[]) {
    const now = Date.now();
    const rows = await this.db.query(`select t.* from tokens t where t.mint = any($1::text[]) or t.mint in (select mint from snapshots where ts > $2 group by mint order by max(vol5m) desc nulls last limit 200)`, [heldMints, now - 20 * 60_000]);
    for (const r of rows) {
      const t = this.add({ mint: r.mint, source: 'restored', symbol: r.symbol, name: r.name, creator: r.creator, createdAt: r.created_at, pool: r.pool_address, dex: r.dex, launchpad: r.launchpad }); if (!t) continue;
      Object.assign(t.meta, { decimals: r.decimals, icon: r.icon, tokenProgram: r.token_program, links: r.links, sources: r.sources, firstSeenAt: r.first_seen_at, poolCreatedAt: r.pool_created_at }); t.persisted = true;
      t.frames = (await this.db.query('select * from (select * from snapshots where mint = $1 and ts > $2 order by ts desc limit 200) x order by ts', [r.mint, now - 3 * 3_600_000])).map(rowToFrame);
      // Earlier reports come back with their original timestamps, so the freshness gate still forces a new review before any entry.
      const [sec] = await this.db.query('select report from security_reports where mint = $1 order by ts desc limit 1', [r.mint]); const [ex] = await this.db.query('select report from exit_ladders where mint = $1 order by ts desc limit 1', [r.mint]); const [cr] = r.creator ? await this.db.query('select profile from creators where wallet = $1', [r.creator]) : [];
      t.security = (sec?.report as SecurityReport) ?? null; t.exit = (ex?.report as Exitability) ?? null; t.creator = (cr?.profile as CreatorProfile) ?? null;
    }
    this.counters.discovered = 0; this.counters.duplicates = 0;
    return rows.length;
  }

  evict() {
    const now = Date.now(); const drop: TokenState[] = [];
    for (const t of this.tokens.values()) {
      if (this.held.has(t.meta.mint) || t.analysing) continue;
      const f = t.frames.at(-1); const watched = now - t.meta.firstSeenAt;
      if ((!f && watched > 12 * 60_000) || (f && watched > 10 * 60_000 && (t.lifecycle === 'DEAD' || (f.vol5m ?? 0) < 150)) || t.misses > 8) drop.push(t);
    }
    if (this.tokens.size - drop.length > MAX_TOKENS) {
      const gone = new Set(drop);
      drop.push(...[...this.tokens.values()].filter((t) => !gone.has(t) && !this.held.has(t.meta.mint) && !t.analysing).sort((a, b) => rank(a, now) - rank(b, now)).slice(0, this.tokens.size - drop.length - MAX_TOKENS));
    }
    for (const t of drop) { this.tokens.delete(t.meta.mint); this.seenAt.set(t.meta.mint, now); }
    for (const [m, at] of this.seenAt) if (now - at > 3_600_000) this.seenAt.delete(m);
    this.counters.evicted += drop.length;
  }

  ageMs(t: TokenState, now = Date.now()) { const b = t.meta.createdAt ?? t.meta.poolCreatedAt; return b === null ? null : Math.max(0, now - b); }

  radar(limit = 250): RadarRow[] {
    const now = Date.now();
    return [...this.tokens.values()].filter((t) => t.frames.length).sort((a, b) => rank(b, now) - rank(a, now)).slice(0, limit).map((t) => {
      const f = t.frames.at(-1)!; const best = [...t.signals].sort((a, b) => Number(b.triggered) - Number(a.triggered) || b.score - a.score)[0];
      return { mint: t.meta.mint, symbol: t.meta.symbol, name: t.meta.name, icon: t.meta.icon, dex: t.meta.dex, ageMs: this.ageMs(t, now), priceUsd: f.priceUsd, change5m: f.change5m, change1h: f.change1h, liquidityUsd: f.liquidityUsd, vol5m: f.vol5m, vol1h: f.vol1h, mcapUsd: f.mcapUsd, buySell: buySellRatio(f), holders: f.holders,
        creatorScore: t.creator?.limited ? null : t.creator?.score ?? null, securityScore: t.security?.score ?? null, verdict: t.security?.verdict ?? null, alpha: t.alpha?.score ?? null, exitability: t.exit?.score ?? null, lifecycle: t.lifecycle, categories: t.categories, sources: t.meta.sources, updatedAt: f.ts, best: best ? { strategy: best.strategy, score: best.score, triggered: best.triggered } : null };
    });
  }
}
const rank = (t: TokenState, now: number) => (t.alpha?.score ?? 0) + Math.log10(1 + (t.frames.at(-1)?.vol5m ?? 0)) * 10 + (now - t.trendingAt < 600_000 ? 15 : 0) + (now - t.meta.firstSeenAt < 300_000 ? 12 : 0);
export { isCurve };
