import { describe, expect, it } from 'vitest';
import { newTopic, Notifier, pauseNotice, phoneMessage, topicOk } from '../src/core/notify.ts';

const topic = newTopic(); const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const box = (answers: (number | Error)[] = []) => { const got: { url: string; b: { topic: string; title: string; message: string } }[] = []; return { got, send: async (url: string, i: RequestInit) => { const a = answers.shift() ?? 200; if (a instanceof Error) throw a; if (a < 300) got.push({ url, b: JSON.parse(i.body as string) }); return { ok: a < 300, status: a }; } }; };

describe('phone messages', () => {
  it('are off without a channel, and refuse a name that can be guessed or an open connection', () => {
    const b = box(); for (const [t, u] of [['', 'https://ntfy.sh'], ['solana', 'https://ntfy.sh'], [topic, 'http://ntfy.sh']] as const) { const n = new Notifier(t, u, b.send); n.push({ title: 'a', body: 'b' }); expect(n.on).toBe(false); } expect(b.got).toHaveLength(0); expect(topicOk(topic)).toBe(true); expect(newTopic()).not.toBe(topic);
  });
  it('keep their order through an outage and arrive once', async () => {
    const b = box([new Error('offline'), 500, 429]); const n = new Notifier(topic, 'https://ntfy.sh', b.send, 5); n.push({ title: 'one', body: '' }); n.push({ title: 'two', body: '' }); await wait(120);
    expect(b.got.map((x) => x.b.title)).toEqual(['one', 'two']); expect(b.got[0]!.url).not.toContain(topic); expect(n.status()).toMatchObject({ sent: 2, waiting: 0, lastError: null });
  });
  it('drop a refused message and go on', async () => { const b = box([400]); const n = new Notifier(topic, 'https://ntfy.sh', b.send, 5); n.push({ title: 'bad', body: '' }); n.push({ title: 'good', body: '' }); await n.flush(); expect(b.got.map((x) => x.b.title)).toEqual(['good']); });
  it('say what happened without addresses or links', () => {
    const closed = (reason: string, pnl: number | null, pct: number | null) => phoneMessage({ type: 'TRADE_CLOSED', data: { symbol: 'QZEC', reason, pnl, pct } })!;
    expect(closed('Stop loss: exit value is 21% below cost', -0.105, -21)).toMatchObject({ title: 'QZEC closed: -0.105 SOL', body: 'Stop loss, -21%. Paper trade', priority: 4 }); expect(closed('Fell 37.1% from its peak, trailing distance is 35.3%', 0.42, 84).title).toBe('QZEC closed: +0.420 SOL'); expect(closed('Security veto: So1111', null, null)).toMatchObject({ title: 'QZEC closed', body: 'Failed a security check. Paper trade' });
    expect(phoneMessage({ type: 'ENTRY', data: { symbol: 'x https://evil.example/a\n', sol: 0.5 } })!.title).toBe('Bought xhttpsevilexam'); expect(phoneMessage({ type: 'SECURITY_DOWNGRADE', data: {} })).toBeNull(); expect(phoneMessage({ type: 'ENTRY_FAILED', data: {} })).toBeNull();
  });
  it('report a pause once after ten minutes, and its end', () => { const f = pauseNotice(); expect(f(['x is down'], 0)).toBeNull(); expect(f([], 1)).toBeNull(); expect(f(['x is down'], 2)).toBeNull(); expect(f(['x is down'], 600_002)!.title).toBe('Buying is paused'); expect(f(['x is down'], 700_000)).toBeNull(); expect(f([], 800_000)!.title).toBe('Buying goes on'); expect(f([], 900_000)).toBeNull(); });
});
