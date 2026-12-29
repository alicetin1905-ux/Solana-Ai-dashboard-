import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentRuntime } from '../src/agents/runtime.ts';
import { Llm } from '../src/agents/llm.ts';
import { type ApiDeps, buildApi } from '../src/api/server.ts';
import { BacktestService } from '../src/backtest/service.ts';
import { DEFAULT_SETTINGS } from '../src/config/settings.ts';
import { EventLog } from '../src/core/events.ts';
import { Source } from '../src/core/http.ts';
import { RateLimiter } from '../src/core/limiter.ts';
import { SettingsStore } from '../src/core/settingsStore.ts';
import { Supervisor } from '../src/core/supervisor.ts';
import { type Db, lockDir } from '../src/db/client.ts';
import type { Intel } from '../src/engines/intel.ts';
import { Universe } from '../src/engines/universe.ts';
import { PaperEngine } from '../src/execution/paperEngine.ts';
import type { PositionManager } from '../src/execution/positionManager.ts';
import { findPatterns, Learning } from '../src/learning/learning.ts';
import { classifyOutcome, filterEffectiveness, isPriceUsable } from '../src/learning/missed.ts';
import { addToken, MINT, settings, testDb } from './helpers.ts';

let db: Db; let store: SettingsStore; let learning: Learning; let app: FastifyInstance; let agents: AgentRuntime; let deps: ApiDeps;
beforeAll(async () => {
  db = await testDb(); store = new SettingsStore(db); agents = new AgentRuntime(db); const engine = new PaperEngine(db, () => store.get(), () => 60); await engine.ensureAccount('main', 'Main', 'main', {}); const u = new Universe(db, agents); const bt = new BacktestService(db, () => store.get(), () => 60);
  learning = new Learning(db, store, bt, engine, agents, new Llm()); deps = { db, u, engine, agents, store, bt, learning, events: new EventLog(db), intel: { links: async () => [] } as unknown as Intel, pm: { closeManually: async () => false } as unknown as PositionManager, webDir: '/nonexistent', status: () => ({ sources: [], tasks: [], counters: {}, startedAt: 0, now: 1, universe: 0, entriesAllowed: true }) as never };
  app = await buildApi(deps, { host: '127.0.0.1', token: '' });
});
afterAll(async () => { agents.stop(); await app.close(); });

describe('settings and governance', () => {
  it('agents cannot change settings', async () => { await expect(store.update({ stopLossPct: 90 }, 'agent:learning')).rejects.toThrow(/not allowed/); expect(store.get().stopLossPct).toBe(DEFAULT_SETTINGS.stopLossPct); });
  it('rejects unknown and out-of-range values', async () => { await expect(store.update({ liveTrading: true }, 'human:x')).rejects.toThrow(); await expect(store.update({ entrySizeSol: -1 }, 'human:x')).rejects.toThrow(); });
  it('persists with an audit trail', async () => { await store.update({ stopLossPct: 30 }, 'human:x', 'test'); const again = new SettingsStore(db); await again.load(); expect(again.get().stopLossPct).toBe(30); expect((await db.query('select * from settings_audit'))[0]).toMatchObject({ key: 'stopLossPct', old_value: 35, new_value: 30, actor: 'human:x' }); });
  it('a hypothesis changes nothing until a person approves a tested one', async () => {
    const add = async (status: string, f: string) => (await db.query(`insert into hypotheses (ts, title, problem, evidence, change, expected, status, sample_size, fingerprint) values (1,'t','p','{}','{"stopLossPct":25}','e',$1,50,$2) returning id`, [status, f]))[0]!.id as number;
    await expect(learning.decide(await add('NEEDS_MORE_DATA', 'a'), true)).rejects.toThrow(/observations/); await expect(learning.decide(await add('PROPOSED', 'b'), true)).rejects.toThrow(/Test the change/); expect(store.get().stopLossPct).toBe(30); const ok = await add('TESTED', 'c'); await learning.decide(ok, true); expect(store.get().stopLossPct).toBe(25); await expect(learning.decide(ok, false)).rejects.toThrow(/Already/);
  });
  it('never proposes to relax a security filter', () => { const f = (stage: string, code: string) => ({ stage, reason_code: code, finished: 50, ran: 40, collapsed: 1 }); expect(findPatterns([], settings(), [f('security', 'SECURITY_VERDICT'), f('security', 'EXIT_SCORE')])).toHaveLength(0); expect(findPatterns([], settings(), [f('market', 'LIQUIDITY')])[0]!.change).toEqual({ minLiquidityUsd: 12_000 }); });
  it('finds repeated round trips', () => { const t = Array.from({ length: 10 }, (_, i) => ({ strategy: 'hybrid', pnl: i < 6 ? -0.35 : 0.2, cost: 1, peak: 1.5, mult: 0.65, reason: i < 6 ? 'Stop loss: x' : 'Trail', rug: false, recovered: false, holdMin: 5 })); expect(findPatterns(t, settings(), []).map((p) => p.title)).toContain('Take capital out earlier'); });
});
describe('missed opportunities', () => { it('classifies what happened afterwards', () => { const c = (price: number, max: number, last: number, liquidity = 50_000) => classifyOutcome({ price, max, last, liquidity, liquidityAtRejection: 50_000 }); expect(c(1, 6, 4)).toBe('MAJOR_RUNNER'); expect(c(1, 6, 0.05)).toBe('RAN_THEN_COLLAPSED'); expect(c(1, 1.1, 0.9, 10)).toBe('COLLAPSED'); expect(c(1, 1.1, 0.9)).toBe('FLAT'); expect(classifyOutcome({ price: null, max: null, last: null, liquidity: null, liquidityAtRejection: null })).toBe('NO_DATA'); }); });

describe('api', () => {
  const j = { 'content-type': 'application/json', host: 'localhost:8787' }; const get = (url: string) => app.inject({ url, headers: { host: 'localhost:8787' } });
  beforeEach(async () => { await addToken(db); });
  it('serves every read endpoint', async () => { for (const p of ['health', 'status', 'metrics', 'portfolio', 'positions', 'positions?state=closed', 'ledger', 'equity', 'analytics', 'radar', `token/${MINT}`, 'agents', 'agent-events', 'agent-events?agent=risk', 'events', 'events?level=warn', 'decisions', 'security', 'wallets', 'tournament', 'missed', 'backtests', 'replays', `replay/${MINT}`, 'hypotheses', 'reports', 'settings']) { const r = await get(`/api/${p}`); expect(r.statusCode, `${p}: ${r.body.slice(0, 200)}`).toBe(200); } });
  it('writes every report', async () => { for (const kind of ['daily', 'strategy', 'security', 'rug', 'missed', 'smart_money', 'health']) { const r = await app.inject({ method: 'POST', url: '/api/reports', headers: j, payload: { kind } }); expect(r.statusCode, r.body).toBe(200); } });
  it('rejects bad input', async () => { expect((await get('/api/token/not-a-mint')).statusCode).toBe(400); expect((await get('/api/positions/abc')).statusCode).toBe(400); expect((await get(`/api/portfolio?account=x';drop`)).statusCode).toBe(404); expect((await app.inject({ method: 'PATCH', url: '/api/settings', headers: j, payload: { values: { nope: 1 } } })).statusCode).toBe(400); expect((await app.inject({ method: 'POST', url: '/api/account/reset', headers: j, payload: {} })).statusCode).toBe(400); });
  it('blocks cross-site requests and DNS rebinding', async () => { expect((await app.inject({ method: 'PATCH', url: '/api/settings', headers: { ...j, origin: 'https://evil.example' }, payload: { values: {} } })).statusCode).toBe(403); expect((await app.inject({ url: '/api/status', headers: { host: 'evil.example' } })).statusCode).toBe(403); expect((await app.inject({ method: 'POST', url: '/api/reports', headers: { host: 'localhost', 'content-type': 'text/plain' }, payload: '{}' })).statusCode).toBe(415); });
  it('serves only the exact extra host names it was given', async () => {
    const a = await buildApi(deps, { host: '127.0.0.1', token: '', allowedHosts: ['mac.example.ts.net'] }); const code = async (host: string) => (await a.inject({ url: '/api/status', headers: { host } })).statusCode;
    expect([await code('mac.example.ts.net:8443'), await code('MAC.example.ts.net'), await code('localhost:8787')]).toEqual([200, 200, 200]); expect([await code('evil.mac.example.ts.net'), await code('mac.example.ts.net.evil.com'), await code('evil.com')]).toEqual([403, 403, 403]);
    const post = async (origin: string) => (await a.inject({ method: 'PATCH', url: '/api/settings', headers: { host: 'mac.example.ts.net:8443', origin, 'content-type': 'application/json' }, payload: '{"nope":1}' })).statusCode; expect(await post('https://evil.com')).toBe(403); expect(await post('https://mac.example.ts.net:8443')).toBe(400); await a.close();
  });
  it('requires a token off loopback', async () => { await expect(buildApi(deps, { host: '0.0.0.0', token: '' })).rejects.toThrow(/API_TOKEN/); const a = await buildApi(deps, { host: '0.0.0.0', token: 'a-long-enough-token' }); expect((await a.inject({ url: '/api/status' })).statusCode).toBe(401); expect((await a.inject({ url: '/api/status', headers: { authorization: 'Bearer a-long-enough-token' } })).statusCode).toBe(200); await a.close(); });
  it('has no route that could trade, sign or take a key', () => { expect(app.printRoutes()).not.toMatch(/key|sign|wallet\/|live|swap|send/i); });
});

describe('reliability', () => {
  it('serves urgent work first and respects the budget', async () => { const l = new RateLimiter(600, 1); const out: number[] = []; await l.acquire(5); await Promise.all([5, 3, 0].map((p) => l.acquire(p).then(() => { out.push(p); }))); expect(out).toEqual([0, 3, 5]); });
  it('gives up waiting after its deadline', async () => { const l = new RateLimiter(1, 1); await l.acquire(0); await expect(l.acquire(0, 30)).rejects.toThrow(/queue wait/); });
  it('retries, then reports itself down', async () => { const f = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('x', { status: 503 })); const s = new Source('t', 6000, true); await expect(s.json('http://x', { priority: 0, retries: 1 })).rejects.toThrow(/503/); expect(f).toHaveBeenCalledTimes(2); for (let i = 0; i < 4; i++) await s.json('http://x', { priority: 0, retries: 0 }).catch(() => {}); expect(s.health().status).toBe('down'); f.mockImplementation(async () => new Response('{"a":1}')); await s.json('http://x', { priority: 0 }); expect(s.health().status).toBe('ok'); f.mockRestore(); });
  it('a failing task keeps running and never overlaps', async () => { let n = 0; let active = 0; let most = 0; const errs: string[] = []; const s = new Supervisor((t) => { errs.push(t); }); s.add('x', 5, async () => { active++; most = Math.max(most, active); await new Promise((r) => { setTimeout(r, 10); }); active--; if (n++ === 0) throw new Error('boom'); }); await new Promise((r) => { setTimeout(r, 120); }); await s.stop(); expect(n).toBeGreaterThan(2); expect(most).toBe(1); expect(errs).toEqual(['x']); });
});

describe('data directory lock', () => {
  it('refuses a second live process and recovers from a crashed one', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lab-')); const f = join(dir, 'lab.lock');
    writeFileSync(f, String(process.ppid)); expect(() => lockDir(dir)).toThrow(/in use by process/);
    writeFileSync(f, '999999999'); const unlock = lockDir(dir); unlock(); lockDir(dir)();
  });
});

it('ignores the displayed price of an emptied pool', () => { expect(isPriceUsable(0)).toBe(false); expect(isPriceUsable(20_000)).toBe(true); expect(isPriceUsable(null)).toBe(true); });

describe('learning from every account', () => {
  const add = async (account: string, mint: string, strategy: string, pnl: number, o: { liq?: number; verdict?: string } = {}) => {
    await db.query(`insert into tokens (mint, symbol, name, first_seen_at, updated_at) values ($1,'X','X',0,0) on conflict do nothing`, [mint]);
    await db.query(`insert into accounts (id, name, kind, config, initial_lamports, cash_lamports, peak_equity_lamports, created_at) values ($1,$1,'tournament','{}',1,1,1,1) on conflict do nothing`, [account]);
    await db.query(`insert into positions (account_id, mint, symbol, strategy, state, recovery_policy, runner_profile, decimals, opened_at, closed_at, updated_at, size_lamports, cost_lamports, realized_lamports, entry, exit_reason) values ($1,$2,'X',$3,'CLOSED','balanced','balanced',6,1,2,2,1e9,1e9,$4,$5::jsonb,'Stop loss: x')`,
      [account, mint, strategy, pnl * 1e9, JSON.stringify({ ageMs: 3_600_000, frame: { liquidityUsd: o.liq ?? 80_000, vol5m: 50_000 }, security: { verdict: o.verdict ?? 'PASS', score: 90 } })]);
  };
  it('counts a coin once, prefers the main account and skips what today would be refused', async () => {
    await add('t-a', 'm1', 'hybrid', -0.4); await add('main', 'm1', 'hybrid', -0.3); await add('t-b', 'm1', 'first_pullback', -0.2); await add('t-a', 'm2', 'hybrid', 0.5); await add('t-a', 'm3', 'hybrid', 1, { liq: 100 }); await add('t-a', 'm4', 'hybrid', 1, { verdict: 'UNKNOWN' });
    const x = await learning.comparableTrades(); expect(x.total).toBe(6); expect(x.coins.map((t) => t.pnl).sort()).toEqual([-0.3, 0.5]); expect(x.byStrategy).toHaveLength(3); await learning.run(); expect(agents.list().find((a) => a.id === 'learning')!.lastOutput).toMatch(/6 finished trade\(s\) in all accounts, 2 coin/);
  });
  it('writes the daily reports a day after the first start, however often it restarted', async () => {
    await db.query('delete from reports'); await db.query('update accounts set created_at = 1000000'); const day = 86_400_000; expect(await learning.dailyReports(1_000_000 + day - 1)).toBe(false); expect(await learning.dailyReports(1_000_000 + day)).toBe(true); expect((await db.query('select count(*)::int n from reports'))[0]!.n).toBe(4); expect(await learning.dailyReports(Date.now())).toBe(false);
  });
  it('leaves impossible peaks out of the filter results', async () => {
    const rej = (mint: string, max: number) => db.query(`insert into rejections (mint, strategy, ts, stage, reason, reason_code, market, price_usd, max_price_usd) values ($1,'x',1,'market','r','PEAKTEST','{}',1,$2)`, [mint, max]); await rej('p1', 3); await rej('p2', 166_559); const f = (await filterEffectiveness(db)).find((r) => r.reason_code === 'PEAKTEST')!; expect(f).toMatchObject({ total: 2, best_peak: 3, median_peak: 3 });
    expect(classifyOutcome({ price: 1, max: 166_559, last: 1, liquidity: 50_000, liquidityAtRejection: 50_000 })).toBe('NO_DATA');
  });
});
