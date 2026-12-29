import { Source } from '../core/http.ts';
import { log } from '../core/log.ts';
import { errMsg } from '../core/util.ts';

/** PumpPortal free WebSocket streams: token creations and migrations. (Per-token trades are paid, so not used.) */
export const pumpportal = new Source('pumpportal-ws', 0, false);
export interface PumpCreate { txType: 'create'; signature: string; mint: string; traderPublicKey: string; name?: string; symbol?: string; initialBuy?: number; solAmount?: number; marketCapSol?: number; bondingCurveKey?: string; pool?: string }
export interface PumpMigrate { txType: 'migrate'; signature: string; mint: string; pool?: string }

export class PumpStream {
  private ws: WebSocket | null = null;
  private stopped = false;
  private attempt = 0;
  private lastMsg = 0;
  private watchdog: NodeJS.Timeout | null = null;
  private retry: NodeJS.Timeout | null = null;

  constructor(private readonly onCreate: (m: PumpCreate) => void, private readonly onMigrate: (m: PumpMigrate) => void) {}

  start() {
    this.connect();
    // The stream normally delivers several launches a minute; long silence means a dead socket.
    this.watchdog = setInterval(() => { if (Date.now() - this.lastMsg > 120_000) this.ws?.close(); }, 30_000);
  }

  private connect() {
    if (this.stopped) return;
    this.lastMsg = Date.now();
    const ws = new WebSocket('wss://pumpportal.fun/api/data');
    this.ws = ws;
    ws.onopen = () => {
      this.attempt = 0; pumpportal.ok();
      ws.send(JSON.stringify({ method: 'subscribeNewToken' }));
      ws.send(JSON.stringify({ method: 'subscribeMigration' }));
    };
    ws.onmessage = (e) => {
      this.lastMsg = Date.now();
      try {
        const m = JSON.parse(String(e.data)) as PumpCreate | PumpMigrate | { message: string };
        if (!('txType' in m)) return;
        pumpportal.ok();
        if (m.txType === 'create') this.onCreate(m); else if (m.txType === 'migrate') this.onMigrate(m);
      } catch (err) { log.warn({ err: errMsg(err) }, 'bad pumpportal message'); }
    };
    ws.onerror = () => { pumpportal.fail('websocket error'); };
    ws.onclose = () => {
      if (this.stopped || this.ws !== ws) return;
      const wait = Math.min(60_000, 1000 * 2 ** this.attempt++) * (0.7 + Math.random() * 0.6);
      this.retry = setTimeout(() => { this.connect(); }, wait);
    };
  }

  stop() {
    this.stopped = true;
    if (this.watchdog) clearInterval(this.watchdog);
    if (this.retry) clearTimeout(this.retry);
    this.ws?.close();
  }
}
