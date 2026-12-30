import { AnimatePresence, motion } from 'motion/react';
import type { AgentEvent, PositionDto, PositionState, SystemEvent } from '../../../shared/types.ts';
import { ChartCandlestick } from 'lucide-react';
import { useApi } from '../api.ts';
import { ago, dur, mult, signed, sol, spct, strat, time, usd, words } from '../format.ts';
import { Empty, go, Live, StateTag, TokenIcon, tone, useNow } from '../ui.tsx';
import { useLab } from '../store.ts';

const STEPS: { s: PositionState[]; l: string }[] = [{ s: ['ENTRY_PENDING'], l: 'Entry' }, { s: ['OPEN_UNRECOVERED'], l: 'Open' }, { s: ['RECOVERY_TRIGGERED', 'RECOVERY_PARTIAL'], l: 'Recovering' }, { s: ['CAPITAL_RECOVERED'], l: 'Recovered' }, { s: ['RUNNER_ACTIVE'], l: 'Runner' }, { s: ['EXITING', 'CLOSED', 'RUG_EXIT', 'TRADE_FAILED'], l: 'Closed' }];
/** Where a position is in its lifecycle. Driven only by the stored state. */
export function StateTrack({ p }: { p: PositionDto }) {
  const state = p.state;
  const at = STEPS.findIndex((x) => x.s.includes(state)); const bad = state === 'RUG_EXIT' || state === 'TRADE_FAILED';
  
  // A position can close without ever recovering its capital: only steps that really happened are filled.
  const did = (i: number) => (i === at ? true : i > at ? false : i === 2 || i === 3 ? p.runnerStartedAt !== null || p.recoveredSol >= p.costSol : i === 4 ? p.runnerStartedAt !== null : i === 1 ? state !== 'TRADE_FAILED' : true);
  return <ol className="flex gap-1" aria-label={`State: ${words(state)}`}>{STEPS.map((x, i) => <li key={x.l} className="flex-1 min-w-0"><div className="h-1 rounded-full bg-line overflow-hidden"><motion.div initial={false} animate={{ width: did(i) ? '100%' : '0%' }} transition={{ duration: 0.45, delay: i * 0.04 }} className="h-full rounded-full" style={{ background: bad && i === at ? 'var(--color-down)' : i === at ? 'var(--color-live)' : '#2f6d7c' }} /></div><span className={`block mt-1 text-[11px] truncate ${i === at ? 'text-ink' : 'text-ink3'}`}>{i === 5 && (bad || state === 'EXITING') ? words(state) : x.l}</span></li>)}</ol>;
}
export function PositionTable({ rows, onOpen, empty }: { rows: PositionDto[]; onOpen: (p: PositionDto) => void; empty: React.ReactNode }) {
  const radar = useLab((s) => s.radar); if (!rows.length) return <>{empty}</>;
  return <div className="overflow-x-auto"><table className="tbl"><thead><tr><th>Token</th><th>Strategy</th><th>State</th><th className="r">Exit value</th><th className="r">Multiple</th><th className="r">P/L (SOL)</th></tr></thead><tbody>{rows.map((p) => { const pnl = p.realizedSol + (p.unrealizedSol ?? 0); return <tr key={p.id} className="click" tabIndex={0} onClick={() => { onOpen(p); }} onKeyDown={(e) => { if (e.key === 'Enter') onOpen(p); }}><td><span className="flex items-center gap-2 font-medium"><TokenIcon src={radar?.find((r) => r.mint === p.mint)?.icon} s={p.symbol} size={22} />{p.symbol}</span></td><td className="text-ink2 whitespace-nowrap">{strat(p.strategy)}</td><td><StateTag s={p.state} /></td><td className="r"><Live v={p.markSol}>{sol(p.markSol)}</Live></td><td className="r">{mult(p.multiple)}</td><td className={`r ${tone(pnl)}`}>{signed(pnl)}</td></tr>; })}</tbody></table></div>;
}
export function Feed({ items, max = 40 }: { items: AgentEvent[]; max?: number }) {
  if (!items.length) return <Empty title="No agent activity yet">Conclusions appear here when an agent has done real work.</Empty>;
  return <ul className="divide-y divide-[#1a202b]"><AnimatePresence initial={false}>{items.slice(0, max).map((e) => <motion.li key={e.id ?? `${e.ts}${e.agent}`} layout="position" initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} className="py-2.5"><div className="flex flex-wrap items-baseline gap-x-2 text-xs text-ink3"><span className="num">{time(e.ts)}</span><span className="text-ink2 font-medium">{words(e.agent)}</span>{e.to && <span>to {words(e.to)}</span>}{e.engine === 'llm' && <span className="text-ai">AI commentary</span>}{e.decision && <span className={e.decision === 'VETO' || e.decision === 'FAILED' ? 'text-down' : /APPROVE|ENTER|RECOVERY/.test(e.decision) ? 'text-up' : 'text-ink2'}>{words(e.decision)}</span>}{e.mint && <button className="ml-auto text-live" onClick={() => { go(`#/token/${e.mint}`); }}>Token</button>}</div><p className="break-words">{e.conclusion ?? e.task}</p></motion.li>)}</AnimatePresence></ul>;
}
export function Alerts({ items }: { items: SystemEvent[] }) {
  if (!items.length) return <Empty title="No alerts">Rug signals, creator sells and system problems appear here.</Empty>;
  return <ul className="divide-y divide-[#1a202b]">{items.map((e) => <li key={e.id ?? e.ts} className="py-2.5 flex gap-3"><i className={`size-2 rounded-full mt-1.5 shrink-0 ${e.level === 'critical' ? 'bg-down' : e.level === 'warn' ? 'bg-warn' : 'bg-ink3'}`} /><div className="min-w-0"><p className="break-words">{e.message}</p><p className="text-xs text-ink3">{e.level === 'info' ? '' : `${words(e.level)} · `}{words(e.type)} · {ago(e.ts)}{e.mint && <> · <a className="text-live" href={`#/token/${e.mint}`}>Token</a></>}</p></div></li>)}</ul>;
}

/** Open positions at a glance: the result first, then what was paid, what a full sale pays now, and how old that price is. */
export function PositionCards({ rows, onOpen }: { rows: PositionDto[]; onOpen: (id: number) => void }) {
  const radar = useLab((s) => s.radar); const cur = useLab((s) => s.prefs.currency); const rate = useLab((s) => s.portfolio?.solUsd ?? null); const now = useNow(1000); const stop = useApi<any>('settings').data?.values?.stopLossPct as number | undefined; const inUsd = cur === 'USD' && rate !== null;
  const amount = (x: number) => (inUsd ? usd(x * rate) : sol(x)); const change = (x: number) => (inUsd ? `${x > 0 ? '+' : ''}${usd(x * rate)}` : signed(x));
  return <ul className={`pos-list ${rows.length > 2 ? 'pos-many' : ''}`}>{rows.map((p) => {
    const g = p.realizedSol + (p.unrealizedSol ?? 0); const pct = p.multiple === null ? null : (p.multiple - 1) * 100; const age = p.markAt === null ? null : Math.max(0, now - p.markAt); const waiting = p.state === 'ENTRY_PENDING'; const back = p.runnerStartedAt !== null; const lost = p.markBasis === 'no sell route';
    // left end = stop loss, right end = doubled, tick = what was paid
    const lo = -(stop ?? 35); const at = (x: number) => Math.min(100, Math.max(0, (x - lo) / (100 - lo) * 100)); const zero = at(0); const here = pct === null ? zero : at(pct);
    return <li key={p.id}><div className="pos-card"><button className="pos-open" aria-label={`${p.symbol}: position details`} title={waiting || back ? 'Position details' : `Position details. Bar: left end is the stop loss at ${lo}%, the mark is what was paid, right end is doubled.`} onClick={() => { onOpen(p.id); }} />
      <span className="pos-row flex items-center gap-2"><a className="pos-link" href={`#/token/${p.mint}`} title={`Chart of ${p.symbol}`} tabIndex={-1} aria-hidden><TokenIcon src={radar?.find((r) => r.mint === p.mint)?.icon} s={p.symbol} size={26} /></a><span className="min-w-0 flex-1"><a className="pos-link flex w-fit max-w-full items-center gap-1.5 font-semibold leading-tight" href={`#/token/${p.mint}`} aria-label={`${p.symbol} chart`} title={`Chart of ${p.symbol}`}><span className="truncate">{p.symbol}</span><ChartCandlestick size={13} className="shrink-0 text-ink3" aria-hidden /></a><span className="block text-xs text-ink3 truncate"><span className="pos-more">{waiting ? 'Buying' : back ? 'Capital back, runner' : p.state === 'RECOVERY_PARTIAL' ? 'Part of the cost back' : strat(p.strategy)}, </span>{lost ? <span className="text-warn">No buyer</span> : dur(now - p.openedAt)}</span></span>
        {!waiting && <span className="text-right shrink-0"><Live v={g} className={`pos-pct block text-[19px] leading-tight font-semibold ${tone(g)}`}>{pct === null ? '–' : spct(pct)}</Live><span className={`block text-xs num ${tone(g)}`}>{change(g)}{inUsd ? '' : ' SOL'}</span></span>}</span>
      {!waiting && !back && <span className="pos-bar"><i style={{ left: `${Math.min(zero, here)}%`, width: `${Math.abs(here - zero)}%`, background: g < 0 ? 'var(--color-down)' : 'var(--color-up)' }} /><b style={{ left: `${zero}%` }} /></span>}
      {!waiting && <span className="pos-more flex justify-between gap-2 text-xs num"><span className="text-ink2 truncate">Paid {amount(p.costSol)}, now {p.markSol === null ? '–' : amount(p.markSol)}</span><span className={`whitespace-nowrap ${lost || (age ?? 0) > 45_000 ? 'text-warn' : 'text-ink3'}`}>{lost ? 'No buyer route' : age === null ? 'No price yet' : `${dur(age)} ago`}</span></span>}
    </div></li>; })}</ul>;
}
