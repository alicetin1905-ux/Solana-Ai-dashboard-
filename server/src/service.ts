import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Usage: npm run service -- on | off | restart | status
const LABEL = 'local.memecoinlab';
const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The macOS launch agent: starts at login, and starts again if the watcher itself ends. */
export const plist = (node: string, root: string) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key><array>${[node, '--import', 'tsx', 'server/src/keepAlive.ts'].map((a) => `<string>${xml(a)}</string>`).join('')}</array>
  <key>WorkingDirectory</key><string>${xml(root)}</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>ExitTimeOut</key><integer>30</integer>
  <key>ProcessType</key><string>Interactive</string>
</dict></plist>
`;

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const what = process.argv[2] ?? 'status'; const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  if (process.platform !== 'darwin') { console.error('This command installs a macOS service. Elsewhere, run "node --import tsx server/src/keepAlive.ts" from your own service manager.'); process.exit(1); }
  const file = join(homedir(), 'Library/LaunchAgents', `${LABEL}.plist`); const domain = `gui/${process.getuid!()}`; const wait = () => new Promise((r) => setTimeout(r, 1000));
  const ctl = (...a: string[]) => { try { return execFileSync('/bin/launchctl', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); } catch { return null; } };
  const loaded = () => ctl('print', `${domain}/${LABEL}`) !== null;
  const off = async () => { if (loaded()) ctl('bootout', `${domain}/${LABEL}`); for (let i = 0; i < 40 && loaded(); i++) await wait(); if (loaded()) throw new Error('The service did not stop.'); };
  const on = async () => { await off(); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, plist(process.execPath, root)); for (let i = 0; i < 5; i++) { if (ctl('bootstrap', domain, file) !== null) return; await wait(); } throw new Error('macOS refused to start the service.'); };
  try {
    if (what === 'on') { await on(); console.log('Service on. The lab starts at login and restarts by itself. Log: data/service.log'); }
    else if (what === 'off') { await off(); rmSync(file, { force: true }); console.log('Service off. The lab is stopped and no longer starts by itself.'); }
    else if (what === 'restart') { if (!existsSync(file)) throw new Error('The service is not installed. Use: npm run service -- on'); await on(); console.log('Service restarted.'); }
    else if (what === 'status') console.log(loaded() ? 'Service is on.' : 'Service is off.');
    else throw new Error('Use: npm run service -- on | off | restart | status');
  } catch (e) { console.error((e as Error).message); process.exitCode = 1; }
}
