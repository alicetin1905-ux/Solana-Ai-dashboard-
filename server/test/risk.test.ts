import { lowestLiquidity, trialRules } from '../src/engines/tournament.ts';
import { describe, expect, it } from 'vitest';
import { evaluateRisk, lossPauseUntil, type RiskInput } from '../src/engines/risk.ts';
import { exitOk, frame, report, settings, signal } from './helpers.ts';

const base = (o: Partial<RiskInput> = {}): RiskInput => ({ now: 1_000_000, settings: settings(), strategy: 'momentum_breakout', signal: signal(), security: report(), exit: exitOk(), frame: frame(), ageMs: 3_600_000, sizeSol: 1, account: { availableSol: 100, equitySol: 100, atRiskSol: 0, openPositions: 0, realized24hSol: 0, drawdownPct: 0, sameCreatorOpen: 0, alreadyHolding: false, lastClosedAt: null }, system: { degradedCritical: [], killSwitch: false }, ...o });
const failed = (i: RiskInput) => { const r = evaluateRisk(i); expect(r.approved).toBe(false); return r.gates.filter((g) => !g.pass).map((g) => g.code); };
const acc = (o: Partial<RiskInput['account']>) => base({ account: { ...base().account, ...o } });

describe('risk gates', () => {
  it('approves when everything holds', () => { expect(evaluateRisk(base()).approved).toBe(true); });
  it('security vetoes regardless of a perfect signal', () => { for (const v of ['REJECT', 'UNKNOWN', 'DATA_DEGRADED'] as const) expect(failed(base({ signal: signal({ score: 100 }), security: report({ verdict: v, score: 100 }) }))).toEqual(['SECURITY_VERDICT']); });
  it('no report or no quote is not a pass', () => { expect(failed(base({ security: null }))).toContain('SECURITY_VERDICT'); expect(failed(base({ exit: null }))).toEqual(expect.arrayContaining(['EXIT_SCORE', 'SELL_ROUTE', 'ROUND_TRIP'])); });
  it('price up but poor exit is refused', () => { expect(failed(base({ frame: frame({ change5m: 90 }), exit: exitOk({ score: 20, roundTripLossPct: 30 }) }))).toEqual(['EXIT_SCORE', 'ROUND_TRIP']); });
  it('stale or missing data is refused', () => { expect(failed(base({ frame: frame({ ts: 1_000_000 - 200_000 }) }))).toEqual(['DATA_FRESH']); expect(failed(base({ frame: frame({ liquidityUsd: null }) }))).toEqual(['LIQUIDITY']); expect(failed(base({ ageMs: null }))).toEqual(['MIN_AGE', 'MAX_AGE']); expect(failed(base({ security: report({ ts: 0 }) }))).toEqual(['SECURITY_FRESH']); });
  it('enforces portfolio limits', () => {
    expect(failed(acc({ openPositions: 8 }))).toEqual(['MAX_POSITIONS']); expect(failed(acc({ atRiskSol: 19.5 }))).toEqual(['EXPOSURE']); expect(failed(acc({ realized24hSol: -5 }))).toEqual(['DAILY_LOSS']); expect(failed(acc({ drawdownPct: 25 }))).toEqual(['DRAWDOWN']);
    expect(failed(acc({ sameCreatorOpen: 1 }))).toEqual(['CREATOR_EXPOSURE']); expect(failed(acc({ alreadyHolding: true }))).toEqual(['ALREADY_HELD']); expect(failed(acc({ availableSol: 1 }))).toEqual(['CAPITAL']); expect(failed(acc({ lastClosedAt: 900_000 }))).toEqual(['COOLDOWN']);
  });
  it('kill switch and degraded sources stop entries', () => { expect(failed(base({ system: { killSwitch: true, degradedCritical: ['jupiter'] } }))).toEqual(['KILL_SWITCH', 'SOURCES']); });
});

describe('tournament-only rules', () => {
  it('do nothing for accounts without them', () => { expect(evaluateRisk(base({ alpha: 1, account: { ...base().account, lossPauseUntil: 9e15 } })).approved).toBe(true); });
  it('a minimum alpha refuses low and missing scores', () => { const rules = { minAlpha: 55 }; expect(failed(base({ rules, alpha: 54 }))).toEqual(['MIN_ALPHA']); expect(failed(base({ rules, alpha: null }))).toEqual(['MIN_ALPHA']); expect(evaluateRisk(base({ rules, alpha: 55 })).approved).toBe(true); expect(failed(base({ rules, alpha: 99, security: report({ verdict: 'REJECT' }) }))).toEqual(['SECURITY_VERDICT']); });
  it('a liquidity limit of its own replaces the setting and nothing else', () => {
    const s = settings({ minLiquidityUsd: 100_000 }); const f = frame({ liquidityUsd: 95_000 }); const rules = trialRules('t-small-90k'); expect(failed(base({ settings: s, frame: f }))).toEqual(['LIQUIDITY']); expect(evaluateRisk(base({ settings: s, frame: f, rules })).approved).toBe(true);
    expect(failed(base({ settings: s, frame: frame({ liquidityUsd: 89_000 }), rules }))).toEqual(['LIQUIDITY']); expect(failed(base({ settings: s, frame: f, rules, security: report({ verdict: 'REJECT' }) }))).toEqual(['SECURITY_VERDICT']);
    expect(lowestLiquidity({ minLiquidityUsd: 100_000, tournamentEnabled: true })).toBe(90_000); expect(lowestLiquidity({ minLiquidityUsd: 100_000, tournamentEnabled: false })).toBe(100_000); expect(lowestLiquidity({ minLiquidityUsd: 50_000, tournamentEnabled: true })).toBe(50_000); expect(trialRules('main')).toBeUndefined();
  });
  it('two quick losses pause buying for an hour', () => {
    const M = 60_000; const x = (closed_at: number, loss = true) => ({ closed_at, loss }); expect(lossPauseUntil([x(100 * M), x(50 * M)])).toBe(160 * M); expect(lossPauseUntil([x(100 * M), x(39 * M)])).toBeNull(); expect(lossPauseUntil([x(100 * M), x(99 * M, false)])).toBeNull(); expect(lossPauseUntil([x(1)])).toBeNull();
    const i = base({ rules: { lossPause: true } }); expect(failed({ ...i, account: { ...i.account, lossPauseUntil: i.now + 1 } })).toEqual(['LOSS_PAUSE']); expect(evaluateRisk({ ...i, account: { ...i.account, lossPauseUntil: i.now } }).approved).toBe(true);
  });
});
