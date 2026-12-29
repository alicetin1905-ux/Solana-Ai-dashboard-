import { AlertTriangle, Check, CircleHelp, CircleX, Copy, Inbox, ShieldAlert, ShieldCheck, ShieldQuestion, ShieldX, TriangleAlert, Unplug, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import type { PositionState, Verdict } from '../../shared/types.ts';
import type { Loaded } from './api.ts';
import { words } from './format.ts';

export const go = (path: string) => { location.hash = path; };
export function useHash() { const [h, set] = useState(location.hash.slice(2)); useEffect(() => { const f = () => { set(location.hash.slice(2)); window.scrollTo(0, 0); }; addEventListener('hashchange', f); return () => { removeEventListener('hashchange', f); }; }, []); return h || 'overview'; }
export const useNow = (ms = 1000) => { const [n, set] = useState(Date.now()); useEffect(() => { const t = setInterval(() => { set(Date.now()); }, ms); return () => { clearInterval(t); }; }, [ms]); return n; };

export function Panel({ title, note, actions, children, className = '', flush }: { title?: ReactNode; note?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; flush?: boolean }) {
  return <section className={`panel min-w-0 ${className}`}>{(title || actions) && <header className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 pt-3 pb-2"><h2 className="font-medium">{title}</h2>{note && <span className="text-ink3 text-xs">{note}</span>}<div className="ml-auto flex flex-wrap items-center gap-2">{actions}</div></header>}<div className={flush ? '' : 'px-4 pb-4 pt-1'}>{children}</div></section>;
}
export const PageHead = ({ title, note, children }: { title: string; note?: ReactNode; children?: ReactNode }) => <div className="flex flex-wrap items-end gap-3 mb-4"><div><h1 className="text-xl font-semibold tracking-tight">{title}</h1>{note && <p className="text-ink2 mt-0.5 max-w-[75ch]">{note}</p>}</div><div className="ml-auto flex flex-wrap gap-2">{children}</div></div>;
export const Empty = ({ title, children, icon }: { title: string; children?: ReactNode; icon?: ReactNode }) => <div className="flex flex-col items-center justify-center text-center gap-1 py-10 px-6 text-ink2"><span className="text-ink3 mb-1">{icon ?? <Inbox size={22} />}</span><p className="text-ink font-medium">{title}</p>{children && <p className="max-w-[52ch]">{children}</p>}</div>;
export const ErrorBox = ({ msg, retry }: { msg: string; retry?: () => void }) => <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-[#55303a] bg-[#1e1418] px-3 py-2 text-ink2"><Unplug size={16} className="text-down shrink-0" /><span className="min-w-0 break-words">{msg}</span>{retry && <button className="btn ml-auto" onClick={retry}>Try again</button>}</div>;
export const Skeleton = ({ h = 160 }: { h?: number }) => <div className="skeleton" style={{ height: h }} aria-label="Loading" />;
/** Loading, error, empty and data states in one place, so no view forgets one. */
export function Load<T>({ q, children, h, empty }: { q: Loaded<T>; children: (d: T) => ReactNode; h?: number; empty?: ReactNode }) {
  if (!q.data) return q.error ? <ErrorBox msg={q.error} retry={q.reload} /> : <Skeleton h={h} />;
  return <>{q.error && <div className="mb-3"><ErrorBox msg={`Showing older data. ${q.error}`} retry={q.reload} /></div>}{Array.isArray(q.data) && !q.data.length && empty ? empty : children(q.data)}</>;
}
export const tone = (x: number | null | undefined) => (x == null || x === 0 ? '' : x > 0 ? 'text-up' : 'text-down');

/** Flashes when the value really changes. */
export function Live({ v, children, className = '' }: { v: number | null | undefined; children: ReactNode; className?: string }) {
  const prev = useRef(v); const [f, set] = useState<{ c: string; k: number }>({ c: '', k: 0 });
  useEffect(() => { const p = prev.current; prev.current = v; if (v != null && p != null && v !== p) set((x) => ({ c: v > p ? 'flash-up' : 'flash-down', k: x.k + 1 })); }, [v]);
  return <span key={f.k} className={`num ${f.c} ${className}`}>{children}</span>;
}
export const Stat = ({ label, value, sub, v, className = '' }: { label: string; value: ReactNode; sub?: ReactNode; v?: number | null; className?: string }) => <div className={`min-w-0 ${className}`}><div className="text-ink3 text-xs truncate">{label}</div><div className="text-[17px] font-semibold num truncate leading-snug"><Live v={v}>{value}</Live></div>{sub && <div className="text-ink2 text-xs num truncate">{sub}</div>}</div>;

const V: Record<Verdict, [typeof ShieldCheck, string, string]> = { PASS: [ShieldCheck, 'text-up', 'Pass'], CAUTION: [ShieldAlert, 'text-warn', 'Caution'], REJECT: [ShieldX, 'text-down', 'Reject'], UNKNOWN: [ShieldQuestion, 'text-ink2', 'Unknown'], DATA_DEGRADED: [Unplug, 'text-warn', 'Data degraded'] };
export function VerdictTag({ v, score }: { v: Verdict | null | undefined; score?: number | null }) { if (!v) return <span className="text-ink3">Not reviewed</span>; const [I, c, l] = V[v]; return <span className="inline-flex items-center gap-1.5 whitespace-nowrap"><I size={15} className={c} aria-hidden />{l}{score != null && <span className="text-ink3 num">{score}</span>}</span>; }
export const CheckIcon = ({ s }: { s: string }) => (s === 'ok' ? <Check size={15} className="text-up shrink-0 mt-0.5" aria-label="OK" /> : s === 'fail' ? <CircleX size={15} className="text-down shrink-0 mt-0.5" aria-label="Failed" /> : s === 'warn' ? <TriangleAlert size={15} className="text-warn shrink-0 mt-0.5" aria-label="Warning" /> : <CircleHelp size={15} className="text-ink3 shrink-0 mt-0.5" aria-label="Unknown" />);
const STATE: Partial<Record<PositionState, string>> = { RUNNER_ACTIVE: 'bg-up', RUG_EXIT: 'bg-down', TRADE_FAILED: 'bg-down', RECOVERY_TRIGGERED: 'bg-live', RECOVERY_PARTIAL: 'bg-live', EXITING: 'bg-warn', OPEN_UNRECOVERED: 'bg-warn', CLOSED: 'bg-ink3' };
export const StateTag = ({ s }: { s: PositionState }) => <span className="inline-flex items-center gap-1.5 whitespace-nowrap"><i className={`size-2 rounded-full ${STATE[s] ?? 'bg-ink3'}`} />{words(s)}</span>;
export function Meter({ value, max = 100, color = 'var(--color-live)', mark }: { value: number | null; max?: number; color?: string; mark?: number }) { return <div className="relative h-1.5 rounded-full bg-line w-full" aria-hidden><div className="absolute inset-y-0 left-0 rounded-full transition-[width] duration-500" style={{ width: `${Math.min(100, Math.max(0, (value ?? 0) / max * 100))}%`, background: color }} />{mark !== undefined && <div className="absolute -inset-y-1 w-0.5 bg-ink2" style={{ left: `${Math.min(100, mark / max * 100)}%` }} />}</div>; }

export function TokenIcon({ src, s, size = 24 }: { src: string | null | undefined; s: string; size?: number }) { const [bad, set] = useState(false); return src?.startsWith('https://') && !bad ? <img src={src} alt="" width={size} height={size} loading="lazy" referrerPolicy="no-referrer" onError={() => { set(true); }} className="rounded-full object-cover bg-raised shrink-0" style={{ width: size, height: size }} /> : <span className="rounded-full bg-line text-ink2 inline-flex items-center justify-center shrink-0 font-medium" style={{ width: size, height: size, fontSize: size * 0.42 }}>{s.slice(0, 1).toUpperCase()}</span>; }
export function CopyBtn({ text, label }: { text: string; label: string }) { const [ok, set] = useState(false); return <button className="text-ink3 hover:text-ink p-1" aria-label={`Copy ${label}`} onClick={() => { void navigator.clipboard?.writeText(text).then(() => { set(true); setTimeout(() => { set(false); }, 1200); }); }}>{ok ? <Check size={14} className="text-up" /> : <Copy size={14} />}</button>; }
export const Tabs = <T extends string>({ value, onChange, items, label }: { value: T; onChange: (v: T) => void; items: readonly (readonly [T, string])[]; label: string }) => <div role="tablist" aria-label={label} className="flex gap-1 overflow-x-auto max-w-full">{items.map(([k, l]) => <button key={k} role="tab" aria-selected={k === value} onClick={() => { onChange(k); }} className={`h-8 px-3 rounded-lg whitespace-nowrap ${k === value ? 'bg-raised text-ink font-medium' : 'text-ink2 hover:text-ink'}`}>{l}</button>)}</div>;

export function Drawer({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!open) return; const last = document.activeElement as HTMLElement | null; ref.current?.focus(); const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); }; addEventListener('keydown', k); return () => { removeEventListener('keydown', k); last?.focus(); }; }, [open, onClose]);
  return <AnimatePresence>{open && <><motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 bg-black/55 z-40" onClick={onClose} /><motion.div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" initial={{ x: 60, opacity: 0 }} animate={{ x: 0, opacity: 1 }} exit={{ x: 60, opacity: 0 }} transition={{ duration: 0.2, ease: 'easeOut' }} className="fixed inset-y-0 right-0 w-full max-w-2xl bg-surface border-l border-line z-50 overflow-y-auto outline-none"><div className="sticky top-0 bg-surface/95 backdrop-blur flex items-center gap-3 px-5 h-14 border-b border-line z-10"><h2 className="font-semibold text-base truncate">{title}</h2><button className="ml-auto p-2 text-ink2 hover:text-ink" onClick={onClose} aria-label="Close"><X size={18} /></button></div><div className="p-5 space-y-6">{children}</div></motion.div></>}</AnimatePresence>;
}
/** Two-step button for actions that cannot be undone. */
export function ConfirmButton({ children, confirm, onConfirm, className = '' }: { children: ReactNode; confirm: string; onConfirm: () => Promise<unknown>; className?: string }) {
  const [s, set] = useState<'idle' | 'ask' | 'busy'>('idle'); const [err, setErr] = useState<string | null>(null);
  useEffect(() => { if (s !== 'ask') return; const t = setTimeout(() => { set('idle'); }, 5000); return () => { clearTimeout(t); }; }, [s]);
  return <span className="inline-flex flex-wrap items-center gap-2"><button className={`btn ${className}`} disabled={s === 'busy'} onClick={() => { if (s === 'idle') { setErr(null); set('ask'); } else { set('busy'); onConfirm().catch((e: Error) => { setErr(e.message); }).finally(() => { set('idle'); }); } }}>{s === 'busy' ? 'Working…' : s === 'ask' ? confirm : children}</button>{err && <span className="text-down text-xs" role="alert">{err}</span>}</span>;
}
export const Warn = ({ children }: { children: ReactNode }) => <p className="flex gap-2 text-ink2"><AlertTriangle size={15} className="text-warn shrink-0 mt-0.5" /><span>{children}</span></p>;
export const KV = ({ rows }: { rows: (readonly [string, ReactNode] | null | false)[] }) => <dl className="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-4 gap-y-1.5">{rows.filter((r): r is readonly [string, ReactNode] => !!r).map(([k, v]) => <div key={k} className="contents"><dt className="text-ink3">{k}</dt><dd className="num text-right min-w-0 break-words">{v}</dd></div>)}</dl>;
