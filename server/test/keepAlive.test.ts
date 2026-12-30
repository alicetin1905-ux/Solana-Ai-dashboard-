import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { lockDir } from '../src/db/client.ts';
import { keepAlive, type KeepAlive } from '../src/keepAlive.ts';
import { plist } from '../src/service.ts';

const freePort = async () => { const s = createServer(); await new Promise<void>((r) => { s.listen(0, '127.0.0.1', r); }); const p = (s.address() as AddressInfo).port; await new Promise((r) => s.close(r)); return p; };
const until = async (f: () => boolean | Promise<boolean>, what: string) => { for (let i = 0; i < 200; i++) { if (await f()) return; await new Promise((r) => setTimeout(r, 50)); } throw new Error(`Timed out: ${what}`); };
const up = (port: number) => fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(300) }).then((r) => r.ok, () => false);
let k: KeepAlive | null = null; afterEach(async () => { await k?.stop(); k = null; });
const watch = (port: number, lines: string[] = []) => keepAlive({ cmd: process.execPath, args: ['-e', `require('http').createServer((q, r) => r.end('ok')).listen(${port}, '127.0.0.1')`], url: `http://127.0.0.1:${port}/`, log: (l) => { lines.push(l); }, everyMs: 60, timeoutMs: 200, misses: 3, startMs: 5000, stopMs: 300, waitMs: 50, maxWaitMs: 200 });

describe('keep alive', () => {
  it('starts the lab again after a crash', async () => { const port = await freePort(); k = watch(port); await until(() => up(port), 'first start'); process.kill(k.pid()!, 'SIGKILL'); await until(async () => k!.starts() === 2 && await up(port), 'restart'); });
  it('replaces a lab that hangs', async () => { const port = await freePort(); const lines: string[] = []; k = watch(port, lines); await until(() => lines.includes('The lab is up.'), 'first start'); process.kill(k.pid()!, 'SIGSTOP'); await until(async () => k!.starts() === 2 && await up(port), 'replacement'); });
  it('leaves a lab alone that someone else started, and takes over when it stops', async () => {
    const port = await freePort(); const s = createServer((_q, r) => { r.end('ok'); }); await new Promise<void>((r) => { s.listen(port, '127.0.0.1', r); }); k = watch(port); await new Promise((r) => setTimeout(r, 400)); expect(k.starts()).toBe(0);
    s.closeAllConnections(); s.close(); await until(async () => k!.starts() === 1 && await up(port), 'take over');
  });
  it('tells once when the lab goes down and once when it is back, and nothing on a wanted stop', async () => {
    const port = await freePort(); const said: boolean[] = []; k = keepAlive({ cmd: process.execPath, args: ['-e', `require('http').createServer((q, r) => r.end('ok')).listen(${port}, '127.0.0.1')`], url: `http://127.0.0.1:${port}/`, log: () => {}, onChange: (u) => { said.push(u); }, everyMs: 60, timeoutMs: 200, stopMs: 300, waitMs: 50 });
    await until(() => said.length === 1, 'up'); process.kill(k.pid()!, 'SIGKILL'); await until(() => said.length === 3, 'down and up'); await k.stop(); expect(said).toEqual([true, false, true]);
  });
  it('stops the lab with it', async () => { const port = await freePort(); const w = watch(port); await until(() => up(port), 'start'); const pid = w.pid()!; await w.stop(); expect(() => process.kill(pid, 0)).toThrow(); });
});

describe('restart after a reboot', () => {
  it('ignores a lock from before the machine started, even if its process number is in use again', () => {
    const d = mkdtempSync(join(tmpdir(), 'lab-lock-')); const f = join(d, 'lab.lock'); writeFileSync(f, String(process.ppid)); expect(() => lockDir(d)).toThrow('in use'); utimesSync(f, 1000, 1000); const free = lockDir(d); expect(readFileSync(f, 'utf8')).toBe(String(process.pid)); free(); rmSync(d, { recursive: true });
  });
  it('writes a valid launch agent for paths with special characters', () => { const x = plist('/usr/local/bin/node', '/Users/a & b/lab'); expect(x).toContain('<string>/Users/a &amp; b/lab</string>'); expect(x).toContain('<key>KeepAlive</key><true/>'); });
});
