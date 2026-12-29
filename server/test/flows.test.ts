import { describe, expect, it } from 'vitest';
import type { AgentEvent, PortfolioDto, PositionDto, SystemEvent, SystemStatus } from '../../shared/types.ts';
import { arc, type Box, flowsBetween, LINKS, route, type Snapshot, TILES, trafficBetween } from '../../web/src/flows.ts';

const NOW = 1_000_000;
const status = (counters: Record<string, number>, rug = 1, startedAt = 1) => ({ startedAt, counters, sources: [{ name: 'rugcheck', lastOkAt: rug }] }) as unknown as SystemStatus;
const base: Snapshot = { status: status({ frames: 5, evaluations: 5 }), feed: [], events: [], positions: [], portfolio: null };
const agent = (e: Partial<AgentEvent>): AgentEvent => ({ id: 1, ts: NOW, agent: 'alpha', state: 'Analyzing', task: 't', conclusion: 'c', confidence: null, engine: 'rules', mint: null, to: null, decision: null, refs: [], ...e });
const one = (e: Partial<AgentEvent>) => flowsBetween(base, { ...base, feed: [agent(e)] }, NOW).map((f) => `${f.from}>${f.to} ${f.tone}`);

describe('overview pulses', () => {
  it('shows nothing when nothing moved, or when there is no earlier state', () => {
    expect(flowsBetween(base, { ...base }, NOW)).toEqual([]);
    expect(flowsBetween(base, { ...base, status: status({ frames: 5, evaluations: 5 }) }, NOW)).toEqual([]);
    expect(flowsBetween({ ...base, status: null, positions: null }, { ...base, positions: [{ id: 1, markAt: 9 } as PositionDto] }, NOW)).toEqual([]);
  });
  it('reports counters that went up, but not across a server restart', () => {
    const next = { ...base, status: status({ frames: 8, evaluations: 6 }, 2) };
    expect(flowsBetween(base, next, NOW).map((f) => [f.from, f.to, f.label])).toEqual([['sources', 'radar', '3 price updates'], ['radar', 'candidates', '1 token scored'], ['sources', 'security', 'RugCheck answered']]);
    expect(flowsBetween(base, { ...base, status: status({ frames: 80 }, 9, 2) }, NOW)).toEqual([]);
  });
  it('routes agent messages to the tile of the recipient', () => {
    expect(one({ to: 'security' })).toEqual(['candidates>security data']);
    expect(one({ agent: 'security', to: 'risk', decision: 'VETO' })).toEqual(['security>risk warn']);
    expect(one({ agent: 'entry', to: 'recovery', decision: 'ENTER' })).toEqual(['risk>positions good']);
    expect(one({ agent: 'entry', decision: 'FAILED' })).toEqual(['risk>log bad']);
    expect(one({ agent: 'risk', to: 'entry', decision: 'APPROVE' })).toEqual(['risk>log good']);
    expect(one({ agent: 'recovery', decision: 'RECOVERY' })).toEqual(['positions>portfolio good']);
  });
  it('ignores messages already seen and old ones loaded from history', () => {
    const e = agent({}); expect(flowsBetween({ ...base, feed: [e] }, { ...base, feed: [e] }, NOW)).toEqual([]);
    expect(one({ ts: NOW - 60_000 })).toEqual([]);
  });
  it('sends warnings to alerts and leaves information out', () => {
    const ev = (level: SystemEvent['level'], type: string): SystemEvent => ({ id: 1, ts: NOW, level, type, message: 'm', mint: null });
    expect(flowsBetween(base, { ...base, events: [ev('critical', 'CREATOR_SELL')] }, NOW)).toEqual([{ from: 'security', to: 'alerts', tone: 'bad', label: 'm' }]);
    expect(flowsBetween(base, { ...base, events: [ev('info', 'STARTED')] }, NOW)).toEqual([]);
  });
  it('reports new exit values and closed trades', () => {
    const pos = (markAt: number) => [{ id: 1, symbol: 'AAA', markAt } as PositionDto]; const pf = (closedPositions: number, realizedSol: number) => ({ closedPositions, realizedSol }) as PortfolioDto;
    expect(flowsBetween({ ...base, positions: pos(1), portfolio: pf(0, 0) }, { ...base, positions: pos(2), portfolio: pf(1, -0.2) }, NOW).map((f) => `${f.to} ${f.tone} ${f.label}`)).toEqual(['portfolio data New exit value for AAA', 'results bad 1 trade closed']);
  });
});

describe('3D overview particles', () => {
  const st = (work: SystemStatus['work'], requests: number, errors = 0, lastOkAt = 1, startedAt = 1) => ({ startedAt, counters: {}, work, sources: [{ name: 'jupiter', requests, errors, rateLimited: 0, lastOkAt }] }) as unknown as SystemStatus;
  const from = { ...base, status: st({ alpha: 5, discovery: 1 }, 10) }; const go = (next: SystemStatus) => trafficBetween(from, { ...from, status: next }, NOW).map((x) => `${x.from}>${x.to} ${x.n}`);
  it('stay away when no counter moved, when a request failed, and after a restart', () => {
    expect(go(st({ alpha: 5, discovery: 1 }, 10))).toEqual([]); expect(go(st({ alpha: 5, discovery: 1 }, 11, 1))).toEqual([]); expect(go(st({ alpha: 50 }, 90, 0, 9, 2))).toEqual([]);
  });
  it('match the work that was really done', () => { expect(go(st({ alpha: 8, discovery: 3 }, 12))).toEqual(['source:jupiter>market 2', 'discovery>market 2', 'market>alpha 3', 'alpha>market 3']); });
  it('carry each new agent message once, with its real recipient', () => {
    const e = agent({ agent: 'security', to: 'risk', decision: 'VETO' }); expect(trafficBetween(base, { ...base, feed: [e] }, NOW)).toMatchObject([{ from: 'security', to: 'risk', n: 1, tone: 'warn', kind: 'message' }]);
    expect(trafficBetween({ ...base, feed: [e] }, { ...base, feed: [e] }, NOW)).toEqual([]); expect(trafficBetween(base, { ...base, feed: [agent({ ts: NOW - 60_000 })] }, NOW)).toEqual([]);
  });
});

describe('overview lines', () => {
  const layouts = [2, 4].map((cols) => ({ cols, gap: cols === 2 ? 14 : 32 }));
  it.each(layouts)('never cross a tile with $cols columns, for every pair', ({ cols, gap }) => {
    const box = (i: number): Box => { const col = i % cols; const row = Math.floor(i / cols); return { col, row, x: col * (200 + gap), y: row * (150 + gap), w: 200, h: 150 }; }; const all = TILES.map((_, i) => box(i)); const hits: string[] = [];
    for (const [i, a] of all.entries()) for (const [j, b] of all.entries()) { if (i === j) continue; for (const lane of cols === 2 ? [0] : [-2, 0, 2]) { const p = route(a, b, gap, lane);
      for (let k = 1; k < p.length; k++) for (const t of all) { const [x1, y1] = p[k - 1]!; const [x2, y2] = p[k]!; if (Math.max(x1, x2) > t.x + 1 && Math.min(x1, x2) < t.x + t.w - 1 && Math.max(y1, y2) > t.y + 1 && Math.min(y1, y2) < t.y + t.h - 1) hits.push(`${TILES[i]}>${TILES[j]} lane ${lane}`); } } }
    expect(hits).toEqual([]);
  });
  it('connect every tile', () => { expect(TILES.filter((t) => !LINKS.some((l) => l.includes(t)))).toEqual([]); });
  it('keep their ends when drawn as an arc', () => { const p = route({ col: 0, row: 0, x: 0, y: 0, w: 10, h: 10 }, { col: 1, row: 0, x: 40, y: 0, w: 10, h: 10 }, 30, 0); const a = arc(p, () => 1); expect(a[0]).toEqual(p[0]); expect(a.at(-1)).toEqual(p.at(-1)); expect(a.length).toBeGreaterThan(2); });
});
