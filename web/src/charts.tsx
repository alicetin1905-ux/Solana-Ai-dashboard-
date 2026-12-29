import { AreaSeries, CandlestickSeries, ColorType, createChart, createSeriesMarkers, HistogramSeries, type IChartApi, type ISeriesApi, LineSeries, type SeriesMarker, type UTCTimestamp } from 'lightweight-charts';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { useLab } from './store.ts';

/** Categorical slots checked with the palette validator on #11151d. P/L uses status colours plus the sign of the bar. */
export const C = { s1: '#0ea5c6', s2: '#8b6cf0', s3: '#c98500', up: '#10a37f', down: '#e5484d', grid: '#1d2430', axis: '#7f8a9e', surface: '#11151d' };
const tick = { fill: C.axis, fontSize: 11 };
export interface P { [k: string]: any }

export function ChartBox({ title, note, table, children, h = 220 }: { title: string; note?: string; table: { head: string[]; rows: ReactNode[][] }; children: ReactNode; h?: number }) {
  const [t, set] = useState(false);
  return <section className="panel p-4 min-w-0"><header className="flex items-baseline gap-3 mb-3"><h2 className="font-medium">{title}</h2>{note && <span className="text-ink3 text-xs truncate">{note}</span>}<button className="ml-auto text-xs text-ink3 hover:text-ink" aria-pressed={t} onClick={() => { set(!t); }}>{t ? 'Chart' : 'Table'}</button></header>
    {t ? <div className="overflow-auto" style={{ maxHeight: h }}><table className="tbl"><thead><tr>{table.head.map((x, i) => <th key={x} className={i ? 'r' : ''}>{x}</th>)}</tr></thead><tbody>{table.rows.map((r, i) => <tr key={i}>{r.map((x, k) => <td key={k} className={k ? 'r' : ''}>{x}</td>)}</tr>)}</tbody></table></div> : <div style={{ height: h }}>{children}</div>}</section>;
}
const Tip = ({ active, payload, label, fl, fv }: any) => active && payload?.length ? <div className="rounded-lg border border-line bg-raised px-3 py-2 text-xs shadow-xl"><div className="text-ink2 mb-1">{fl ? fl(label) : label}</div>{payload.map((p: any) => <div key={p.dataKey} className="flex items-center gap-2 num"><i className="h-0.5 w-3" style={{ background: p.payload.fill ?? p.color }} /><span className="text-ink2">{p.name}</span><span className="ml-auto font-medium">{fv(p.value)}</span></div>)}</div> : null;

export function TimeArea({ data, k, name, fv, color = C.s1, fx, zero }: { data: P[]; k: string; name: string; fv: (v: number) => string; color?: string; fx: (t: number) => string; zero?: boolean }) {
  const rm = useLab((s) => s.prefs.reducedMotion);
  return <ResponsiveContainer><AreaChart data={data} margin={{ top: 6, right: 8, left: 0, bottom: 0 }}><CartesianGrid stroke={C.grid} vertical={false} /><XAxis dataKey="ts" type="number" domain={['dataMin', 'dataMax']} tickFormatter={fx} tick={tick} axisLine={false} tickLine={false} minTickGap={50} /><YAxis tick={tick} axisLine={false} tickLine={false} width={58} domain={zero ? [0, 'auto'] : ['auto', 'auto']} tickFormatter={fv} /><Tooltip content={<Tip fl={(t: number) => new Date(t).toLocaleString('en-GB')} fv={fv} />} cursor={{ stroke: '#3a4458' }} /><Area dataKey={k} name={name} stroke={color} strokeWidth={2} fill={color} fillOpacity={0.1} isAnimationActive={!rm} animationDuration={400} dot={false} activeDot={{ r: 4, stroke: C.surface, strokeWidth: 2 }} /></AreaChart></ResponsiveContainer>;
}
/** Signed bars: green above, red below the baseline. */
export function PnlBars({ data, x, k, name, fv, horizontal }: { data: P[]; x: string; k: string; name: string; fv: (v: number) => string; horizontal?: boolean }) {
  const rm = useLab((s) => s.prefs.reducedMotion); const cells = data.map((d, i) => <Cell key={i} fill={d[k] >= 0 ? C.up : C.down} />);
  return <ResponsiveContainer>{horizontal
    ? <BarChart data={data} layout="vertical" margin={{ top: 0, right: 12, left: 0, bottom: 0 }}><CartesianGrid stroke={C.grid} horizontal={false} /><XAxis type="number" tick={tick} axisLine={false} tickLine={false} tickFormatter={fv} /><YAxis type="category" dataKey={x} tick={{ ...tick, fill: '#a9b2c3' }} axisLine={false} tickLine={false} width={104} /><ReferenceLine x={0} stroke="#3a4458" /><Tooltip content={<Tip fv={fv} />} cursor={{ fill: '#ffffff08' }} /><Bar dataKey={k} name={name} maxBarSize={18} radius={[0, 4, 4, 0]} isAnimationActive={!rm}>{cells}</Bar></BarChart>
    : <BarChart data={data} margin={{ top: 6, right: 8, left: 0, bottom: 0 }}><CartesianGrid stroke={C.grid} vertical={false} /><XAxis dataKey={x} tick={tick} axisLine={false} tickLine={false} minTickGap={16} /><YAxis tick={tick} axisLine={false} tickLine={false} width={52} tickFormatter={fv} /><ReferenceLine y={0} stroke="#3a4458" /><Tooltip content={<Tip fv={fv} />} cursor={{ fill: '#ffffff08' }} /><Bar dataKey={k} name={name} maxBarSize={24} radius={[4, 4, 0, 0]} isAnimationActive={!rm}>{cells}</Bar></BarChart>}</ResponsiveContainer>;
}
export function CountBars({ data, x, k, name, colorOf }: { data: P[]; x: string; k: string; name: string; colorOf?: (d: P) => string }) {
  const rm = useLab((s) => s.prefs.reducedMotion);
  return <ResponsiveContainer><BarChart data={data} margin={{ top: 6, right: 8, left: 0, bottom: 0 }}><CartesianGrid stroke={C.grid} vertical={false} /><XAxis dataKey={x} tick={tick} axisLine={false} tickLine={false} interval={0} /><YAxis tick={tick} axisLine={false} tickLine={false} width={34} allowDecimals={false} /><Tooltip content={<Tip fv={(v: number) => String(v)} />} cursor={{ fill: '#ffffff08' }} /><Bar dataKey={k} name={name} maxBarSize={24} radius={[4, 4, 0, 0]} isAnimationActive={!rm}>{data.map((d, i) => <Cell key={i} fill={colorOf?.(d) ?? C.s1} />)}</Bar></BarChart></ResponsiveContainer>;
}
export function Spark({ data, w = 96, h = 26, color = C.s1 }: { data: number[]; w?: number; h?: number; color?: string }) {
  if (data.length < 2) return <span className="text-ink3 text-xs">Too few points</span>;
  const lo = Math.min(...data); const span = Math.max(...data) - lo || 1; const pts = data.map((v, i) => `${(i / (data.length - 1) * (w - 4) + 2).toFixed(1)},${(h - 3 - (v - lo) / span * (h - 6)).toFixed(1)}`);
  return <svg width={w} height={h} role="img" aria-label="Trend"><polyline points={pts.join(' ')} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" /></svg>;
}

const T = (ms: number) => Math.floor(ms / 1000 - new Date(ms).getTimezoneOffset() * 60) as UTCTimestamp;
const fine = { type: 'custom' as const, minMove: 1e-12, formatter: (p: number) => (p >= 1 ? p.toFixed(3) : p === 0 ? '0' : p.toPrecision(4).replace(/e-(\d+)$/, 'e-$1')) };
function useChart(h: number) {
  const box = useRef<HTMLDivElement>(null); const chart = useRef<IChartApi | null>(null);
  useEffect(() => { const c = createChart(box.current!, { autoSize: true, height: h, layout: { background: { type: ColorType.Solid, color: 'transparent' }, textColor: C.axis, fontFamily: 'Geist Variable, sans-serif', fontSize: 11 }, grid: { vertLines: { visible: false }, horzLines: { color: C.grid } }, rightPriceScale: { borderVisible: false }, timeScale: { borderVisible: false, timeVisible: true, secondsVisible: false }, crosshair: { horzLine: { labelBackgroundColor: '#2b3342' }, vertLine: { labelBackgroundColor: '#2b3342' } } }); chart.current = c; return () => { chart.current = null; c.remove(); }; }, [h]);
  return { box, chart };
}
export interface Mark { ts: number; text: string; tone: 'good' | 'bad' | 'info' }
const markers = (ms: Mark[]): SeriesMarker<UTCTimestamp>[] => ms.map((m) => ({ time: T(m.ts), position: m.tone === 'bad' ? 'aboveBar' as const : 'belowBar' as const, shape: m.tone === 'bad' ? 'arrowDown' as const : 'arrowUp' as const, color: m.tone === 'bad' ? C.down : m.tone === 'good' ? C.up : C.s2, text: m.text })).sort((a, b) => a.time - b.time);

export function Candles({ data, marks, h = 340 }: { data: { ts: number; o: number; h: number; l: number; c: number; v: number }[]; marks: Mark[]; h?: number }) {
  const { box, chart } = useChart(h); const s = useRef<{ c: ISeriesApi<'Candlestick'>; v: ISeriesApi<'Histogram'>; m: ReturnType<typeof createSeriesMarkers<any>> } | null>(null); const n = useRef(0);
  useEffect(() => { const c = chart.current!.addSeries(CandlestickSeries, { upColor: C.up, downColor: C.down, wickUpColor: C.up, wickDownColor: C.down, borderVisible: false, priceFormat: fine }); const v = chart.current!.addSeries(HistogramSeries, { priceScaleId: 'v', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false }); chart.current!.priceScale('v').applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } }); s.current = { c, v, m: createSeriesMarkers(c, []) }; n.current = 0; }, [chart, h]);
  useEffect(() => { if (!s.current) return; s.current.c.setData(data.map((d) => ({ time: T(d.ts), open: d.o, high: d.h, low: d.l, close: d.c }))); s.current.v.setData(data.map((d) => ({ time: T(d.ts), value: d.v, color: d.c >= d.o ? '#10a37f55' : '#e5484d55' }))); const first = data[0]?.ts ?? 0; s.current.m.setMarkers(markers(marks.filter((x) => x.ts >= first))); if (Math.abs(n.current - data.length) > 5) chart.current?.timeScale().fitContent(); n.current = data.length; }, [data, marks, chart]);
  return <div ref={box} style={{ height: h }} role="img" aria-label="Candlestick price chart with volume" />;
}
export function PriceLine({ data, marks, h = 300, area }: { data: { ts: number; v: number }[]; marks: Mark[]; h?: number; area?: boolean }) {
  const { box, chart } = useChart(h); const s = useRef<{ l: ISeriesApi<'Line'> | ISeriesApi<'Area'>; m: ReturnType<typeof createSeriesMarkers<any>> } | null>(null);
  useEffect(() => { const l = area ? chart.current!.addSeries(AreaSeries, { lineColor: C.s1, topColor: '#0ea5c622', bottomColor: '#0ea5c600', lineWidth: 2, priceFormat: fine }) : chart.current!.addSeries(LineSeries, { color: C.s1, lineWidth: 2, priceFormat: fine }); s.current = { l, m: createSeriesMarkers(l as ISeriesApi<'Line'>, []) }; }, [chart, h, area]);
  useEffect(() => { if (!s.current) return; let last = 0; s.current.l.setData(data.flatMap((d) => { const t = T(d.ts); if (t <= last) return []; last = t; return [{ time: t, value: d.v }]; })); s.current.m.setMarkers(markers(marks)); chart.current?.timeScale().fitContent(); }, [data, marks, chart]);
  return <div ref={box} style={{ height: h }} role="img" aria-label="Price line" />;
}
