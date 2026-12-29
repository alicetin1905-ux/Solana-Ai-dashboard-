const n = (x: number, d: number) => { const t = Math.abs(x).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }); return x < 0 && /[1-9]/.test(t) ? `−${t}` : t; };
const NA = '–';
type N = number | null | undefined;
export const sol = (x: N, d = 3) => (x == null ? NA : n(x, d));
export const signed = (x: N, d = 3) => (x == null ? NA : `${x > 0 ? '+' : x < 0 ? '−' : ''}${n(Math.abs(x), d)}`);
export const usd = (x: N): string => (x == null ? NA : x < 0 ? `−${usd(-x)}` : `$${Math.abs(x) >= 1e9 ? `${n(x / 1e9, 2)}B` : Math.abs(x) >= 1e6 ? `${n(x / 1e6, 2)}M` : Math.abs(x) >= 1e4 ? `${n(x / 1e3, 1)}K` : n(x, Math.abs(x) < 100 ? 2 : 0)}`);
export const pct = (x: N, d = 1) => (x == null ? NA : `${n(x, d)}%`);
export const spct = (x: N, d = 1) => (x == null ? NA : `${x > 0 ? '+' : x < 0 ? '−' : ''}${n(Math.abs(x), Math.abs(x) >= 1000 ? 0 : d)}%`);
export const mult = (x: N) => (x == null ? NA : `${n(x, 2)}x`);
export const int = (x: N) => (x == null ? NA : Math.round(x).toLocaleString('en-US'));
export const compact = (x: N) => (x == null ? NA : x.toLocaleString('en-US', { notation: 'compact', maximumFractionDigits: 1 }));
const SUB = '₀₁₂₃₄₅₆₇₈₉';
/** 0.0000123 is shown as 0.0₄123 */
export function price(x: N, prefix = '$') { if (x == null) return NA; if (x === 0) return `${prefix}0`; if (x >= 1) return `${prefix}${n(x, 2)}`; const z = Math.floor(-Math.log10(x)); return z < 4 ? `${prefix}${x.toFixed(z + 4)}` : `${prefix}0.0${String(z).split('').map((c) => SUB[Number(c)]).join('')}${(x * 10 ** (z + 4)).toFixed(0).slice(0, 4)}`; }
export const dur = (ms: N) => { if (ms == null) return NA; const s = Math.max(0, ms / 1000); return s < 60 ? `${Math.floor(s)}s` : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86_400 ? `${Math.floor(s / 3600)}h ${Math.floor(s % 3600 / 60)}m` : `${Math.floor(s / 86_400)}d ${Math.floor(s % 86_400 / 3600)}h`; };
export const ago = (ts: N) => (ts == null ? NA : `${dur(Date.now() - ts)} ago`);
export const time = (ts: N) => (ts == null ? NA : new Date(ts).toLocaleTimeString('en-GB'));
export const stamp = (ts: N) => (ts == null ? NA : new Date(ts).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }));
export const words = (s: string) => { const t = s.replaceAll('_', ' ').toLowerCase(); return t.charAt(0).toUpperCase() + t.slice(1); };
export const short = (a: string | null | undefined) => (a ? `${a.slice(0, 4)}…${a.slice(-4)}` : NA);
export const STRATEGY: Record<string, string> = { early_launch: 'Early launch', momentum_breakout: 'Breakout', first_pullback: 'First pullback', smart_money: 'Smart money', resurrection: 'Resurrection', hybrid: 'Hybrid' };
export const strat = (s: string) => STRATEGY[s] ?? words(s);
