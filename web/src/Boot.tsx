import { AlertTriangle, Check } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AgentStatus, PortfolioDto, SystemStatus } from '../../shared/types.ts';
import { sol } from './format.ts';
import { useLab } from './store.ts';

const KEY = 'lab.booted';
/** Plays once per browser tab, so a reload while working does not get in the way. */
export const shouldBoot = () => { try { return useLab.getState().prefs.startup && !sessionStorage.getItem(KEY); } catch { return false; } };

type Level = 'wait' | 'ok' | 'warn';
export interface BootCheck { label: string; level: Level; text: string }
export interface BootInput { conn: 'connecting' | 'live' | 'offline'; status: SystemStatus | null; agents: AgentStatus[]; portfolio: PortfolioDto | null }

/** Every line reports what the server really said. Nothing turns green on a timer. */
export function bootChecks({ conn, status: s, agents, portfolio: p }: BootInput): BootCheck[] {
  const c = (label: string, level: Level, text: string): BootCheck => ({ label, level, text });
  const crit = s?.sources.filter((x) => x.critical) ?? []; const up = crit.filter((x) => x.status === 'ok').length; const bad = crit.some((x) => x.status === 'down' || x.status === 'degraded');
  return [
    c('Server link', conn === 'live' ? 'ok' : 'wait', conn === 'live' ? 'Connected' : conn === 'offline' ? 'Not reachable, retrying' : 'Connecting'),
    c('Database', s ? 'ok' : 'wait', s ? 'Online' : 'Waiting'),
    c('Market data', !crit.length ? 'wait' : up === crit.length ? 'ok' : bad ? 'warn' : 'wait', crit.length ? `${up} of ${crit.length} main sources` : 'Waiting'),
    c('Token radar', s?.universe ? 'ok' : 'wait', s?.universe ? `${s.universe} tokens tracked` : 'Scanning'),
    c('AI agents', agents.length ? (agents.some((a) => a.state === 'Error') ? 'warn' : 'ok') : 'wait', agents.length ? `${agents.length} reporting` : 'Waiting'),
    c('Paper wallet', p ? 'ok' : 'wait', p ? `${sol(p.equitySol)} SOL` : 'Waiting'),
    c('Risk control', !s ? 'wait' : s.entriesAllowed ? 'ok' : s.killSwitch ? 'warn' : 'wait', !s ? 'Waiting' : s.entriesAllowed ? 'Entries allowed' : s.entryBlockers[0] ?? 'Entries paused'),
  ];
}

const BARS = [
  'M64.6 237.9c2.4-2.4 5.7-3.8 9.2-3.8h317.4c5.8 0 8.7 7 4.6 11.1l-62.7 62.7c-2.4 2.4-5.7 3.8-9.2 3.8H6.5c-5.8 0-8.7-7-4.6-11.1l62.7-62.7z',
  'M333.1 120.1c-2.4-2.4-5.7-3.8-9.2-3.8H6.5c-5.8 0-8.7 7-4.6 11.1l62.7 62.7c2.4 2.4 5.7 3.8 9.2 3.8h317.4c5.8 0 8.7-7 4.6-11.1l-62.7-62.7z',
  'M64.6 3.8C67.1 1.4 70.4 0 73.8 0h317.4c5.8 0 8.7 7 4.6 11.1l-62.7 62.7c-2.4 2.4-5.7 3.8-9.2 3.8H6.5c-5.8 0-8.7-7-4.6-11.1L64.6 3.8z',
];
// One circuit trace per check, from the screen edge to the logo at (720, 300).
const TRACES = ['M0 180H300L400 280H560', 'M1440 150H1160L1040 270H880', 'M0 420H240L320 340H560', 'M1440 450H1190L1090 350H880', 'M150 0V60L330 240H560', 'M1290 0V70L1130 230H880', 'M720 0V170'];
// Two strikes, each a main bolt with a branch. Two soft flashes in 1.7 s stay well under the three-per-second limit for photosensitivity.
// Drawn in the coordinates of the logo, so they always hit it.
const BOLTS = [['M930 -330L800 -236L826 -204L684 -150L712 -116L560 -84L584 -48L392 6', 'M684 -150L640 -236L596 -226L548 -300', 'M560 -84L500 -140L462 -128L418 -186'], ['M-560 -300L-420 -226L-436 -190L-290 -150L-308 -108L-150 -74L-168 -30L20 66', 'M-290 -150L-236 -232L-196 -218L-150 -290', 'M-150 -74L-96 -118L-60 -100L-4 -150']];
const IGNITE = 1700; const STEP = 330; const HOLD = 1300; const OUT = 850; const GIVE_UP = 12_000;

export function Boot({ onDone }: { onDone: () => void }) {
  const conn = useLab((s) => s.conn); const status = useLab((s) => s.status); const agents = useLab((s) => s.agents); const portfolio = useLab((s) => s.portfolio); const pref = useLab((s) => s.prefs.reducedMotion);
  const calm = !!useReducedMotion() || pref; const checks = bootChecks({ conn, status, agents, portfolio });
  const [phase, setPhase] = useState<'ignite' | 'warm' | 'ready' | 'out'>('ignite'); const [lit, setLit] = useState(0); const box = useRef<HTMLDivElement>(null);
  const leave = useCallback(() => { setPhase('out'); }, []);
  const next = checks[lit]; const settled = next ? next.level !== 'wait' : true;

  useEffect(() => { box.current?.focus({ preventScroll: true }); const k = (e: KeyboardEvent) => { if (e.key === 'Escape') leave(); }; addEventListener('keydown', k); return () => { removeEventListener('keydown', k); }; }, [leave]);
  useEffect(() => { if (phase !== 'ignite') return; const t = setTimeout(() => { setPhase('warm'); }, calm ? 200 : IGNITE); return () => { clearTimeout(t); }; }, [phase, calm]);
  useEffect(() => { if (phase !== 'warm' || !settled) return; const t = setTimeout(() => { if (lit < checks.length) setLit(lit + 1); else setPhase('ready'); }, calm ? 60 : STEP); return () => { clearTimeout(t); }; }, [phase, settled, lit, calm, checks.length]);
  // Never lock anyone out: open the dashboard, which shows the connection problem itself.
  useEffect(() => { const t = setTimeout(() => { setPhase((p) => (p === 'out' ? p : 'ready')); }, GIVE_UP); return () => { clearTimeout(t); }; }, []);
  useEffect(() => { if (phase !== 'ready') return; const t = setTimeout(leave, HOLD); return () => { clearTimeout(t); }; }, [phase, leave]);
  useEffect(() => { if (phase !== 'out') return; const t = setTimeout(() => { try { sessionStorage.setItem(KEY, '1'); } catch { /* storage blocked */ } onDone(); }, calm ? 200 : OUT); return () => { clearTimeout(t); }; }, [phase, calm, onDone]);

  const on = phase !== 'ignite'; const ready = phase === 'ready' || phase === 'out'; const issues = checks.filter((c) => c.level !== 'ok').length;
  const line = !ready ? (on ? `Warming up, ${lit} of ${checks.length}` : 'Powering on') : issues === 0 ? 'All set' : checks[0]!.level === 'wait' ? 'Server not reachable' : `Ready, ${issues} ${issues === 1 ? 'item needs' : 'items need'} attention`;
  const power = ready ? 1 : lit / checks.length;
  return <div ref={box} tabIndex={-1} className={`boot ${phase === 'out' ? 'boot-out' : ''}`} role="dialog" aria-modal="true" aria-label="Starting up">
    <svg className="absolute inset-0 size-full" viewBox="0 0 1440 900" preserveAspectRatio="xMidYMin slice" aria-hidden>
      {TRACES.map((d, i) => { const c = checks[i]!; const col = c.level === 'warn' ? '#e3a32b' : i % 2 ? '#9945ff' : '#14f195'; return <g key={d} fill="none" strokeWidth={1.5}><path d={d} stroke="#1a2130" />{i < lit && <><motion.path d={d} stroke={col} initial={{ pathLength: calm ? 1 : 0, opacity: .9 }} animate={{ pathLength: 1, opacity: .45 }} transition={{ duration: .55, ease: 'easeOut' }} />{!calm && <path d={d} stroke={col} strokeWidth={3} strokeLinecap="round" pathLength={100} className="boot-pulse" />}</>}</g>; })}
    </svg>
    <div className="boot-core">
      <div className="relative w-[min(300px,58vw)]">
        <motion.div className="boot-glow" initial={{ opacity: 0 }} animate={{ opacity: on ? .35 + power * .6 : calm ? .3 : [0, 0, 1, .2, .2, 1, .35] }} transition={on || calm ? { duration: .6 } : { duration: 1.65, times: [0, .29, .32, .52, .65, .69, 1] }} aria-hidden />
        {!calm && ready && <><i className="boot-ring" aria-hidden /><i className="boot-ring" style={{ animationDelay: '.16s' }} aria-hidden /></>}
        <motion.svg viewBox="0 0 397.7 311.7" className="relative block w-full overflow-visible" role="img" aria-label="Solana logo" animate={ready && !calm ? { scale: [1, 1.07, 1] } : { scale: 1 }} transition={{ duration: .7 }}>
          <defs><linearGradient id="sol-g" gradientUnits="userSpaceOnUse" x1="360.9" y1="-37.5" x2="141.2" y2="383.3"><stop offset="0" stopColor="#00ffa3" /><stop offset="1" stopColor="#dc1fff" /></linearGradient><clipPath id="sol-c">{BARS.map((d) => <path key={d} d={d} />)}</clipPath></defs>
          {BARS.map((d, i) => <g key={d}>
            <motion.path d={d} fill="#0f141d" stroke="url(#sol-g)" strokeWidth={2} initial={{ pathLength: calm ? 1 : 0 }} animate={{ pathLength: 1 }} transition={{ duration: .5, delay: i * .1 }} />
            <motion.path d={d} fill="url(#sol-g)" initial={{ opacity: calm ? 1 : 0 }} animate={{ opacity: calm ? 1 : [0, .55, .2, 1] }} transition={{ delay: .62 + i * .28, duration: .5, times: [0, .25, .5, 1] }} /></g>)}
          {!calm && ready && <g clipPath="url(#sol-c)"><rect className="boot-sheen" x="-160" y="-20" width="110" height="360" fill="#fff" opacity=".55" /></g>}
        </motion.svg>
        <svg viewBox="0 0 397.7 311.7" className="absolute inset-0 w-full overflow-visible pointer-events-none" aria-hidden>{!calm && phase === 'ignite' && BOLTS.map((paths, i) => <motion.g key={paths[0]} fill="none" strokeLinejoin="round" initial={{ opacity: 0 }} animate={{ opacity: [0, 1, 1, 0] }} transition={{ delay: .3 + i * .6, duration: .55, times: [0, .02, .5, 1] }}>
        {paths.map((d, k) => [['#7c3aed', 20, .3], ['#b794ff', 8, .75], ['#ffffff', 3, 1]].map(([c, w, o]) => <motion.path key={`${d}${c}`} d={d} stroke={c as string} strokeWidth={(w as number) / (k + 1) ** .6} strokeOpacity={o as number} initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ delay: .3 + i * .6 + k * .07, duration: .13, ease: 'linear' }} />))}</motion.g>)}</svg>
      </div>
      <motion.h1 className="mt-9 text-center text-[clamp(26px,4.6vw,46px)] leading-[1.1] font-semibold tracking-tight text-balance" initial={{ opacity: 0, y: 14 }} animate={{ opacity: on ? 1 : 0, y: on ? 0 : 14 }} transition={{ duration: .5 }}>AI Trading Command Center</motion.h1>
      <div className="mt-3 h-10 text-lg" aria-live="polite"><AnimatePresence mode="wait" initial={false}><motion.p key={ready ? 'ready' : on ? 'warm' : 'ignite'} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: .18 }} className={`num ${!ready ? 'text-ink2' : issues ? 'text-warn' : 'text-up font-semibold text-3xl tracking-tight'}`}>{line}</motion.p></AnimatePresence></div>
      <div className="mt-4 h-0.5 w-[min(300px,58vw)] bg-line rounded-full overflow-hidden" aria-hidden><motion.div className="h-full origin-left" style={{ background: 'linear-gradient(90deg,#9945ff,#14f195)' }} initial={{ scaleX: 0 }} animate={{ scaleX: power }} transition={{ duration: .3 }} /></div>
      <ul className="mt-7 grid sm:grid-cols-2 gap-x-12 gap-y-2.5 w-[min(620px,calc(100vw-48px))]">{checks.map((c, i) => { const shown = i < lit || ready; const now = i === lit && phase === 'warm'; return <li key={c.label} className={`flex items-center gap-2.5 min-w-0 transition-opacity duration-300 ${shown || now ? '' : 'opacity-35'} ${i === checks.length - 1 ? 'sm:col-span-2 sm:w-1/2 sm:pr-6' : ''}`}>
        <span className="size-4 grid place-items-center shrink-0">{shown && c.level === 'ok' ? <Check size={16} className="text-up" aria-hidden /> : shown ? <AlertTriangle size={15} className="text-warn" aria-hidden /> : <i className={`size-1.5 rounded-full ${now ? 'bg-live animate-pulse' : 'bg-ink3'}`} />}</span>
        <span className="shrink-0">{c.label}</span><span className={`ml-auto truncate num ${shown && c.level !== 'ok' ? 'text-warn' : 'text-ink2'}`} title={c.text}>{shown || now ? c.text : ''}</span></li>; })}</ul>
    </div>
    <button className="btn absolute right-4 top-4" onClick={leave}>Skip</button>
    <p className="absolute bottom-4 inset-x-0 text-center text-xs text-ink3 px-4">Paper trading only. An independent project, not affiliated with Solana.</p>
  </div>;
}
