import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import type { AgentId, AgentStatus, RadarRow, SystemEvent } from '../../../shared/types.ts';
import { type Traffic, trafficBetween, WORK } from '../flows.ts';
import { ago, int, signed, strat, time, usd, words } from '../format.ts';
import { HUE } from '../scene/figures.ts';
import { createStage, type Stage } from '../scene/scene.ts';
import { useLab } from '../store.ts';
import { Drawer, go, KV, Live, TokenIcon, tone } from '../ui.tsx';
import { Feed, PositionCards } from './parts.tsx';
import { PositionDrawer } from './PositionDrawer.tsx';

const NAME: Record<AgentId, string> = { discovery: 'Discovery', alpha: 'Alpha research', creator: 'Creator checks', smart_money: 'Smart money', security: 'Security', risk: 'Risk manager', entry: 'Entry', recovery: 'Capital recovery', runner: 'Runner', learning: 'Learning', reporting: 'Reporting' };
const PAGE: Record<AgentId, [string, string]> = { discovery: ['#/radar', 'Live radar'], alpha: ['#/radar', 'Live radar'], creator: ['#/security', 'Security'], smart_money: ['#/wallets', 'Smart money'], security: ['#/security', 'Security'], risk: ['#/arena', 'Trading arena'], entry: ['#/arena', 'Trading arena'], recovery: ['#/arena', 'Trading arena'], runner: ['#/runners', 'Runners'], learning: ['#/research/learning', 'Learning'], reporting: ['#/research/reports', 'Reports'] };
const COLOR = { data: 'text-ink2', good: 'text-up', warn: 'text-warn', bad: 'text-down', ai: 'text-ai' };

export default function Scene({ portfolio, best, alerts, onLabel, onFail }: { portfolio: ReactNode; best: RadarRow[]; alerts: { day: string; list: SystemEvent[] }; onLabel: (t: Traffic) => void; onFail: () => void }) {
  const { status: s, agents, radar, positions, feed, prefs } = useLab(); const canvas = useRef<HTMLCanvasElement>(null); const stage = useRef<Stage | null>(null); const tags = useRef(new Map<string, HTMLElement>()); const [open, setOpen] = useState<AgentId | null>(null); const [pos, setPos] = useState<number | null>(null);
  const [said, setSaid] = useState<Partial<Record<AgentId, { text: string; tone: Traffic['tone'] }>>>({});
  const cb = useRef({ onLabel, onFail }); useEffect(() => { cb.current = { onLabel, onFail }; });

  useEffect(() => {
    let st: Stage; const timers = new Map<string, ReturnType<typeof setTimeout>>();
    try { st = createStage(canvas.current!, (id, x, y, r) => { const e = tags.current.get(id); if (e) { const half = e.offsetWidth / 2 + 2; const cx = Math.min(canvas.current!.clientWidth - half, Math.max(half, x)); e.style.transform = `translate(-50%, 0) translate(${cx.toFixed(1)}px, ${(y - r).toFixed(1)}px)`; e.style.setProperty('--r', `${(r * 2).toFixed(0)}px`); } }); } catch { cb.current.onFail(); return; }
    stage.current = st; const now = useLab.getState(); if (now.radar) st.tokens(now.radar); if (now.status) { st.sources(now.status.sources); st.mood(now.status.market.regime); }
    const stop = useLab.subscribe((n, p) => {
      if (n.radar && n.radar !== p.radar) st.tokens(n.radar); if (n.status && n.status !== p.status) { st.sources(n.status.sources); st.mood(n.status.market.regime); }
      if (n.booting || document.hidden) return; const t = trafficBetween(p, n, Date.now()); if (!t.length) return; st.send(t); cb.current.onLabel(t.find((x) => x.kind === 'message') ?? t.at(-1)!);
      for (const x of t) if (x.kind === 'message') { const id = x.from as AgentId; setSaid((o) => ({ ...o, [id]: { text: x.label, tone: x.tone } })); clearTimeout(timers.get(id)); timers.set(id, setTimeout(() => { setSaid((o) => ({ ...o, [id]: undefined })); }, 6000)); }
    });
    return () => { stop(); timers.forEach(clearTimeout); st.dispose(); stage.current = null; };
  }, []);
  useEffect(() => { stage.current?.glow(prefs.glow); }, [prefs.glow]);
  useEffect(() => { const q = matchMedia('(prefers-reduced-motion: reduce)'); const f = () => { stage.current?.calm(prefs.reducedMotion || q.matches); }; f(); q.addEventListener('change', f); return () => { q.removeEventListener('change', f); }; }, [prefs.reducedMotion]);

  const rows = radar ?? []; const c = s?.counters ?? {}; const live = positions?.filter((p) => p.state !== 'ENTRY_PENDING') ?? []; const run = live.filter((p) => p.state === 'RUNNER_ACTIVE').length; const w = (id: AgentId) => s?.work[id] ?? 0; const plural = (n: number, x: string) => `${int(n)} ${x}${n === 1 ? '' : 's'}`;
  const metric: Record<AgentId, string> = { discovery: `${int(c.discovered)} tokens found`, alpha: `${int(w('alpha'))} scores`, creator: `${rows.filter((r) => r.creatorScore !== null).length} creators rated`, smart_money: `${rows.filter((r) => r.categories.includes('SMART_MONEY')).length} tokens backed`, security: `${rows.filter((r) => r.verdict).length} tokens reviewed`, risk: !s ? '–' : s.entriesAllowed ? plural(w('risk'), 'gate check') : 'Entries paused', entry: `${int(c.entries)} bought, ${int(s?.candidates)} triggered`, recovery: live.length - run ? `watching ${plural(live.length - run, 'position')}` : 'no open positions', runner: run ? plural(run, 'runner') : 'no runners', learning: `${int(w('learning'))} rejections followed`, reporting: plural(w('reporting'), 'equity point') };
  const rate = useLab((x) => x.portfolio?.solUsd ?? null); const openPl = positions?.length ? positions.reduce((a, p) => a + p.realizedSol + (p.unrealizedSol ?? 0), 0) : null;
  const agent = useMemo(() => agents.find((a): a is AgentStatus => a.id === open), [agents, open]); const online = s?.sources.filter((x) => x.status === 'ok').length ?? 0;
  const tag = (id: string) => (e: HTMLElement | null) => { if (e) tags.current.set(id, e); else tags.current.delete(id); };

  return <div className="space">
    <div className="space-view"><canvas style={{ opacity: 0.35 + prefs.glow * 0.0065 }} ref={canvas} aria-hidden className="absolute inset-0 size-full" />
      <div ref={tag('market')} className="space-tag pointer-events-none"><div className="space-core"><h2 className="text-xs text-ink">Market agent</h2><div className="text-2xl font-semibold num leading-tight">{s ? <Live v={s.universe}>{int(s.universe)}</Live> : '–'}</div><div className="text-xs text-ink2">{s ? s.market.regime : 'Connecting'}</div></div></div>
      {(Object.keys(HUE) as AgentId[]).map((id) => { const m = said[id]; return <button key={id} ref={tag(id)} className="space-tag space-agent" onClick={() => { setOpen(id); }} onMouseEnter={() => { stage.current?.focus(id); }} onMouseLeave={() => { stage.current?.focus(null); }} onFocus={() => { stage.current?.focus(id); }} onBlur={() => { stage.current?.focus(null); }}><span className="block" style={{ height: 'var(--r)' }} /><span className="block text-[13px] font-medium" style={{ color: `color-mix(in oklab, ${HUE[id]} 55%, white)` }}>{NAME[id]}</span><span className={`space-line num ${m ? COLOR[m.tone] : 'text-ink2'}`}>{m ? m.text : metric[id]}</span></button>; })}
      {s && <p className="space-sources text-xs text-ink3 num"><i className={`inline-block size-1.5 rounded-full mr-1.5 align-middle ${online === s.sources.length ? 'bg-up' : 'bg-warn'}`} />{online} of {s.sources.length} data sources online</p>}
    </div>
    <section className="space-card tl" aria-label="Portfolio">{portfolio}</section>
    <section className="space-card tr" aria-label="Open positions"><header><h2><a href="#/arena">Open positions{positions?.length ? ` (${positions.length})` : ''}</a></h2>{openPl !== null && <span className="num">total <Live v={openPl} className={`font-medium ${tone(openPl)}`}>{prefs.currency === 'USD' && rate ? `${openPl > 0 ? '+' : ''}${usd(openPl * rate)}` : `${signed(openPl)} SOL`}</Live></span>}</header>{positions?.length ? <PositionCards rows={positions} onOpen={setPos} /> : <p className="text-ink3 text-xs">{positions ? 'None open. Buys only when every gate passes.' : 'Waiting for the server.'}</p>}</section>
    <section className="space-card bl" aria-label="Latest messages"><header><h2><a href="#/agents">Latest messages</a></h2><a href="#/system" className="num whitespace-nowrap" title={alerts.list[0]?.message}><i className={`inline-block size-1.5 rounded-full mr-1.5 align-middle ${alerts.list[0]?.level === 'critical' ? 'bg-down' : alerts.list.length ? 'bg-warn' : 'bg-ink3'}`} />{alerts.day} alerts, 24 h</a></header><ul className="tile-list">{feed.slice(0, 10).map((e) => <li key={e.id ?? `${e.ts}${e.agent}`} className="tile-row" title={e.conclusion ?? e.task}><i className="size-1.5 rounded-full shrink-0" style={{ background: HUE[e.agent] }} /><span className="truncate"><span className={e.decision === 'VETO' ? 'text-warn' : 'text-ink'}>{words(e.agent)}</span> <span className="text-ink2">{e.conclusion ?? e.task}</span></span><span className="ml-auto num text-ink3 shrink-0">{time(e.ts).slice(0, 5)}</span></li>)}</ul></section>
    <section className="space-card br" aria-label="Strongest candidates"><header><h2><a href="#/radar">Strongest candidates</a></h2><span>score</span></header><ul className="tile-list">{best.slice(0, 10).map((r) => <li key={r.mint}><button className="tile-row" onClick={() => { go(`#/token/${r.mint}`); }}><TokenIcon src={r.icon} s={r.symbol} size={18} /><span className="truncate font-medium">{r.symbol}</span><span className={`ml-auto truncate text-xs ${r.best?.triggered ? 'text-live' : 'text-ink3'}`}>{r.best ? strat(r.best.strategy) : 'No setup'}</span><span className="num w-6 text-right font-medium">{r.alpha ?? '–'}</span></button></li>)}</ul></section>
    <PositionDrawer id={pos} onClose={() => { setPos(null); }} />
    <Drawer open={!!open} onClose={() => { setOpen(null); }} title={open ? NAME[open] : ''}>{open && <div className="space-y-4"><p className="text-ink2">{agent?.role}</p><KV rows={[['State', agent?.state ?? '–'], ['Working on', agent?.task ?? '–'], ['Authority', agent?.authority ?? '–'], ['Since the server started', plural(w(open), WORK[open])], ['Messages in total', int(agent?.events)], ['Last message', agent?.lastAt ? ago(agent.lastAt) : 'None yet']]} /><a className="btn w-fit" href={PAGE[open][0]}>Open {PAGE[open][1]}</a><div><h3 className="font-medium mb-1">Messages</h3><Feed items={feed.filter((e) => e.agent === open || e.to === open)} max={20} /></div></div>}</Drawer>
  </div>;
}
