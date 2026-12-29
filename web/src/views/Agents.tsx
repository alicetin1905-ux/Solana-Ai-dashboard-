import { motion } from 'motion/react';
import { useMemo, useState } from 'react';
import type { AgentId, AgentStatus } from '../../../shared/types.ts';
import { ago, int, pct, words } from '../format.ts';
import { useLab } from '../store.ts';
import { PageHead, Panel, Skeleton, useNow } from '../ui.tsx';
import { Feed } from './parts.tsx';

const POS: Record<AgentId, [number, number]> = { discovery: [70, 110], alpha: [235, 50], creator: [235, 170], smart_money: [400, 50], security: [400, 170], risk: [560, 110], entry: [700, 110], recovery: [840, 50], runner: [840, 170], learning: [985, 50], reporting: [985, 170] };
const EDGES: [AgentId, AgentId][] = [['discovery', 'alpha'], ['alpha', 'security'], ['creator', 'security'], ['smart_money', 'risk'], ['security', 'risk'], ['risk', 'entry'], ['entry', 'recovery'], ['recovery', 'runner'], ['runner', 'learning'], ['learning', 'reporting']];
const dot = (a: AgentStatus, now: number) => (a.state === 'Error' ? '#e5484d' : a.state === 'Vetoing' ? '#c98500' : a.lastAt && now - a.lastAt < 60_000 ? '#0ea5c6' : '#4b566b');

export default function Agents() {
  const { agents, feed, status } = useLab(); const now = useNow(1000); const [pick, setPick] = useState<AgentId | null>(null); const items = useMemo(() => (pick ? feed.filter((e) => e.agent === pick || e.to === pick) : feed), [feed, pick]); if (!agents.length) return <Skeleton h={480} />;
  const recent = feed.filter((e) => e.to && now - e.ts < 6000);
  return <><PageHead title="AI agents" note={<>Every state and message below was written by code that ran. {status?.llm.enabled ? `AI commentary is on (${status.llm.calls} calls); it cannot influence decisions.` : 'Agents run on deterministic rules. AI commentary is off because no model is configured.'}</>} />
    <Panel className="mb-4 overflow-x-auto"><svg viewBox="0 0 1055 225" className="w-full min-w-[820px]" role="img" aria-label="Message flow between agents">
      {EDGES.map(([a, b]) => { const [x1, y1] = POS[a]; const [x2, y2] = POS[b]; return <line key={a + b} x1={x1} y1={y1} x2={x2} y2={y2} stroke="#263041" strokeWidth={1.5} />; })}
      {recent.map((e) => { const [x1, y1] = POS[e.agent]; const [x2, y2] = POS[e.to!]; const c = e.decision === 'VETO' ? '#c98500' : '#0ea5c6'; return <g key={e.id ?? e.ts}><motion.line x1={x1} y1={y1} x2={x2} y2={y2} stroke={c} strokeWidth={2} initial={{ opacity: 1 }} animate={{ opacity: 0 }} transition={{ duration: 5 }} /><motion.circle r={5} fill={c} initial={{ cx: x1, cy: y1 }} animate={{ cx: x2, cy: y2, opacity: [1, 1, 0] }} transition={{ duration: 1.4, ease: 'easeInOut' }} /></g>; })}
      {agents.map((a) => { const [x, y] = POS[a.id]; const on = pick === a.id; return <g key={a.id} role="button" tabIndex={0} aria-pressed={on} aria-label={a.name} className="cursor-pointer" onClick={() => { setPick(on ? null : a.id); }} onKeyDown={(e) => { if (e.key === 'Enter') setPick(on ? null : a.id); }}><circle cx={x} cy={y} r={20} fill="#171c26" stroke={on ? '#e8ebf1' : dot(a, now)} strokeWidth={2} /><circle cx={x} cy={y} r={5} fill={dot(a, now)} /><text x={x} y={y + 38} textAnchor="middle" fill="#a9b2c3" fontSize={12}>{a.name}</text></g>; })}
    </svg></Panel>
    <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1.5fr)_minmax(340px,1fr)] gap-4 items-start"><div className="grid grid-cols-1 sm:grid-cols-2 gap-3">{agents.map((a) => <button key={a.id} aria-pressed={pick === a.id} onClick={() => { setPick(pick === a.id ? null : a.id); }} className={`panel p-4 text-left hover:border-[#323b4d] ${pick === a.id ? 'border-ink3!' : ''}`}><div className="flex items-center gap-2"><i className="size-2 rounded-full" style={{ background: dot(a, now) }} /><span className="font-medium">{a.name}</span><span className="ml-auto text-xs text-ink2">{a.state}</span></div><p className="text-ink3 text-xs mt-1">{a.role}</p><p className="mt-2 truncate" title={a.task}>{a.task}</p><p className="text-ink2 mt-1 line-clamp-2 min-h-[2.6em]">{a.lastOutput ?? 'No conclusion yet'}</p><p className="text-xs text-ink3 mt-2 num">{a.lastAt ? ago(a.lastAt) : 'Not run yet'} · {int(a.events)} messages{a.vetoes > 0 && ` · ${int(a.vetoes)} vetoes`}{a.errors > 0 && ` · ${int(a.errors)} errors`}{a.confidence !== null && ` · confidence ${pct(a.confidence * 100, 0)}`}</p><p className="text-xs text-ink3 mt-1">{a.authority}</p></button>)}</div>
      <Panel title={pick ? `${words(pick)} messages` : 'All messages'} className="xl:sticky xl:top-20" actions={pick && <button className="text-live text-xs" onClick={() => { setPick(null); }}>Show all</button>}><div className="max-h-[68dvh] overflow-y-auto pr-1"><Feed items={items} max={80} /></div></Panel></div></>;
}
