import { beforeEach, describe, expect, it } from 'vitest';
import type { RecoveryPolicyId, RunnerProfileId } from '../../shared/types.ts';
import { DEFAULT_SETTINGS, type Settings } from '../src/config/settings.ts';
import { SOL_MINT, toLamports } from '../src/core/util.ts';
import type { Db } from '../src/db/client.ts';
import { PaperEngine } from '../src/execution/paperEngine.ts';
import { addToken, FakePool, MINT, settings, testDb } from './helpers.ts';

let db: Db; let eng: PaperEngine; let pool: FakePool; let s: Settings; const L = toLamports;
const req = (o: object = {}) => ({ accountId: 'main', mint: MINT, symbol: 'TST', pool: null, dex: null, creator: null, decimals: 6, strategy: 'hybrid' as const, recoveryPolicy: 'balanced' as RecoveryPolicyId, runnerProfile: 'balanced' as RunnerProfileId, sizeSol: 1, liquidityUsd: 80_000, entry: {}, ...o });
const buy = async (o: object = {}) => { const e = await eng.beginEntry(req(o)); if ('rejected' in e) throw new Error(e.rejected); const q = await pool.quote(SOL_MINT, MINT, L(1)); const r = await eng.settleEntry(e, q, q, null); return { id: e.positionId, r }; };
const sell = async (id: number, raw: bigint, purpose: 'recovery' | 'reduce' | 'exit', rug = false) => { const i = await eng.beginSell(id, raw, purpose, 'test'); if (!i) return null; const q = await pool.quote(MINT, SOL_MINT, i.raw); return eng.settleSell(i, q, q, 'test', rug); };
const cash = async () => BigInt((await db.query(`select cash_lamports::text c from accounts where id = 'main'`))[0]!.c);
/** Cash must always equal the sum of the ledger: money never appears or disappears without an entry. */
const audit = async () => { const r = (await db.query(`select sum(delta_lamports)::text s from ledger where account_id = 'main'`))[0]!; expect(BigInt(r.s)).toBe(await cash()); };

beforeEach(async () => { db = await testDb(); await addToken(db); s = settings(); eng = new PaperEngine(db, () => s, () => 60); await eng.ensureAccount('main', 'Main', 'main', {}); pool = new FakePool(500, 5e14); });

describe('paper engine', () => {
  it('starts with 100 SOL and does not refill on restart', async () => { expect(await cash()).toBe(L(100)); await buy(); const c = await cash(); await eng.ensureAccount('main', 'Main', 'main', {}); expect(await cash()).toBe(c); await audit(); });
  it('charges size, fees and rent on entry', async () => { const { r } = await buy(); expect(r.ok).toBe(true); expect(await cash()).toBe(L(100) - L(1) - L(0.003045)); const p = (await eng.live())[0]!; expect(p.state).toBe('OPEN_UNRECOVERED'); expect(p.cost).toBe(L(1.003045)); await audit(); });
  it('refuses a second position in the same token, even concurrently', async () => { const r = await Promise.all([eng.beginEntry(req()), eng.beginEntry(req())]); expect(r.filter((x) => 'rejected' in x)).toHaveLength(1); });
  it('a new lab starts with 20 SOL by default', async () => { s = settings({ initialBalanceSol: DEFAULT_SETTINGS.initialBalanceSol }); await eng.ensureAccount('fresh', 'Fresh', 'main', {}); const [a] = await db.query(`select cash_lamports c, initial_lamports i from accounts where id = 'fresh'`); expect([BigInt(a!.c), BigInt(a!.i)]).toEqual([L(20), L(20)]); });
  it('never spends more than it has', async () => { s = { ...s, initialBalanceSol: 1 }; await eng.ensureAccount('small', 'S', 'tournament', {}); expect(await eng.beginEntry(req({ accountId: 'small' }))).toHaveProperty('rejected'); });
  it('a failed entry costs only the fee', async () => { s = { ...s, txFailurePct: 100 }; const { r } = await buy(); expect(r.failure).toBe('TX_NOT_LANDED'); expect(await cash()).toBe(L(100) - L(0.001005)); expect((await eng.portfolio('main')).realizedSol).toBeCloseTo(-0.001005, 9); await audit(); });

  it('recovers capital, keeps a runner and closes with exact accounting', async () => {
    const { id } = await buy(); pool.pump(3); const p = (await eng.get(id))!; const part = (p.held * 45n) / 100n; const r = (await sell(id, part, 'recovery'))!; expect(r.state).toBe('RUNNER_ACTIVE');
    const m = (await eng.get(id))!; expect(m.held).toBe(p.held - part); expect(m.recovered).toBe(m.cost); expect(await sell(id, 1n, 'recovery')).toBeNull();
    await eng.mark(m, L(1.5), 'test', { liquidityUsd: 15972.32, trailPct: 40.5 }); expect((await eng.get(id))!).toMatchObject({ peakLiquidity: 80_000, trailPct: 40.5 });
    await sell(id, m.held / 3n, 'reduce'); const f = (await sell(id, 10n ** 30n, 'exit'))!; expect(f.state).toBe('CLOSED');
    const done = (await eng.get(id))!; expect(done.held).toBe(0n); expect(done.realized).toBe(done.proceeds - done.cost); expect(await cash()).toBe(L(100) + done.realized); expect(done.runnerProceeds).toBeGreaterThan(0n);
    const pf = await eng.portfolio('main'); expect(pf).toMatchObject({ closedPositions: 1, winRate: 1, openPositions: 0 }); expect(pf.equitySol).toBeCloseTo(100 + Number(done.realized) / 1e9, 8); await audit();
  });
  it('two simultaneous recovery sells produce one order', async () => { const { id } = await buy(); pool.pump(3); const p = (await eng.get(id))!; const r = await Promise.all([1, 2, 3].map(() => eng.beginSell(id, p.held / 2n, 'recovery', 'race'))); expect(r.filter(Boolean)).toHaveLength(1); });
  it('settling twice moves money once', async () => { const { id } = await buy(); pool.pump(3); const i = (await eng.beginSell(id, (await eng.get(id))!.held / 2n, 'recovery', 'x'))!; const q = await pool.quote(MINT, SOL_MINT, i.raw); await eng.settleSell(i, q, q, 'x', false); const c = await cash(); expect((await eng.settleSell(i, q, q, 'x', false)).failure).toBe('ALREADY_SETTLED'); expect(await cash()).toBe(c); });
  it('restart in the middle of a recovery cancels the order and allows a clean retry', async () => {
    const { id } = await buy(); pool.pump(3); const held = (await eng.get(id))!.held; await eng.beginSell(id, held / 2n, 'recovery', 'x'); const before = await cash();
    const again = new PaperEngine(db, () => s, () => 60); expect(await again.reconcile()).toHaveLength(1); expect((await again.get(id))!).toMatchObject({ state: 'OPEN_UNRECOVERED', held }); expect(await cash()).toBe(before);
    expect((await sell(id, held / 2n, 'recovery'))!.ok).toBe(true); expect((await db.query(`select count(*)::int n from orders where status = 'FILLED' and purpose like 'recovery%'`))[0]!.n).toBe(1); await audit();
  });
  it('restart during entry fails the trade without losing money', async () => { await eng.beginEntry(req()); await eng.reconcile(); expect(await cash()).toBe(L(100)); expect((await eng.live())).toHaveLength(0); expect((await buy()).r.ok).toBe(true); });
  it('a sale that finds no route returns to its previous state', async () => { const { id } = await buy(); pool.noSell = true; const r = (await sell(id, 10n ** 30n, 'exit'))!; expect(r).toMatchObject({ ok: false, failure: 'NO_ROUTE', state: 'OPEN_UNRECOVERED' }); });
  it('write-off before recovery loses the cost, after recovery only the remainder', async () => {
    const { id } = await buy(); expect(await eng.writeOff(id, 'pool gone')).toBe(true); const p = (await eng.get(id))!; expect(p.realized).toBe(-p.cost); expect(p.state).toBe('RUG_EXIT'); expect((await eng.portfolio('main')).rugLosses).toBe(1);
    const b = (await buy()).id; pool.pump(4); await sell(b, (await eng.get(b))!.held / 2n, 'recovery'); await eng.writeOff(b, 'pool gone'); const q = (await eng.get(b))!; expect(q.realized).toBe(q.proceeds - q.cost); expect(q.realized).toBeGreaterThan(0n); await audit();
  });
  it('unpriced positions count as zero', async () => { const { id } = await buy(); await eng.mark((await eng.get(id))!, null, 'no route', {}); const p = await eng.portfolio('main'); expect(p.unpricedPositions).toBe(1); expect(p.equitySol).toBeLessThan(99); });
  it('daily loss counts each loss once', async () => { const { id } = await buy(); await eng.writeOff(id, 'x'); expect((await eng.riskState('main', 'z', null)).realized24hSol).toBeCloseTo(-1.003045, 6); });
  it('reset keeps the old history', async () => { const { id } = await buy(); await expect(eng.reset('main', 'why')).rejects.toThrow(/open positions/); await sell(id, 10n ** 30n, 'exit'); await eng.reset('main', 'fresh start'); expect(await cash()).toBe(L(100)); expect((await db.query('select count(*)::int n from positions'))[0]!.n).toBe(1); expect((await db.query(`select count(*)::int n from accounts where kind = 'archived'`))[0]!.n).toBe(1); await audit(); });
});
