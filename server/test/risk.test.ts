import { describe, expect, it } from 'vitest';
import { evaluateRisk, type RiskInput } from '../src/engines/risk.ts';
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
