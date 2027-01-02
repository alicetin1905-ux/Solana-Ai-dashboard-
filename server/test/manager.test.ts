import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Frame } from '../../shared/types.ts';
import { AgentRuntime } from '../src/agents/runtime.ts';
import type { Settings } from '../src/config/settings.ts';
import { EventLog } from '../src/core/events.ts';
import { SOL_MINT, toLamports } from '../src/core/util.ts';
import type { Db } from '../src/db/client.ts';
import type { Intel } from '../src/engines/intel.ts';
import { Universe } from '../src/engines/universe.ts';
import { PaperEngine } from '../src/execution/paperEngine.ts';
import { markIntervals, PositionManager } from '../src/execution/positionManager.ts';
import { addToken, FakePool, frame, MINT, report, settings, testDb } from './helpers.ts';

/** Full position lifecycle against a simulated pool: only the clock and the market are fake. */
let db: Db; let u: Universe; let eng: PaperEngine; let pm: PositionManager; let pool: FakePool; let s: Settings; let agents: AgentRuntime; let id: number; let dump: string | null; let t0 = 1_800_000_000_000; const rugs: string[] = [];
const push = (o: Partial<Frame> = {}) => { u.get(MINT)!.frames.push(frame({ ts: Date.now(), priceSol: pool.sol / pool.tokens / 1e3, priceUsd: pool.sol / pool.tokens * 0.06, liquidityUsd: pool.sol / 1e9 * 120, ...o })); };
const step = async (ms = 25_000, o: Partial<Frame> = {}) => { t0 += ms; vi.setSystemTime(t0); push(o); await pm.tick(); return (await eng.get(id))!; };
const events = async () => (await db.query('select type from system_events')).map((r) => r.type);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: t0 }); db = await testDb(); await addToken(db); s = settings(); dump = null; agents = new AgentRuntime(db); u = new Universe(db, agents); u.solUsd = 60; u.add({ mint: MINT, source: 'test', symbol: 'TST' }); u.get(MINT)!.deepAt = 1e15;
  eng = new PaperEngine(db, () => s, () => 60); await eng.ensureAccount('main', 'Main', 'main', {}); pool = new FakePool(500, 5e14);
  pm = new PositionManager(db, eng, u, { creatorDump: () => dump, analyse: async () => {}, rememberRug: async (m: string) => { rugs.push(m); } } as unknown as Intel, agents, new EventLog(db), () => s, { quote: pool.quote, tokenAmounts: async (a) => a.map(() => null), jupiterRpm: 600, sleep: async () => {} });
  const e = await eng.beginEntry({ accountId: 'main', mint: MINT, symbol: 'TST', pool: null, dex: null, creator: null, decimals: 6, strategy: 'hybrid', recoveryPolicy: 'balanced', runnerProfile: 'balanced', sizeSol: 1, liquidityUsd: 60_000, entry: {} }); if ('rejected' in e) throw new Error(e.rejected);
  const q = await pool.quote(SOL_MINT, MINT, toLamports(1)); await eng.settleEntry(e, q, q, null); id = e.positionId;
});
afterEach(async () => { agents.stop(); await new Promise((r) => { setImmediate(r); }); vi.useRealTimers(); });

describe('position lifecycle', () => {
  it('2x: sells only what is needed, then the runner follows a 40x move and trails out', async () => {
    expect((await step()).state).toBe('OPEN_UNRECOVERED'); pool.pump(2.3); const r = await step(); expect(r.state).toBe('RUNNER_ACTIVE'); expect(r.recovered).toBeGreaterThanOrEqual((r.cost * 995n) / 1000n); const kept = Number(r.held) / Number(r.initialRaw); expect(kept).toBeGreaterThan(0.45); expect(kept).toBeLessThan(0.6);
    for (let i = 0; i < 6; i++) { pool.pump(1.7); expect((await step()).state).toBe('RUNNER_ACTIVE'); } const held = (await eng.get(id))!.held; expect(held).toBe(r.held);
    pool.pump(0.2); const x = await step(); expect(x.state).toBe('CLOSED'); expect(Number(x.realized) / 1e9).toBeGreaterThan(1.5); expect((await db.query(`select count(*)::int n from orders where purpose like 'recovery%' and status = 'FILLED'`))[0]!.n).toBe(1);
  });
  it('tournament accounts cannot escape a rug on a curve quoted before it', async () => {
    await eng.ensureAccount('shadow', 'Shadow', 'tournament', {});
    const e = await eng.beginEntry({ accountId: 'shadow', mint: MINT, symbol: 'TST', pool: null, dex: null, creator: null, decimals: 6, strategy: 'hybrid', recoveryPolicy: 'balanced', runnerProfile: 'balanced', sizeSol: 1, liquidityUsd: 60_000, entry: {} }); if ('rejected' in e) throw new Error(e.rejected);
    const q = await pool.quote(SOL_MINT, MINT, toLamports(1)); await eng.settleEntry(e, q, q, null); await step();
    // The indexer reports the withdrawal while the cached curve still shows the old depth.
    // Its first sale therefore fails on slippage, as a real one would.
    pool.drain(0.999); await step(5000); expect((await eng.get(e.positionId))!.failedSells).toBeGreaterThan(0); const p = await step(5000); const x = (await eng.get(e.positionId))!; expect(p.state).toBe('RUG_EXIT'); expect(x.state).toBe('RUG_EXIT');
    expect(Number(x.realized) / Number(x.cost)).toBeLessThan(-0.5); expect(Math.abs(Number(x.realized - p.realized)) / Number(p.cost)).toBeLessThan(0.05);
  });
  it('a veto for liquidity that could be withdrawn is not counted as a rug', async () => { u.get(MINT)!.security = report({ verdict: 'REJECT', rejectionReason: 'Liquidity lock: liquidity can be withdrawn' }); expect((await step()).state).toBe('CLOSED'); });
  it('stops out before recovery', async () => { pool.pump(0.55); const p = await step(); expect(p.state).toBe('CLOSED'); expect(p.exitReason).toMatch(/Stop loss/); expect(p.realized).toBeLessThan(0n); });
  it('rug before recovery is a rug loss', async () => { await step(); pool.drain(0.9); const p = await step(); expect(p.state).toBe('RUG_EXIT'); expect(p.realized).toBeLessThan(0n); });
  it('rug after recovery keeps the recovered capital', async () => { pool.pump(2.5); await step(); pool.drain(0.9); const p = await step(); expect(p.state).toBe('RUG_EXIT'); expect(p.proceeds).toBeGreaterThanOrEqual((p.cost * 99n) / 100n); });
  it('all liquidity lost: no route, then written off, valued at zero meanwhile', async () => {
    await step(); pool.noSell = true; let p = await step(); expect(p.mark).toBe(0n); expect(p.noRouteSince).not.toBeNull(); p = await step(120_000); expect(p.state).toBe('OPEN_UNRECOVERED'); for (let i = 0; i < 5 && p.state !== 'RUG_EXIT'; i++) p = await step(150_000);
    expect(p.state).toBe('RUG_EXIT'); expect(p.realized).toBe(-p.cost); expect((await db.query(`select sum(delta_lamports)::text = (select cash_lamports::text from accounts where id='main') ok from ledger where account_id='main'`))[0]!.ok).toBe(true);
  });
  it('price is up but the exit is poor: no recovery on a displayed price', async () => { pool.feePct = 60; pool.pump(2.2); s = { ...s, stopLossPct: 95 }; expect((await step()).state).toBe('OPEN_UNRECOVERED'); });
  it('a quote outage keeps the last mark and invents nothing', async () => { const a = await step(); pool.failNext = 1; const b = await step(); expect(b.mark).toBe(a.mark); expect(b.state).toBe('OPEN_UNRECOVERED'); });
  it('creator dump and security downgrade force an exit', async () => { dump = 'Creator sold down from 10% to 1%'; expect((await step()).exitReason).toMatch(/Creator/); });
  it('security downgrade exits', async () => { u.get(MINT)!.security = report({ verdict: 'REJECT', rejectionReason: 'Freeze authority' }); expect((await step()).exitReason).toMatch(/Security veto/); });
  it('kill switch does not trap open positions', async () => { s = { ...s, killSwitch: true }; pool.pump(0.4); expect((await step()).state).toBe('CLOSED'); });
  it('fake volume does not move the runner or the mark', async () => { const a = await step(); const b = await step(25_000, { vol5m: 9e9, buys5m: 99_999 }); expect(b.mark).toBe(a.mark); expect(b.state).toBe('OPEN_UNRECOVERED'); });
  it('a failed recovery sale is retried and still fills once', async () => { pool.pump(2.3); const real = pool.quote; let n = 0; (pm as unknown as { io: { quote: typeof real } }).io.quote = async (a, b, r) => { n++; return n >= 2 && n <= 4 ? null : real(a, b, r); }; await step(); for (let i = 0; i < 3; i++) await step(); const p = (await eng.get(id))!; expect(p.state).toBe('RUNNER_ACTIVE'); expect(p.recovered).toBeLessThanOrEqual(p.cost); expect(await events()).toContain('CAPITAL_RECOVERED'); });
});

describe('failed exits', () => {
  it('waits between attempts while nobody buys, reports once a minute, and still writes the position off', async () => {
    await step(); pool.noSell = true; await step(); await step(61_000); const orders = async () => (await db.query(`select count(*)::int n from orders where purpose like 'exit%'`))[0]!.n as number; const a = await orders(); expect(a).toBe(1);
    for (let i = 0; i < 20; i++) await step(1500); expect((await orders()) - a).toBeLessThanOrEqual(3); expect(agents.list().find((x) => x.id === 'runner')!.errors).toBe(1);
    let p = await step(1500); for (let i = 0; i < 6 && p.state !== 'RUG_EXIT'; i++) p = await step(150_000); expect(p.state).toBe('RUG_EXIT'); expect(rugs).toContain(MINT);
  });
  it('sells at once when a buyer returns', async () => { await step(); pool.noSell = true; await step(); await step(61_000); pool.noSell = false; expect((await step(6100)).state).toBe('OPEN_UNRECOVERED'); pool.pump(0.4); expect((await step(6000)).state).toBe('CLOSED'); });
  it('an on-chain price fall asks for a new quote before the interval is over', async () => {
    u.get(MINT)!.meta.poolAddress = 'P1'; await db.query(`insert into pools (address, mint, base_vault, quote_vault, updated_at) values ('P1',$1,'B','Q',0)`, [MINT]);
    const w = pm as unknown as { io: { tokenAmounts: (a: string[]) => Promise<(bigint | null)[]>; jupiterRpm: number } }; w.io.jupiterRpm = 30; w.io.tokenAmounts = async (a) => a.map((x) => BigInt(Math.floor(x === 'B' ? pool.tokens : pool.sol)));
    await step(); const at = (await eng.get(id))!.markAt!; const flat = { priceSol: 1, priceUsd: 1 }; await step(4100, flat); expect((await eng.get(id))!.markAt).toBe(at); pool.pump(0.5); await step(4100, flat); const p = await step(4100, flat); expect(p.state).toBe('CLOSED'); expect(p.exitReason).toMatch(/Stop loss/);
  });
});

describe('mark speed', () => {
  it('prices one position every 5 seconds and slows down as positions are added', () => { expect([1, 2, 4, 8].map((n) => markIntervals(30, n, 0).main)).toEqual([5000, 8000, 16_000, 32_000]); });
  it('never spends more than half of the Jupiter budget, whatever is held', () => {
    for (const rpm of [30, 60]) for (let m = 0; m <= 10; m++) for (let o = 0; o <= 40; o++) { const x = markIntervals(rpm, m, o); expect(m * 60_000 / x.main + o * 60_000 / x.others, `${rpm} ${m} ${o}`).toBeLessThanOrEqual(rpm / 2 + 1e-9); }
  });
  it('stamps a value with the time of its quote, not the time of the check', async () => {
    const a = await step(); const b = await step(1500); expect(b.markAt).toBe(a.markAt); expect(b.mark).toBe(a.mark); const c = await step(5000); expect(c.markAt).toBeGreaterThan(a.markAt!);
  });
});

describe('small win', () => {
  const small = async () => { await db.query(`update positions set recovery_policy = 'small' where id = $1`, [id]); };
  it('sells everything at once at the target and keeps the profit', async () => {
    await small(); pool.pump(1.08); expect((await step()).state).toBe('OPEN_UNRECOVERED'); pool.pump(1.12); const a = await step(); expect(a.state).toBe('CLOSED'); expect(a.held).toBe(0n); expect(a.exitReason).toMatch(/^Small win/); expect(Number(a.realized) / Number(a.cost)).toBeGreaterThan(0.1);
    expect((await db.query(`select purpose from orders where position_id = $1 and side = 'sell'`, [id])).map((x) => x.purpose)).toHaveLength(1);
  });
  it('a test account sells at its own target while the main account waits', async () => {
    await small(); await eng.ensureAccount('t-small-10', 'Ten', 'tournament', {}); const e = await eng.beginEntry({ accountId: 't-small-10', mint: MINT, symbol: 'TST', pool: null, dex: null, creator: null, decimals: 6, strategy: 'hybrid', recoveryPolicy: 'small', runnerProfile: 'balanced', sizeSol: 1, liquidityUsd: 60_000, entry: {} }); if ('rejected' in e) throw new Error(e.rejected);
    const q = await pool.quote(SOL_MINT, MINT, toLamports(1)); await eng.settleEntry(e, q, q, null); s.smallWinPct = 60; pool.pump(1.2); expect((await step()).state).toBe('OPEN_UNRECOVERED'); await step(); const x = (await eng.get(e.positionId))!; expect(x.state).toBe('CLOSED'); expect(x.exitReason).toMatch(/^Small win/);
  });
  it('follows the target in the settings', async () => { await small(); s.smallWinPct = 30; pool.pump(1.21); expect((await step()).state).toBe('OPEN_UNRECOVERED'); s.smallWinPct = 13; expect((await step()).state).toBe('CLOSED'); });
  it('keeps the normal stop loss', async () => { await small(); pool.pump(0.65); expect((await step()).exitReason).toMatch(/Stop loss/); });
});

describe('quick recovery', () => {
  const quick = async () => { await db.query(`update positions set recovery_policy = 'quick' where id = $1`, [id]); };
  const sales = async () => (await db.query(`select purpose from orders where purpose like 'recovery%' and status = 'FILLED' order by id`)).length;
  it('takes half back at 1.25x and sells the rest near cost instead of at the stop loss', async () => {
    await quick(); pool.pump(1.4); const a = await step(); expect(a.state).toBe('RECOVERY_PARTIAL'); const got = Number(a.recovered) / Number(a.cost); expect(got).toBeGreaterThan(0.49); expect(got).toBeLessThan(0.53);
    expect((await step()).held).toBe(a.held); expect(await sales()).toBe(1);
    pool.pump(0.66); const b = await step(); expect(b.state).toBe('CLOSED'); expect(b.exitReason).toMatch(/Profit protection/); expect(b.realized).toBeGreaterThan(0n);
  });
  it('recovers all capital at 1.6x and lets the rest run', async () => { await quick(); pool.pump(1.4); await step(); pool.pump(1.35); const a = await step(); expect(a.state).toBe('RUNNER_ACTIVE'); expect(a.held).toBeGreaterThan(0n); pool.pump(1.8); expect((await step()).state).toBe('RUNNER_ACTIVE'); });
  it('does not touch the normal stop loss before the first sale', async () => { await quick(); pool.pump(0.85); expect((await step()).state).toBe('OPEN_UNRECOVERED'); pool.pump(0.65); expect((await step()).exitReason).toMatch(/Stop loss/); });
  it('leaves the other policies as they were', async () => { await db.query(`update positions set recovery_policy = 'conservative' where id = $1`, [id]); pool.pump(1.45); expect((await step()).state).toBe('RECOVERY_PARTIAL'); pool.pump(0.62); expect((await step()).state).toBe('RECOVERY_PARTIAL'); });
});
