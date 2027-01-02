import { randomBytes } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import type { SystemEvent } from '../../../shared/types.ts';
import { errMsg } from './util.ts';

/** Short messages to a phone through ntfy. Only a coin's symbol and the result leave this machine: no addresses, balances or keys. */
export interface PhoneMessage { title: string; body: string; /** 1 quiet, 3 normal, 5 urgent */ priority?: 1 | 2 | 3 | 4 | 5; tag?: string }
export interface PhoneStatus { on: boolean; problem: string | null; sent: number; lastSentAt: number | null; waiting: number; lastError: string | null }

/** Anyone who knows the channel name can read along, so a name that could be guessed is refused. */
export const topicOk = (t: string) => /^[A-Za-z0-9_-]{24,64}$/.test(t);
export const newTopic = () => `lab-${randomBytes(18).toString('base64url')}`;

const HOUR = 3_600_000;
interface Waiting { m: PhoneMessage; at: number; tries: number }
type Send = (url: string, init: RequestInit) => Promise<{ ok: boolean; status: number }>;

/** Sends in order and tries again when the network is down. It never throws and nothing in the lab waits for it. */
export class Notifier {
  private readonly queue: Waiting[] = []; private timer: NodeJS.Timeout | null = null; private busy: Promise<void> | null = null; private sent = 0; private lastSentAt: number | null = null; private lastError: string | null = null;
  private readonly problem: string | null; readonly on: boolean;
  constructor(readonly topic: string, private readonly url: string, private readonly send: Send = fetch, private readonly waitMs = 5000) {
    this.problem = !topic ? null : !topicOk(topic) ? 'NTFY_TOPIC must be 24 to 64 letters, digits, - or _' : !/^https:\/\/|^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(`${url}/`) ? 'NTFY_URL must start with https://' : null; this.on = Boolean(topic) && this.problem === null;
  }
  push(m: PhoneMessage | null) { if (!m || !this.on) return; this.queue.push({ m, at: Date.now(), tries: 0 }); if (this.queue.length > 50) this.queue.shift(); if (!this.timer) this.kick(); }
  private kick() { this.busy ??= this.drain().finally(() => { this.busy = null; }); }
  private async drain() {
    for (let w = this.queue[0]; w; w = this.queue[0]) {
      if (Date.now() - w.at > 6 * HOUR) { this.queue.shift(); continue; }
      const late = Date.now() - w.at > 120_000 ? ` (at ${new Date(w.at).toTimeString().slice(0, 5)})` : ''; let retry = true;
      try {
        const r = await this.send(this.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ topic: this.topic, title: w.m.title, message: w.m.body + late, priority: w.m.priority ?? 3, ...(w.m.tag ? { tags: [w.m.tag] } : {}) }), signal: AbortSignal.timeout(10_000) });
        if (r.ok) { this.queue.splice(this.queue.indexOf(w), 1); this.sent++; this.lastSentAt = Date.now(); this.lastError = null; continue; }
        this.lastError = `The message service answered ${r.status}`; retry = r.status === 429 || r.status >= 500;
      } catch (e) { this.lastError = errMsg(e).replaceAll(this.topic, '***'); }
      if (!retry) { this.queue.splice(this.queue.indexOf(w), 1); continue; }
      this.timer = setTimeout(() => { this.timer = null; this.kick(); }, Math.min(300_000, this.waitMs * 2 ** w.tries++)); this.timer.unref(); return;
    }
  }
  /** Gives messages that are on their way a moment to leave. */
  async flush(ms = 3000) { await Promise.race([this.busy ?? Promise.resolve(), new Promise((r) => { setTimeout(r, ms).unref(); })]); }
  status(): PhoneStatus { return { on: this.on, problem: this.problem, sent: this.sent, lastSentAt: this.lastSentAt, waiting: this.queue.length, lastError: this.lastError }; }
}

/** Symbols are chosen by whoever made the coin: keep them short and free of links and control characters. */
const coin = (x: unknown) => String(x ?? '').replace(/[^\p{L}\p{N}$_-]/gu, '').slice(0, 14) || 'A coin';
const amount = (x: unknown) => { const n = Number(x); return `${n > 0 ? '+' : ''}${n.toFixed(3)} SOL`; };
const WHY: [RegExp, string][] = [[/^Stop loss/, 'Stop loss'], [/^Small win/, 'Small win taken'], [/^Profit protection/, 'Rest sold near cost, after an earlier sale'], [/^No capital recovery/, 'Time limit reached'], [/from its peak, trailing/, 'Fell back from its peak'], [/^Closed manually/, 'Closed by hand'], [/liquidity|sell route|rug/i, 'Liquidity was pulled or nobody buys any more'], [/^Security veto/, 'Failed a security check'], [/^Creator/, 'The creator sold']];

/** The few events worth a message. Everything else stays in the dashboard. */
export function phoneMessage(e: Pick<SystemEvent, 'type' | 'data'>): PhoneMessage | null {
  const d = (e.data ?? {}) as Record<string, unknown>; const c = coin(d.symbol);
  switch (e.type) {
    case 'ENTRY': return { title: `Bought ${c}`, body: `${Number(d.sol)} SOL, paper trade`, tag: 'shopping_cart' };
    case 'PART_SOLD': return { title: `Sold part of ${c}`, body: `${Number(d.sol).toFixed(3)} SOL back at a profit`, tag: 'moneybag' };
    case 'CAPITAL_RECOVERED': return { title: `${c}: all of the cost is back`, body: 'The rest keeps running', tag: 'rocket' };
    case 'TRADE_CLOSED': {
      const pnl = Number(d.pnl); const why = WHY.find(([r]) => r.test(String(d.reason ?? '')))?.[1] ?? 'Sold'; const known = d.pnl != null && Number.isFinite(pnl);
      return { title: known ? `${c} closed: ${amount(pnl)}` : `${c} closed`, body: `${why}${known && d.pct != null ? `, ${Number(d.pct) > 0 ? '+' : ''}${Number(d.pct).toFixed(0)}%` : ''}. Paper trade`, priority: known && pnl < 0 ? 4 : 3, tag: known && pnl > 0 ? 'white_check_mark' : 'small_red_triangle_down' };
    }
    case 'TRADE_MILESTONE': { const n = Number(d.closed); const w = Number(d.wins); return { title: `${n} trades closed: ${amount(d.pnl)}`, body: `${w} won, ${n - w} lost. Time to review the rules. Paper trades`, priority: 4, tag: 'bar_chart' }; }
    case 'BACKUP_FAILED': return { title: 'Backup failed', body: 'Open the System page for details', tag: 'warning' };
    default: return null;
  }
}

/** Says once that buying has been held up for a while, and once that it goes on. */
export function pauseNotice(after = 600_000) {
  let since: number | null = null; let said = false;
  return (blockers: string[], now = Date.now()): PhoneMessage | null => {
    if (blockers.length) { since ??= now; if (said || now - since < after) return null; said = true; return { title: 'Buying is paused', body: `${blockers[0]}. Open positions are still watched`, priority: 4, tag: 'warning' }; }
    since = null; if (!said) return null; said = false; return { title: 'Buying goes on', body: 'All data sources work again', tag: 'white_check_mark' };
  };
}

// Usage: npm run notify -- setup | test
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const what = process.argv[2]; const file = '.env'; const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
  if (what === 'setup') {
    if (/^NTFY_TOPIC=\S/m.test(text)) console.log('A channel is already set. Nothing changed.');
    else { appendFileSync(file, `${text && !text.endsWith('\n') ? '\n' : ''}NTFY_TOPIC=${newTopic()}\n`); chmodSync(file, 0o600); console.log('A secret channel was added to .env. Restart the lab, then open the System page to see its name.'); }
  } else if (what === 'test') {
    const { env } = await import('../config/env.ts'); const n = new Notifier(env.ntfyTopic, env.ntfyUrl); n.push({ title: 'Test message', body: 'Messages from the lab arrive on this phone', tag: 'bell' }); await n.flush(12_000); const s = n.status();
    console.log(s.sent ? 'Sent.' : `Not sent: ${s.problem ?? s.lastError ?? 'NTFY_TOPIC is not set'}`); process.exitCode = s.sent ? 0 : 1;
  } else { console.error('Use: npm run notify -- setup | test'); process.exitCode = 1; }
}
