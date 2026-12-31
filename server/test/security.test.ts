import { describe, expect, it } from 'vitest';
import { assessExtension, evaluateSecurity } from '../src/engines/security.ts';
import { frame, MINT, POOL, rug, secInput, WALLET, exitOk } from './helpers.ts';

const oc = (o: object) => { const b = secInput().onchain; return { ...b, data: { ...b.data!, ...o } }; };
describe('security engine', () => {
  it('passes a clean token', () => { const r = evaluateSecurity(secInput()); expect(r.rejectionReason).toBeNull(); expect(r.verdict).toBe('PASS'); expect(r.verifiedFacts.length).toBeGreaterThan(2); });
  it('rejects a live mint or freeze authority', () => { for (const k of ['mintAuthority', 'freezeAuthority']) expect(evaluateSecurity(secInput({ onchain: oc({ [k]: WALLET }) })).verdict).toBe('REJECT'); });
  it('never passes when a source failed', () => {
    for (const k of ['onchain', 'rug'] as const) { const r = evaluateSecurity(secInput({ [k]: { ok: false, data: null, at: null, error: 'timeout' } })); expect(r.verdict).toBe('DATA_DEGRADED'); expect(r.rejectionReason).toMatch(/timeout/); }
  });
  it('is UNKNOWN when a source answered without the required data', () => { expect(evaluateSecurity(secInput({ rug: { ok: true, data: null, at: 1 } })).verdict).toBe('UNKNOWN'); expect(evaluateSecurity(secInput({ exit: null })).verdict).toBe('UNKNOWN'); expect(evaluateSecurity(secInput({ frame: frame({ liquidityUsd: null }) })).verdict).toBe('UNKNOWN'); });
  it('rejects when a buy exists but selling has no route', () => { const r = evaluateSecurity(secInput({ exit: exitOk({ sellRouteAvailable: false }) })); expect(r.verdict).toBe('REJECT'); expect(r.rejectionReason).toMatch(/sell route/i); });
  it('a critical failure outranks missing data', () => { expect(evaluateSecurity(secInput({ onchain: oc({ mintAuthority: WALLET }), rug: { ok: false, data: null, at: null, error: 'x' } })).verdict).toBe('REJECT'); });
  it('does not claim a lock it cannot see', () => { const r = evaluateSecurity(secInput({ pool: 'other' })); const c = r.checks.find((x) => x.id === 'lp_lock')!; expect(c.status).toBe('unknown'); expect(c.detail).toMatch(/not assumed to be locked/); });
  it('vetoes withdrawable liquidity on young tokens and on tokens of unknown age', () => {
    const mk = rug().markets![0]!; const run = (ageMs: number | null, marketType = mk.marketType) => evaluateSecurity(secInput({ ageMs, rug: { ok: true, at: 1, data: rug({ markets: [{ ...mk, marketType, lp: { lpLockedPct: 0 } }] }) } }));
    expect(run(600_000).verdict).toBe('REJECT'); expect(run(null).verdict).toBe('REJECT'); expect(run(30 * 86_400_000).verdict).toBe('CAUTION'); expect(run(600_000, 'orca_whirlpool').verdict).not.toBe('PASS');
  });
  it('never gives PASS while the liquidity lock is unknown', () => { expect(evaluateSecurity(secInput({ pool: 'other' })).verdict).toBe('CAUTION'); });
  it('flags unlocked liquidity and withdrawals', () => {
    const mk = rug().markets![0]!; expect(evaluateSecurity(secInput({ rug: { ok: true, at: 1, data: rug({ markets: [{ ...mk, lp: { lpLockedPct: 5 } }] }) } })).checks.find((c) => c.id === 'lp_lock')!.status).toBe('fail');
    const h = [frame({ ts: 700_000 }), frame({ ts: 800_000 }), frame({ liquidityUsd: 30_000 })]; expect(evaluateSecurity(secInput({ frame: h[2]!, history: h })).verdict).toBe('REJECT');
  });
  it('spots honeypots and wash trading', () => { expect(evaluateSecurity(secInput({ frame: frame({ sells1h: 0 }) })).verdict).toBe('REJECT'); const w = evaluateSecurity(secInput({ frame: frame({ traders5m: 8 }) })); expect(w.checks.find((c) => c.id === 'wash')!.status).toBe('fail'); expect(w.verdict).not.toBe('PASS'); });
  it('excludes pool accounts from concentration', () => {
    const top = [{ address: 'va', owner: POOL, pct: 80, insider: false }, ...rug().topHolders!]; expect(evaluateSecurity(secInput({ rug: { ok: true, at: 1, data: rug({ topHolders: top }) } })).verdict).toBe('PASS');
    expect(evaluateSecurity(secInput({ rug: { ok: true, at: 1, data: rug({ topHolders: [{ address: 'x', owner: 'whale', pct: 60, insider: false }] }) } })).verdict).toBe('REJECT');
  });
  it('judges Token-2022 extensions by what they can do', () => {
    expect(assessExtension('permanentDelegate', { delegate: WALLET }).severity).toBe('critical'); expect(assessExtension('permanentDelegate', { delegate: null }).status).toBe('ok'); expect(assessExtension('transferHook', { programId: MINT }).status).toBe('fail');
    expect(assessExtension('transferFeeConfig', { newerTransferFee: { transferFeeBasisPoints: 5000 } }).severity).toBe('critical'); expect(assessExtension('metadataPointer').status).toBe('ok'); expect(assessExtension('somethingNew').status).toBe('warn');
  });
  it('does not trust a huge value with almost nothing in the pool and nobody behind it', () => {
    const v = (liquidityUsd: number, mcapUsd: number, hasSocials: boolean) => evaluateSecurity(secInput({ hasSocials, frame: frame({ liquidityUsd, mcapUsd }), history: [frame({ liquidityUsd, mcapUsd })] })); const id = (r: ReturnType<typeof v>) => r.checks.find((c) => c.id === 'mcap_support')!.status;
    // Observed on 30 and 31 December 2026: DOF lost 86% in one step, the others were built the same way.
    for (const [l, m] of [[425_087, 42_824_919], [1_642_520, 645_223_910], [2_969_440, 2_119_639_396], [1_032_863, 254_433_826]] as const) { const r = v(l, m, false); expect(r.verdict).toBe('CAUTION'); expect(id(r)).toBe('fail'); }
    expect(id(v(425_087, 42_824_919, true))).toBe('warn'); expect(v(76_579, 1_304_427, false).verdict).toBe('PASS'); expect(v(102_676, 1_465_920, false).verdict).toBe('PASS');
  });
});
