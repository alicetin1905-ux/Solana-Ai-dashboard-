import type { AgentEvent, AgentId, PortfolioDto, PositionDto, SystemEvent, SystemStatus } from '../../shared/types.ts';

export const TILES = ['sources', 'radar', 'security', 'portfolio', 'creators', 'candidates', 'risk', 'positions', 'log', 'wallets', 'alerts', 'results'] as const;
export type TileId = (typeof TILES)[number];
export type Tone = 'data' | 'good' | 'warn' | 'bad' | 'ai';
export interface Flow { from: TileId; to: TileId; tone: Tone; label: string }
export interface Snapshot { status: SystemStatus | null; feed: AgentEvent[]; events: SystemEvent[]; positions: PositionDto[] | null; portfolio: PortfolioDto | null }

const HOME: Record<AgentId, TileId> = { discovery: 'radar', alpha: 'candidates', creator: 'creators', smart_money: 'wallets', security: 'security', risk: 'risk', entry: 'risk', recovery: 'positions', runner: 'positions', learning: 'results', reporting: 'results' };
/** Connections that are always drawn. Anything else gets its line only while data is moving. */
export const LINKS: [TileId, TileId][] = [['sources', 'radar'], ['sources', 'security'], ['radar', 'candidates'], ['wallets', 'candidates'], ['candidates', 'security'], ['creators', 'security'], ['security', 'risk'], ['risk', 'positions'], ['positions', 'portfolio'], ['positions', 'results'], ['security', 'alerts'], ['positions', 'alerts'], ['creators', 'log'], ['wallets', 'log'], ['radar', 'log']];
const STALE = 10_000;
const n = (x: number, one: string) => `${x} ${one}${x === 1 ? '' : 's'}`;

function fromAgent(e: AgentEvent): Flow {
  const from = HOME[e.agent]; const label = e.conclusion ?? e.task;
  const tone: Tone = e.state === 'Error' || e.decision === 'FAILED' ? 'bad' : e.decision === 'VETO' ? 'warn' : /^(APPROVE|ENTER|PASS)$/.test(e.decision ?? '') ? 'good' : e.engine === 'llm' ? 'ai' : 'data';
  if (e.decision && (e.agent === 'recovery' || e.agent === 'runner')) return { from, to: 'portfolio', tone: 'good', label };
  const to = e.to ? HOME[e.to] : 'log';
  return { from, to: to === from ? 'log' : to, tone, label };
}
const origin = (type: string): TileId => (/^(SECURITY_|CREATOR_|NO_SELL)/.test(type) ? 'security' : /^(LIQUIDITY_|MARK_|SELL_|TRADE_|CAPITAL_|RESTART_|ACCOUNT_)/.test(type) ? 'positions' : type === 'ENTRY_ERROR' ? 'risk' : 'sources');

/**
 * What moved between two states of the store. A pulse on the board exists only if this returned it,
 * so nothing is ever drawn on a timer. Without an earlier state there is no movement to report.
 */
export function flowsBetween(prev: Snapshot, next: Snapshot, now: number): Flow[] {
  const out: Flow[] = [];
  if (prev.status && next.status && prev.status !== next.status && prev.status.startedAt === next.status.startedAt) {
    const up = (k: string) => (next.status!.counters[k] ?? 0) - (prev.status!.counters[k] ?? 0); const f = up('frames'); const e = up('evaluations');
    if (f > 0) out.push({ from: 'sources', to: 'radar', tone: 'data', label: n(f, 'price update') });
    if (e > 0) out.push({ from: 'radar', to: 'candidates', tone: 'data', label: `${n(e, 'token')} scored` });
    const at = (s: SystemStatus) => s.sources.find((x) => x.name === 'rugcheck')?.lastOkAt ?? 0;
    if (at(next.status) > at(prev.status)) out.push({ from: 'sources', to: 'security', tone: 'data', label: 'RugCheck answered' });
  }
  if (prev.feed !== next.feed) { const seen = new Set(prev.feed.map((e) => e.id ?? `${e.ts}${e.agent}`)); for (const e of next.feed) if (!seen.has(e.id ?? `${e.ts}${e.agent}`) && now - e.ts < STALE) out.push(fromAgent(e)); }
  if (prev.events !== next.events) { const seen = new Set(prev.events.map((e) => e.id ?? `${e.ts}${e.type}`)); for (const e of next.events) if (e.level !== 'info' && !seen.has(e.id ?? `${e.ts}${e.type}`) && now - e.ts < STALE) out.push({ from: origin(e.type), to: 'alerts', tone: e.level === 'critical' ? 'bad' : 'warn', label: e.message }); }
  if (prev.positions && next.positions && prev.positions !== next.positions) { const old = new Map(prev.positions.map((p) => [p.id, p.markAt ?? 0])); const m = next.positions.filter((p) => old.has(p.id) && (p.markAt ?? 0) > old.get(p.id)!); if (m.length) out.push({ from: 'positions', to: 'portfolio', tone: 'data', label: `New exit value for ${m.length === 1 ? m[0]!.symbol : n(m.length, 'position')}` }); }
  if (prev.portfolio && next.portfolio) { const c = next.portfolio.closedPositions - prev.portfolio.closedPositions; if (c > 0) out.push({ from: 'positions', to: 'results', tone: next.portfolio.realizedSol >= prev.portfolio.realizedSol ? 'good' : 'bad', label: `${n(c, 'trade')} closed` }); }
  return out;
}

export interface Box { x: number; y: number; w: number; h: number; col: number; row: number }
export type Pt = [number, number];
/** Routes a connection through the gaps between tiles, never across a tile. `lane` keeps parallel lines apart. */
export function route(a: Box, b: Box, gap: number, lane: number): Pt[] {
  const mid = (o: Box, k: 'x' | 'y') => (k === 'x' ? o.x + o.w / 2 : o.y + o.h / 2); const off = lane * Math.min(4, gap / 6);
  if (a.row === b.row && Math.abs(a.col - b.col) === 1) { const y = mid(a, 'y') + off * 2; return a.col < b.col ? [[a.x + a.w, y], [b.x, y]] : [[a.x, y], [b.x + b.w, y]]; }
  if (a.col === b.col && Math.abs(a.row - b.row) === 1) { const x = mid(a, 'x') + off * 2; return a.row < b.row ? [[x, a.y + a.h], [x, b.y]] : [[x, a.y], [x, b.y + b.h]]; }
  // same column: use the gap on its left when there is one
  const left = a.col < b.col || (a.col === b.col && b.col > 0); const gx = left ? b.x - gap / 2 + off : b.x + b.w + gap / 2 + off; const ey = mid(b, 'y') + off * 3; const end: Pt = [left ? b.x : b.x + b.w, ey];
  const touches = a.col === b.col || Math.abs(a.col - b.col) === 1;
  if (touches) { const sx = gx > mid(a, 'x') ? a.x + a.w : a.x; const sy = mid(a, 'y') + off * 3; return [[sx, sy], [gx, sy], [gx, ey], end]; }
  const down = b.row > a.row || (b.row === a.row && a.row === 0); const sx = mid(a, 'x') + off * 3; const gy = down ? a.y + a.h + gap / 2 + off : a.y - gap / 2 + off;
  return [[sx, down ? a.y + a.h : a.y], [sx, gy], [gx, gy], [gx, ey], end];
}
export const toPath = (p: Pt[]) => p.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('');
export const length = (p: Pt[]) => p.slice(1).reduce((a, [x, y], i) => a + Math.hypot(x - p[i]![0], y - p[i]![1]), 0);
/** The same route as a jittery electric arc. `rnd` returns 0 to 1. */
export function arc(p: Pt[], rnd: () => number, amp = 4.5, step = 8): Pt[] {
  const out: Pt[] = [p[0]!];
  for (let i = 1; i < p.length; i++) { const [x1, y1] = p[i - 1]!; const [x2, y2] = p[i]!; const len = Math.hypot(x2 - x1, y2 - y1); const k = Math.max(2, Math.round(len / step)); if (len) for (let j = 1; j < k; j++) { const t = j / k; const o = (rnd() * 2 - 1) * amp; out.push([x1 + (x2 - x1) * t - (y2 - y1) / len * o, y1 + (y2 - y1) * t + (x2 - x1) / len * o]); } out.push([x2, y2]); }
  return out;
}

export type Node = AgentId | 'market' | `source:${string}`;
/** `n` items went from one node to another. Messages between agents pass through the market agent. */
export interface Traffic { from: Node; to: Node; n: number; tone: Tone; kind: 'data' | 'message'; label: string }
/** What one unit of work is, per agent. */
export const WORK: Record<AgentId, string> = { discovery: 'token sighting', alpha: 'token', entry: 'trigger check', security: 'security review', creator: 'creator profile', smart_money: 'wallet signal', risk: 'gate check', recovery: 'position check', runner: 'runner check', learning: 'rejected token', reporting: 'equity point' };

/** The same rule as flowsBetween, for the 3D view: only counters that went up and new messages move anything. */
export function trafficBetween(prev: Snapshot, next: Snapshot, now: number): Traffic[] {
  const out: Traffic[] = []; const a = prev.status; const b = next.status;
  if (a && b && a !== b && a.startedAt === b.startedAt) {
    const ok = (s: SystemStatus['sources'][number]) => s.requests - s.errors - s.rateLimited;
    for (const s of b.sources) { const p = a.sources.find((x) => x.name === s.name); const d = p ? ok(s) - ok(p) : 0; const heard = p && (s.lastOkAt ?? 0) > (p.lastOkAt ?? 0); const k = Math.max(d, heard ? 1 : 0); if (k > 0) out.push({ from: `source:${s.name}`, to: 'market', n: k, tone: 'data', kind: 'data', label: `${s.name}: ${n(k, 'answer')}` }); }
    for (const id of Object.keys(WORK) as AgentId[]) {
      const d = (b.work[id] ?? 0) - (a.work[id] ?? 0); if (d <= 0) continue; const label = n(d, WORK[id]);
      if (id !== 'discovery') out.push({ from: 'market', to: id, n: d, tone: 'data', kind: 'data', label }); // what the agent read
      out.push({ from: id, to: 'market', n: d, tone: 'data', kind: 'data', label }); // what it gave back
    }
  }
  if (prev.feed !== next.feed) { const seen = new Set(prev.feed.map((e) => e.id ?? `${e.ts}${e.agent}`)); for (const e of next.feed) if (!seen.has(e.id ?? `${e.ts}${e.agent}`) && now - e.ts < STALE) out.push({ from: e.agent, to: e.to ?? 'market', n: 1, tone: fromAgent(e).tone, kind: 'message', label: e.conclusion ?? e.task }); }
  return out;
}
