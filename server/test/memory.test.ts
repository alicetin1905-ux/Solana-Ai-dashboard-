import { beforeEach, describe, expect, it } from 'vitest';
import type { WalletLink } from '../../shared/types.ts';
import type { RugReport } from '../src/adapters/rugcheck.ts';
import { AgentRuntime } from '../src/agents/runtime.ts';
import { EventLog } from '../src/core/events.ts';
import type { Db } from '../src/db/client.ts';
import { scoreCreator } from '../src/engines/creatorScore.ts';
import { Intel } from '../src/engines/intel.ts';
import { evaluateSecurity } from '../src/engines/security.ts';
import { Universe } from '../src/engines/universe.ts';
import { COLLAPSE } from '../src/execution/positionManager.ts';
import { addToken, secInput, settings, testDb } from './helpers.ts';

let db: Db; let intel: Intel;
beforeEach(async () => { db = await testDb(); const agents = new AgentRuntime(db); intel = new Intel(db, new Universe(db, agents), agents, new EventLog(db), () => settings()); });
const holders = (...xs: [string, boolean][]) => ({ topHolders: xs.map(([owner, insider]) => ({ address: `a-${owner}`, owner, pct: 5, insider })), markets: [], knownAccounts: {} }) as unknown as RugReport;

describe('rug memory', () => {
  it('recognises the creator and linked wallets of a collapsed token, not its ordinary holders', async () => {
    await addToken(db, 'rug1'); await intel.rememberRug('rug1', 'maker', 'Liquidity collapsed', holders(['ins', true], ['bot', false]));
    expect(await intel.rugMemory('new', 'maker', null, [])).toEqual({ known: 1, creatorTokens: 1, wallets: 0 });
    expect(await intel.rugMemory('new', 'other', holders(['ins', true], ['bot', true]), [])).toEqual({ known: 1, creatorTokens: 0, wallets: 1 });
    expect(await intel.rugMemory('new', null, null, [{ kind: 'creator_distribution', a: 'x', b: 'maker' } as WalletLink])).toMatchObject({ creatorTokens: 0, wallets: 1 });
    expect(await intel.rugMemory('rug1', 'maker', null, [])).toEqual({ known: 1, creatorTokens: 0, wallets: 0 });
  });
  it('can only make the verdict stricter', () => {
    const v = (creatorTokens: number, wallets: number) => evaluateSecurity(secInput({ memory: { known: 3, creatorTokens, wallets } })); const plain = evaluateSecurity(secInput()); expect(plain.verdict).toBe('PASS'); expect(v(0, 0)).toMatchObject({ verdict: 'PASS', score: plain.score }); expect(v(1, 0).verdict).toBe('CAUTION'); expect(v(0, 1).score).toBe(plain.score - 12);
  });
  it('tells a collapse from an ordinary stop loss', () => { for (const x of ['Liquidity collapsed 51% from its peak', 'No sell route for 10 minutes', 'Stop loss: exit value is 98.6% below cost', 'Security veto: Known rug flag: RugCheck has marked this token as rugged']) expect(x).toMatch(COLLAPSE); for (const x of ['Stop loss: exit value is 41% below cost', 'No sell route for 65 s', 'Fell 66.3% from its peak, trailing distance is 50.6%']) expect(x).not.toMatch(COLLAPSE); });
});

describe('creator with little history', () => {
  const c = (o: object) => scoreCreator({ wallet: 'w', now: 1e12, launches: 1, migrations: 1, tokens: [], rugHistoryReported: false, balancePct: 0, soldObserved: null, fundingSource: null, insiderPct: null, ...o });
  it('is marked as little known instead of good', () => { expect(c({})).toMatchObject({ score: 75, limited: true }); expect(c({ launches: 20 }).limited).toBe(false); expect(c({ rugHistoryReported: true })).toMatchObject({ limited: false }); });
});
