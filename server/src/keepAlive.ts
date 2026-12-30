import { type ChildProcess, spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export interface KeepAliveOptions {
  cmd: string; args: string[]; cwd?: string; /** answers 200 while the lab works */ url: string; log: (line: string) => void; /** once when a working lab stops or hangs, and once when it works again */ onChange?: (up: boolean, hung: boolean) => void; output?: (text: string) => void;
  everyMs?: number; timeoutMs?: number; /** failed checks in a row that count as hung */ misses?: number; /** time a new process gets to answer */ startMs?: number; stopMs?: number; waitMs?: number; maxWaitMs?: number;
}
export interface KeepAlive { stop: () => Promise<void>; starts: () => number; pid: () => number | null }

/** Keeps one lab server running: starts it again when it exits, and replaces it when it stops answering. It never touches a server it did not start. */
export function keepAlive(o: KeepAliveOptions): KeepAlive {
  const every = o.everyMs ?? 10_000; const misses = o.misses ?? 4; const first = o.waitMs ?? 5000; const max = o.maxWaitMs ?? 60_000;
  const st = { stopping: false }; let child: ChildProcess | null = null; let starts = 0; let wake: (() => void) | null = null;
  const pause = (ms: number) => new Promise<void>((r) => { if (st.stopping) { r(); return; } const t = setTimeout(done, ms); function done() { clearTimeout(t); wake = null; r(); } wake = done; });
  const healthy = async () => { try { return (await fetch(o.url, { signal: AbortSignal.timeout(o.timeoutMs ?? 5000) })).ok; } catch { return false; } };
  const end = async (c: ChildProcess, gone: Promise<unknown>) => { c.kill('SIGTERM'); const t = setTimeout(() => { o.log('It did not stop in time and was ended.'); c.kill('SIGKILL'); }, o.stopMs ?? 20_000); await gone; clearTimeout(t); };

  const run = async () => {
    let wait = first; let elsewhere = false; let up: boolean | null = null; let hung = false; const tell = (now: boolean) => { if (up === now || (up === null && !now)) return; up = now; o.onChange?.(now, hung); hung = false; };
    while (!st.stopping) {
      if (await healthy()) { if (!elsewhere) o.log('The lab already runs outside this service. Waiting until it stops.'); elsewhere = true; await pause(every); continue; }
      if (elsewhere) { elsewhere = false; await pause(every); if (await healthy()) continue; }
      if (st.stopping) break;
      const c = spawn(o.cmd, o.args, { cwd: o.cwd, stdio: ['ignore', 'pipe', 'pipe'] }); child = c; starts++; const began = Date.now(); const life: { end: string | null } = { end: null };
      const gone = new Promise<void>((r) => { c.once('error', (e) => { life.end = e.message; r(); wake?.(); }); c.once('exit', (code, sig) => { life.end = sig ?? `code ${code}`; r(); wake?.(); }); });
      for (const s of [c.stdout, c.stderr]) s.on('data', (d: Buffer) => o.output?.(d.toString()));
      o.log(`Started the lab (process ${c.pid ?? 'none'}).`);
      let ok = false; let missed = 0;
      while (!st.stopping && life.end === null) {
        await pause(ok ? every : Math.min(every, 2000)); if (st.stopping || life.end !== null) break;
        if (await healthy()) { if (!ok) { o.log('The lab is up.'); tell(true); } ok = true; missed = 0; if (Date.now() - began > 600_000) wait = first; continue; }
        missed++; if (ok ? missed >= misses : Date.now() - began > (o.startMs ?? 120_000)) { o.log('The lab does not answer any more. Replacing it.'); hung = true; tell(false); await end(c, gone); }
      }
      if (st.stopping) { if (life.end === null) await end(c, gone); child = null; break; }
      child = null; tell(false); o.log(`The lab stopped (${String(life.end)}). Starting it again in ${Math.round(wait / 1000)} s.`); await pause(wait); wait = Math.min(max, wait * 2);
    }
  };
  const done = run();
  return { stop: async () => { st.stopping = true; wake?.(); await done; }, starts: () => starts, pid: () => child?.pid ?? null };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..'); process.chdir(root); const { env } = await import('./config/env.ts');
  mkdirSync(env.dataDir, { recursive: true }); const file = join(env.dataDir, 'service.log');
  const write = (s: string) => { try { if (existsSync(file) && statSync(file).size > 10_000_000) { rmSync(`${file}.1`, { force: true }); renameSync(file, `${file}.1`); } appendFileSync(file, s); } catch { /* a full disk must not stop the watch */ } };
  const host = ['0.0.0.0', '::'].includes(env.host) ? '127.0.0.1' : env.host.includes(':') ? `[${env.host}]` : env.host;
  if (process.platform === 'darwin') spawn('/usr/bin/caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' }).on('error', () => {});
  const { Notifier } = await import('./core/notify.ts'); const phone = new Notifier(env.ntfyTopic, env.ntfyUrl); let first = true;
  const onChange = (up: boolean, hung: boolean) => {
    if (up) phone.push(first ? { title: 'The bot is running', body: 'Started and watching the market', tag: 'white_check_mark', priority: 2 } : { title: 'The bot is running again', body: 'Restarted by itself. Open positions are watched again', tag: 'white_check_mark' });
    else phone.push({ title: 'The bot is down', body: `${hung ? 'It stopped answering' : 'It stopped unexpectedly'}. Trying to restart it`, priority: 5, tag: 'rotating_light' });
    first = false;
  };
  const k = keepAlive({ onChange, cmd: process.execPath, args: ['--import', 'tsx', 'server/src/main.ts'], cwd: root, url: `http://${host}:${env.port}/api/health`, log: (l) => { write(`${new Date().toISOString()} [service] ${l}\n`); }, output: write });
  for (const s of ['SIGINT', 'SIGTERM'] as const) process.on(s, () => { void k.stop().then(() => process.exit(0)); });
}
