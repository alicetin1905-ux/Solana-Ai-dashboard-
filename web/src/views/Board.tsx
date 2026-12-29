import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { arc, type Box, type Flow, flowsBetween, length, LINKS, type Pt, route, type TileId, toPath, type Tone } from '../flows.ts';
import { useLab } from '../store.ts';

const COLOR: Record<Tone, string> = { data: '#38bdd8', good: '#2fc08a', warn: '#e3a32b', bad: '#f0686c', ai: '#a78bfa' };
const TRAVEL = 950; const SPACING = 420; const MAX_QUEUE = 4;
interface Pulse { id: number; key: string; d: string; zap: string; len: number; tone: Tone }
export interface TileDef { id: TileId; title: string; href: string; go: string; note?: ReactNode; big: ReactNode; sub?: ReactNode; more?: ReactNode; label?: string }

export function Board({ tiles, onFlow }: { tiles: TileDef[]; onFlow: (f: Flow) => void }) {
  const box = useRef<HTMLDivElement>(null); const els = useRef(new Map<TileId, HTMLElement>()); const [geo, setGeo] = useState<{ w: number; h: number; gap: number; cols: number; at: Partial<Record<TileId, Box>> }>({ w: 0, h: 0, gap: 20, cols: 4, at: {} });
  const [pulses, setPulses] = useState<Pulse[]>([]); const [hover, setHover] = useState<TileId | null>(null); const calmPref = useLab((s) => s.prefs.reducedMotion);
  const ids = tiles.map((t) => t.id).join();

  const measure = useCallback(() => {
    const root = box.current; if (!root) return; const st = getComputedStyle(root); const cols = st.gridTemplateColumns.split(' ').length; const at: Partial<Record<TileId, Box>> = {};
    ids.split(',').forEach((id, i) => { const e = els.current.get(id as TileId); if (e) at[id as TileId] = { x: e.offsetLeft, y: e.offsetTop, w: e.offsetWidth, h: e.offsetHeight, col: i % cols, row: Math.floor(i / cols) }; });
    setGeo({ w: root.offsetWidth, h: root.offsetHeight, gap: parseFloat(st.columnGap) || 20, cols, at });
  }, [ids]);
  useLayoutEffect(() => { measure(); const o = new ResizeObserver(measure); if (box.current) o.observe(box.current); return () => { o.disconnect(); }; }, [measure]);

  const lines = useMemo(() => LINKS.flatMap(([a, b], i) => { const p = geo.at[a]; const q = geo.at[b]; return p && q ? [{ key: `${a}>${b}`, a, b, pts: route(p, q, geo.gap, geo.cols > 2 ? i % 5 - 2 : 0) }] : []; }), [geo]);
  const pathOf = useRef<(f: Flow) => Pt[] | null>(() => null);
  useEffect(() => { const known = new Map(lines.map((l) => [l.key, l.pts])); pathOf.current = (f) => { const p = geo.at[f.from]; const q = geo.at[f.to]; return known.get(`${f.from}>${f.to}`) ?? (p && q ? route(p, q, geo.gap, 0) : null); }; }, [lines, geo]);

  useEffect(() => {
    const timers = new Set<ReturnType<typeof setTimeout>>(); const free = new Map<string, number>(); let seq = 0;
    const later = (ms: number, f: () => void) => { const t = setTimeout(() => { timers.delete(t); f(); }, ms); timers.add(t); };
    const calm = calmPref || matchMedia('(prefers-reduced-motion: reduce)').matches;
    const send = (f: Flow) => {
      const key = `${f.from}>${f.to}`; const now = Date.now(); const start = Math.max(now, free.get(key) ?? 0);
      if (start - now > SPACING * MAX_QUEUE) return; // a burst on one line is shown as a few pulses
      free.set(key, start + SPACING);
      later(start - now, () => {
        onFlow(f); const pts = pathOf.current(f); if (!pts) return; const id = ++seq; setPulses((p) => [...p, { id, key, d: toPath(pts), zap: toPath(arc(pts, Math.random)), len: length(pts), tone: f.tone }]);
        if (!calm) els.current.get(f.to)?.animate([{ boxShadow: `0 0 0 0 ${COLOR[f.tone]}00`, borderColor: '#222936' }, { boxShadow: `0 0 22px -2px ${COLOR[f.tone]}88`, borderColor: COLOR[f.tone], offset: .15 }, { boxShadow: `0 0 0 0 ${COLOR[f.tone]}00`, borderColor: '#222936' }], { delay: TRAVEL * .82, duration: 800, easing: 'ease-out' });
        later(TRAVEL + 350, () => { setPulses((p) => p.filter((x) => x.id !== id)); });
      });
    };
    const stop = useLab.subscribe((s, prev) => { if (document.hidden || s.booting) return; flowsBetween(prev, s, Date.now()).forEach(send); });
    return () => { stop(); timers.forEach(clearTimeout); };
  }, [onFlow, calmPref]);

  return <div ref={box} className="board" style={{ '--n': tiles.length } as React.CSSProperties}>
    {tiles.map((t) => <section key={t.id} ref={(e) => { if (e) els.current.set(t.id, e); else els.current.delete(t.id); }} className="tile" aria-label={t.label ?? t.title} data-tile={t.id} onMouseEnter={() => { setHover(t.id); }} onMouseLeave={() => { setHover(null); }}>
      <header className="flex items-baseline gap-2"><h2 className="text-[13px] font-medium text-ink2 truncate"><a href={t.href} title={t.go} className="tile-link hover:text-ink">{t.title}</a></h2>{t.note && <span className="ml-auto text-xs text-ink3 num whitespace-nowrap">{t.note}</span>}</header>
      <div className="tile-big num">{t.big}</div>{t.sub && <div className="text-xs text-ink2 num truncate">{t.sub}</div>}
      {t.more && <div className="tile-more">{t.more}</div>}</section>)}
    <svg className="absolute inset-0 pointer-events-none" width={geo.w} height={geo.h} aria-hidden>
      {lines.map((l) => { const on = hover === l.a || hover === l.b; const c = on ? '#6f93a8' : '#344156'; return <g key={l.key}><path d={toPath(l.pts)} fill="none" stroke={c} strokeWidth={on ? 1.5 : 1} />{[l.pts[0]!, l.pts.at(-1)!].map(([x, y], i) => <circle key={i} cx={x} cy={y} r={2.5} fill={c} />)}</g>; })}
      {pulses.map((p) => <g key={p.id} fill="none" stroke={COLOR[p.tone]} strokeLinejoin="round" data-pulse={p.key} style={{ '--len': `${p.len * 1.25}px`, '--dash': `${Math.max(26, Math.min(80, p.len * .3))}px` } as React.CSSProperties}>
        <path d={p.d} className="wire-warm" strokeWidth={1.5} /><path d={p.d} className="wire-run" strokeWidth={9} strokeLinecap="round" opacity={.28} /><path d={p.zap} className="wire-run" strokeWidth={2} /><path d={p.zap} className="wire-run wire-head" stroke="#fff" strokeWidth={1.75} /></g>)}
    </svg></div>;
}
