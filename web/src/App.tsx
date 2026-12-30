import { Activity, BarChart3, Bot, FlaskConical, History, LayoutDashboard, Radar, Rocket, Server, Settings2, ShieldAlert, Swords, Users, X } from 'lucide-react';
import { AnimatePresence, motion, MotionConfig } from 'motion/react';
import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { api, needToken, setToken } from './api.ts';
import { Boot } from './Boot.tsx';
import { ago, sol, spct, usd } from './format.ts';
import { connect, reconnect, useLab } from './store.ts';
import { ErrorBox, Live, Skeleton, tone, useHash, useNow } from './ui.tsx';
import { Overview } from './views/Overview.tsx';

const RadarView = lazy(() => import('./views/Radar.tsx')); const Token = lazy(() => import('./views/Token.tsx')); const Arena = lazy(() => import('./views/Arena.tsx')); const Runners = lazy(() => import('./views/Runners.tsx')); const Agents = lazy(() => import('./views/Agents.tsx')); const Security = lazy(() => import('./views/Security.tsx'));
const Analytics = lazy(() => import('./views/Analytics.tsx')); const HistoryView = lazy(() => import('./views/History.tsx')); const Research = lazy(() => import('./views/Research.tsx')); const Wallets = lazy(() => import('./views/Wallets.tsx')); const Settings = lazy(() => import('./views/Settings.tsx')); const System = lazy(() => import('./views/System.tsx'));

const NAV = [['overview', 'Overview', LayoutDashboard], ['radar', 'Live radar', Radar], ['arena', 'Trading arena', Swords], ['runners', 'Runners', Rocket], ['agents', 'AI agents', Bot], ['security', 'Security', ShieldAlert], ['wallets', 'Smart money', Users], ['analytics', 'Analytics', BarChart3], ['history', 'Trade history', History], ['research', 'Research', FlaskConical], ['system', 'System', Server], ['settings', 'Settings', Settings2]] as const;

export function App() {
  const hash = useHash(); const [page = 'overview', arg] = hash.split('/'); const prefs = useLab((s) => s.prefs); const [ask, setAsk] = useState(false); const booting = useLab((s) => s.booting); const endBoot = useCallback(() => { useLab.setState({ booting: false }); }, []);
  useEffect(() => {
    connect(); const need = () => { setAsk(true); }; needToken.addEventListener('need', need);
    void api('agent-events?limit=120').then((feed) => { useLab.setState({ feed }); }).catch(() => {}); void api('events?limit=80').then((events) => { useLab.setState({ events }); }).catch(() => {}); void api('settings').then((s) => { useLab.setState({ alertLevel: s.values.alertLevel }); }).catch(() => {});
    return () => { needToken.removeEventListener('need', need); };
  }, []);
  return <MotionConfig reducedMotion={prefs.reducedMotion ? 'always' : 'user'}><div inert={booting && !ask} className={`min-h-dvh lg:grid lg:grid-cols-[212px_minmax(0,1fr)] ${prefs.reducedMotion ? 'reduce-motion' : ''}`}>
    <nav aria-label="Main" className="hidden lg:flex flex-col sticky top-0 h-dvh border-r border-line px-3 py-4 gap-0.5 overflow-y-auto"><a href="#/overview" className="flex items-center gap-2.5 px-2 mb-4 font-semibold tracking-tight"><img src="/icon.svg" alt="" width={26} height={26} />Memecoin Lab</a>
      {NAV.map(([k, l, I]) => <a key={k} href={`#/${k}`} aria-current={page === k ? 'page' : undefined} className={`flex items-center gap-2.5 h-9 px-2.5 rounded-lg ${page === k ? 'bg-raised text-ink font-medium' : 'text-ink2 hover:text-ink hover:bg-raised/60'}`}><I size={16} aria-hidden />{l}</a>)}
      <p className="mt-auto pt-6 px-2 text-xs text-ink3">Paper trading only. No wallet, no keys, no real orders.</p></nav>
    <div className="min-w-0 pb-20 lg:pb-8"><TopBar /><main className={`px-4 sm:px-6 ${page === 'overview' ? 'pt-4' : 'pt-5 max-w-[1560px]'}`}>
      <Suspense fallback={<Skeleton h={320} />}>{page === 'radar' ? <RadarView /> : page === 'token' && arg ? <Token key={arg} mint={arg} /> : page === 'arena' ? <Arena /> : page === 'runners' ? <Runners /> : page === 'agents' ? <Agents /> : page === 'security' ? <Security /> : page === 'wallets' ? <Wallets /> : page === 'analytics' ? <Analytics /> : page === 'history' ? <HistoryView open={arg} /> : page === 'research' ? <Research tab={arg} mint={hash.split('/')[2]} /> : page === 'system' ? <System /> : page === 'settings' ? <Settings /> : <Overview />}</Suspense>
    </main></div>
    <nav aria-label="Main" className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-surface border-t border-line flex overflow-x-auto pb-[env(safe-area-inset-bottom)]">{NAV.map(([k, l, I]) => <a key={k} href={`#/${k}`} aria-current={page === k ? 'page' : undefined} className={`flex flex-col items-center justify-center gap-1 min-w-[76px] h-14 text-[11px] ${page === k ? 'text-ink' : 'text-ink3'}`}><I size={18} aria-hidden />{l}</a>)}</nav>
    <Toasts slim={page === 'overview'} />{ask && <TokenPrompt done={() => { setAsk(false); }} />}
  </div>{booting && !ask && <div className={prefs.reducedMotion ? 'reduce-motion' : ''}><Boot onDone={endBoot} /></div>}</MotionConfig>;
}

function TopBar() {
  const { conn, lastMsg, status, portfolio: p } = useLab(); const now = useNow(); const stale = conn === 'live' && lastMsg > 0 && now - lastMsg > 15_000; const [err, setErr] = useState<string | null>(null);
  const label = conn === 'live' ? (stale ? `No data for ${Math.round((now - lastMsg) / 1000)}s` : 'Live') : conn === 'connecting' ? 'Connecting' : 'Offline, reconnecting';
  const kill = async () => { setErr(null); try { await api('settings', { method: 'PATCH', body: { values: { killSwitch: !status?.killSwitch }, reason: 'Kill switch button' } }); } catch (e) { setErr((e as Error).message); } };
  return <header className="sticky top-0 z-20 bg-bg/90 backdrop-blur border-b border-line"><div className="flex items-center gap-x-5 gap-y-1 px-4 sm:px-6 min-h-13 py-2 flex-wrap">
    <span className="inline-flex items-center gap-2" role="status"><i className={`size-2 rounded-full ${conn === 'live' && !stale ? 'bg-live' : conn === 'connecting' ? 'bg-ink3' : 'bg-warn'}`} />{label}</span>
    <span className="rounded-md border border-line px-2 py-0.5 text-xs text-ink2">Paper</span>
    {p && <span className="num hidden sm:inline"><span className="text-ink3">Equity </span><Live v={p.equitySol}>{sol(p.equitySol)} SOL</Live> <span className={tone(p.returnPct)}>{spct(p.returnPct, 2)}</span></span>}
    {status?.solUsd != null && <span className="num hidden md:inline"><span className="text-ink3">SOL </span><Live v={status.solUsd}>{usd(status.solUsd)}</Live></span>}
    {status && <span className="hidden xl:inline text-ink2"><Activity size={14} className="inline mr-1.5 text-ink3" />{status.market.regime}</span>}
    <span className="ml-auto flex items-center gap-3">{status && !status.entriesAllowed && !status.killSwitch && <span className="text-warn text-xs max-w-[28ch] truncate" title={status.entryBlockers.join('; ')}>Entries paused: {status.entryBlockers[0]}</span>}
      {status && <button className={`btn ${status.killSwitch ? 'btn-danger' : ''}`} aria-pressed={status.killSwitch} onClick={() => void kill()} title="Stops new entries. Open positions keep being managed.">{status.killSwitch ? 'Kill switch on: resume entries' : 'Stop entries'}</button>}</span></div>
    {err && <div className="px-6 pb-2"><ErrorBox msg={err} /></div>}</header>;
}
function Toasts({ slim }: { slim: boolean }) {
  const toasts = useLab((s) => s.toasts); const dismiss = useLab((s) => s.dismiss); const first = toasts[0];
  // The overview is meant to be left open, so a notice makes room by itself. It stays in the alert list.
  useEffect(() => { if (!slim || !first) return; const x = setTimeout(() => { dismiss(first.id); }, 15_000); return () => { clearTimeout(x); }; }, [slim, first, dismiss]);
  if (slim) return <div aria-live="polite">{first && <div className="notice panel bg-raised shadow-2xl"><i className={`size-2 rounded-full shrink-0 ${first.level === 'critical' ? 'bg-down' : first.level === 'warn' ? 'bg-warn' : 'bg-live'}`} /><p title={first.message}>{first.message}</p><span className="ml-auto shrink-0 text-xs text-ink3 whitespace-nowrap">{toasts.length > 1 && <a className="hover:text-ink" href="#/system">+{toasts.length - 1} more</a>}</span><button className="shrink-0 text-ink3 hover:text-ink" aria-label="Dismiss" onClick={() => { dismiss(first.id); }}><X size={15} /></button></div>}</div>;
  return <div aria-live="polite" className="fixed right-4 bottom-20 lg:bottom-4 z-50 flex flex-col gap-2 w-[min(360px,calc(100vw-2rem))]"><AnimatePresence>{toasts.map((t) => <motion.div key={t.id} layout initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="panel bg-raised p-3 flex gap-3 shadow-2xl"><i className={`size-2 rounded-full mt-1.5 shrink-0 ${t.level === 'critical' ? 'bg-down' : t.level === 'warn' ? 'bg-warn' : 'bg-live'}`} /><div className="min-w-0"><p className="break-words">{t.message}</p><p className="text-ink3 text-xs mt-0.5">{ago(t.ts)}{t.mint && <> · <a className="text-live" href={`#/token/${t.mint}`}>Open token</a></>}</p></div><button className="ml-auto self-start text-ink3 hover:text-ink" aria-label="Dismiss" onClick={() => { dismiss(t.id); }}><X size={15} /></button></motion.div>)}</AnimatePresence></div>;
}
function TokenPrompt({ done }: { done: () => void }) {
  const [v, set] = useState('');
  return <div className="fixed inset-0 z-50 bg-black/60 grid place-items-center p-4"><form className="panel p-5 w-full max-w-sm space-y-3" onSubmit={(e) => { e.preventDefault(); setToken(v.trim()); done(); reconnect(); location.reload(); }}><h2 className="font-semibold">API token required</h2><p className="text-ink2">Enter the value of API_TOKEN from the server configuration. This is not a wallet key.</p><input autoFocus className="field w-full" type="password" value={v} onChange={(e) => { set(e.target.value); }} aria-label="API token" /><button className="btn btn-main" disabled={!v.trim()}>Connect</button></form></div>;
}
