import { create } from 'zustand';
import type { AgentEvent, AgentStatus, PortfolioDto, PositionDto, RadarRow, SystemEvent, SystemStatus, WsMessage } from '../../shared/types.ts';
import { getToken } from './api.ts';
import { type TileId, TILES } from './flows.ts';

export interface Prefs { reducedMotion: boolean; /** play the start-up sequence */ startup: boolean; dense: boolean; board: { id: TileId; on: boolean }[]; radarCols: Record<string, boolean>; currency: 'SOL' | 'USD'; overview3d: boolean; /** light of the 3D overview, 20 to 100 */ glow: number }
const defaults: Prefs = { reducedMotion: false, startup: true, dense: false, board: TILES.map((id) => ({ id, on: true })), radarCols: {}, currency: 'SOL', overview3d: true, glow: 55 };
const loadPrefs = (): Prefs => { try { const p = { ...defaults, ...JSON.parse(localStorage.getItem('lab.prefs') ?? '{}') } as Prefs; p.board = [...p.board.filter((x) => TILES.includes(x.id)), ...TILES.filter((id) => !p.board.some((x) => x.id === id)).map((id) => ({ id, on: true }))]; return p; } catch { return defaults; } };

interface State {
  booting: boolean; conn: 'connecting' | 'live' | 'offline'; lastMsg: number; status: SystemStatus | null; portfolio: PortfolioDto | null; positions: PositionDto[] | null; radar: RadarRow[] | null; agents: AgentStatus[]; feed: AgentEvent[]; events: SystemEvent[]; toasts: SystemEvent[]; alertLevel: SystemEvent['level']; prefs: Prefs;
  setPrefs: (p: Partial<Prefs>) => void; dismiss: (id: number | undefined) => void; seed: (p: Partial<State>) => void;
}
export const useLab = create<State>((set) => ({
  booting: false, conn: 'connecting', lastMsg: 0, status: null, portfolio: null, positions: null, radar: null, agents: [], feed: [], events: [], toasts: [], alertLevel: 'critical', prefs: loadPrefs(),
  setPrefs: (p) => { set((s) => { const prefs = { ...s.prefs, ...p }; localStorage.setItem('lab.prefs', JSON.stringify(prefs)); return { prefs }; }); },
  dismiss: (id) => { set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })); }, seed: (p) => { set(p); },
}));

const LEVEL = { info: 0, warn: 1, critical: 2 };
function apply(m: WsMessage) {
  const now = Date.now();
  useLab.setState((s) => {
    switch (m.t) {
      case 'status': return { status: m.d, lastMsg: now };
      case 'portfolio': return { portfolio: m.d, lastMsg: now };
      case 'positions': return { positions: m.d, lastMsg: now };
      case 'radar': return { radar: m.d, lastMsg: now };
      case 'agents': return { agents: m.d, lastMsg: now };
      case 'agent_event': return { feed: [m.d, ...s.feed].slice(0, 300), lastMsg: now };
      case 'event': return { events: [m.d, ...s.events].slice(0, 200), toasts: LEVEL[m.d.level] >= LEVEL[s.alertLevel] ? [m.d, ...s.toasts].slice(0, 4) : s.toasts, lastMsg: now };
    }
  });
}
let ws: WebSocket | null = null; let tries = 0;
export function connect() {
  if (ws && ws.readyState <= 1) return;
  useLab.setState({ conn: tries ? 'offline' : 'connecting' });
  document.addEventListener('visibilitychange', onShow); // adding the same listener again has no effect
  const t = getToken(); const sock = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/ws${t ? `?token=${encodeURIComponent(t)}` : ''}`); ws = sock;
  sock.onopen = () => { tries = 0; useLab.setState({ conn: 'live' }); };
  sock.onmessage = (e) => { apply(JSON.parse(String(e.data)) as WsMessage); };
  sock.onclose = () => { if (ws !== sock) return; useLab.setState({ conn: 'offline' }); setTimeout(connect, Math.min(15_000, 800 * 2 ** tries++)); };
}
/** Reconnect with a new token. */
export function reconnect() { const old = ws; ws = null; old?.close(); tries = 0; connect(); }
// A phone cuts the connection of an app in the background, sometimes without a close event. The server sends every second, so silence means it is gone.
const onShow = () => { if (!document.hidden && ws && Date.now() - useLab.getState().lastMsg > 5000) reconnect(); };
