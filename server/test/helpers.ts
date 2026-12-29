import type { Exitability, Frame, SecurityReport, StrategySignal } from '../../shared/types.ts';
import type { Quote } from '../src/adapters/jupiter.ts';
import type { RugReport } from '../src/adapters/rugcheck.ts';
import { DEFAULT_SETTINGS, type Settings } from '../src/config/settings.ts';
import { SOL_MINT } from '../src/core/util.ts';
import { type Db, migrate, openDb } from '../src/db/client.ts';
import type { SecurityInput } from '../src/engines/security.ts';

/** Deterministic fixtures. They exist only in tests; the application has no mock data path. */
export const MINT = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';
export const POOL = '8sLbNZoA1cfnvMJLPfp98ZLAnFSYCFApfJKMbiXNLwxj';
export const WALLET = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM';
export const settings = (o: Partial<Settings> = {}): Settings => ({ ...DEFAULT_SETTINGS, initialBalanceSol: 100, txFailurePct: 0, latencyMs: 0, ...o });

export const frame = (o: Partial<Frame> = {}): Frame => ({ ts: 1_000_000, priceSol: 1e-6, priceUsd: 6e-5, liquidityUsd: 80_000, mcapUsd: 600_000, fdvUsd: 600_000, vol5m: 20_000, vol1h: 90_000, vol24h: 400_000, buys5m: 90, sells5m: 60, buys1h: 700, sells1h: 500, change5m: 6, change1h: 20, change24h: 50, holders: 900, traders5m: 80, netBuyers5m: 12, organicScore: 40, source: 'test', ...o });

let shared: Db | null = null;
/** One in-memory database per test file, emptied for every test. */
export async function testDb(): Promise<Db> {
  if (!shared) { shared = await openDb({}); await migrate(shared); return shared; }
  const t = await shared.query(`select tablename from pg_tables where schemaname = 'public' and tablename <> 'schema_migrations'`); await shared.exec(`truncate ${t.map((x) => x.tablename).join(',')} restart identity cascade`); return shared;
}
export const addToken = (db: Db, mint = MINT) => db.query(`insert into tokens (mint, symbol, name, first_seen_at, updated_at) values ($1,'TST','Test',0,0) on conflict do nothing`, [mint]);

/** A constant-product pool with a fee, so tests can move price and liquidity and see what quotes do. */
export class FakePool {
  noSell = false; noBuy = false; calls = 0; failNext = 0;
  sol: number;
  constructor(sol: number, public tokens: number, public feePct = 1) { this.sol = sol * 1e9; }
  quote = async (input: string, output: string, raw: bigint): Promise<Quote | null> => {
    this.calls++; if (this.failNext > 0) { this.failNext--; throw new Error('upstream unavailable'); }
    const buy = input === SOL_MINT; if (buy ? this.noBuy : this.noSell) return null;
    const x = Number(raw) * (1 - this.feePct / 100); const [ri, ro] = buy ? [this.sol, this.tokens] : [this.tokens, this.sol]; const out = BigInt(Math.floor(ro * x / (ri + x)));
    return out <= 0n ? null : { inputMint: input, outputMint: output, inRaw: raw, outRaw: out, minOutRaw: out, impact: x / (ri + x), route: [{ pool: POOL, dex: 'test' }], at: Date.now(), indicative: true };
  };
  /** Multiplies the price while keeping k constant, like net buying does. */
  pump(x: number) { this.sol *= Math.sqrt(x); this.tokens /= Math.sqrt(x); }
  /** Removes liquidity without moving the price. */
  drain(share: number) { this.sol *= 1 - share; this.tokens *= 1 - share; }
}

export const signal = (o: Partial<StrategySignal> = {}): StrategySignal => ({ strategy: 'momentum_breakout', score: 80, triggered: true, conditions: [], summary: 'test', ...o });
export const report = (o: Partial<SecurityReport> = {}): SecurityReport => ({ mint: MINT, ts: 1_000_000, verdict: 'PASS', score: 90, severity: 'info', confidence: 0.9, checks: [], verifiedFacts: [], suspected: [], missing: [], rejectionReason: null, sources: [], ...o });
export const exitOk = (o: Partial<Exitability> = {}): Exitability => ({ mint: MINT, ts: 1_000_000, score: 80, roundTripLossPct: 3, sellRouteAvailable: true, ladder: [], notes: [], ...o });

export const rug = (o: Partial<RugReport> = {}): RugReport => ({
  mint: MINT, tokenProgram: '', creator: WALLET, creatorBalance: 0, token: { mintAuthority: null, freezeAuthority: null, supply: 1e15, decimals: 6 }, token_extensions: null, tokenMeta: { mutable: false, updateAuthority: '' },
  topHolders: Array.from({ length: 10 }, (_, i) => ({ address: `a${i}`, owner: `o${i}`, pct: 2, insider: false })), risks: [], score: 1, score_normalised: 1,
  markets: [{ pubkey: POOL, marketType: 'pump_fun_amm', mintA: MINT, mintB: SOL_MINT, liquidityA: 'va', liquidityB: 'vb', lp: { lpLockedPct: 100 } }], totalHolders: 900, totalMarketLiquidity: 80_000, totalLPProviders: 0, rugged: false, knownAccounts: {}, creatorTokens: [], graphInsidersDetected: 0, insiderNetworks: [], transferFee: null, detectedAt: null, ...o,
});
export const secInput = (o: Partial<SecurityInput> = {}): SecurityInput => ({
  mint: MINT, now: 1_000_000, pool: POOL, frame: frame(), history: [frame({ ts: 700_000 }), frame({ ts: 800_000 }), frame()],
  onchain: { ok: true, at: 1_000_000, data: { mintAuthority: null, freezeAuthority: null, decimals: 6, supply: '1000000000000000', program: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', extensions: [], slot: 1 } },
  rug: { ok: true, at: 1_000_000, data: rug() }, exit: exitOk(), creator: { wallet: WALLET, ts: 0, launches: 1, migrations: 1, knownTokens: [], rugHistoryReported: false, survivalRate: null, balancePct: 0, sold: null, fundingSource: null, score: 80, evidence: ['ok'], missing: [] }, links: [], hasSocials: true, ageMs: 3_600_000, ...o,
});
