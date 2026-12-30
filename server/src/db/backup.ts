import { spawn } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, openAsBlob, readdirSync, renameSync, rmSync, statfsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createGzip } from 'node:zlib';
import { PGlite } from '@electric-sql/pglite';
import { env } from '../config/env.ts';
import { type Db, lockDir } from './client.ts';

export const KEEP = 7;
const NAME = /^lab-\d{4}-\d{2}-\d{2}T\d{4}\.tar\.gz$/;
export interface BackupInfo { file: string; at: number; bytes: number }
export const backupDir = () => env.backupDir || join(env.dataDir, 'backups');

/** Newest first. Only files this program named itself are ever listed, and so ever removed. */
export function listBackups(dir: string): BackupInfo[] {
  return existsSync(dir) ? readdirSync(dir).filter((f) => NAME.test(f)).map((f) => { const s = statSync(join(dir, f)); return { file: join(dir, f), at: s.mtimeMs, bytes: s.size }; }).sort((a, b) => b.file.localeCompare(a.file)) : [];
}

/** Opens a backup in memory and counts what matters. Throws when it cannot be read. */
export async function checkBackup(file: string): Promise<{ accounts: number; positions: number; ledger: number }> {
  const db = await PGlite.create({ loadDataDir: await openAsBlob(file) });
  try { return (await db.query<{ accounts: number; positions: number; ledger: number }>('select (select count(*)::int from accounts) accounts, (select count(*)::int from positions) positions, (select count(*)::int from ledger) ledger')).rows[0]!; } finally { await db.close(); }
}
/** In a separate process, so its memory is given back at once. */
const checkApart = (file: string) => new Promise<void>((ok, no) => {
  const c = spawn(process.execPath, ['--import', 'tsx', fileURLToPath(import.meta.url), 'check', file], { stdio: ['ignore', 'ignore', 'pipe'] }); let err = '';
  c.stderr.on('data', (x: Buffer) => { err = (err + x.toString()).slice(-500); }); c.on('error', no); c.on('close', (code) => { if (code === 0) ok(); else no(new Error(`The new backup could not be read back: ${err.trim()}`)); });
});

/**
 * Copies the running database, reads the copy back, and only then lets it replace the oldest one.
 * Queries wait while the files are read into memory; compressing and checking happen afterwards.
 */
export async function makeBackup(db: Db, dir: string, now = Date.now(), check: (file: string) => Promise<unknown> = checkApart): Promise<BackupInfo> {
  if (!db.dump) throw new Error('Backups cover the embedded database. Use pg_dump for a PostgreSQL server.');
  mkdirSync(dir, { recursive: true }); for (const f of readdirSync(dir)) if (f.endsWith('.part') && NAME.test(f.slice(0, -5))) rmSync(join(dir, f)); // left by a crash
  const file = join(dir, `lab-${new Date(now).toISOString().slice(0, 16).replace(':', '')}.tar.gz`); const tmp = `${file}.part`;
  try {
    const raw = await db.dump(); const disk = statfsSync(dir); const free = disk.bavail * disk.bsize;
    if (free < raw.size * 2) throw new Error(`Only ${Math.round(free / 1e6)} MB free on the backup disk`);
    await pipeline(Readable.fromWeb(raw.stream() as never), createGzip(), createWriteStream(tmp)); await check(tmp); renameSync(tmp, file);
  } catch (e) { rmSync(tmp, { force: true }); throw e; }
  for (const old of listBackups(dir).slice(KEEP)) rmSync(old.file);
  return { file, at: statSync(file).mtimeMs, bytes: statSync(file).size };
}

/** Puts a backup in place of the database. The current one is moved aside, never deleted. */
export async function restoreBackup(file: string, dataDir: string, now = Date.now()): Promise<string | null> {
  if (!existsSync(file)) throw new Error(`No such file: ${file}`);
  mkdirSync(dataDir, { recursive: true }); const unlock = lockDir(dataDir); // refuses while the lab is running
  try {
    await checkBackup(file); const live = join(dataDir, 'pglite'); const next = `${live}-restoring`; rmSync(next, { recursive: true, force: true });
    const db = await PGlite.create(next, { loadDataDir: await openAsBlob(file) }); await db.close();
    const aside = existsSync(live) ? `${live}-before-restore-${now}` : null; if (aside) renameSync(live, aside); renameSync(next, live); return aside;
  } finally { unlock(); }
}

// Usage: npm run backup -- list | check <file> | restore <file>
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [what = 'list', arg] = process.argv.slice(2); const file = arg && (existsSync(arg) ? resolve(arg) : join(backupDir(), arg));
  try {
    if (what === 'list') { const all = listBackups(backupDir()); console.log(all.map((b) => `${b.file}  ${(b.bytes / 1e6).toFixed(1)} MB`).join('\n') || `No backups in ${backupDir()} yet.`); }
    else if (what === 'check' && file) { const n = await checkBackup(file); console.log(`Readable: ${n.accounts} accounts, ${n.positions} positions, ${n.ledger} ledger entries.`); }
    else if (what === 'restore' && file) { const aside = await restoreBackup(file, env.dataDir); console.log(`Restored ${file}.${aside ? ` The database that was there is now ${aside}` : ''}`); }
    else throw new Error('Use: npm run backup -- list | check <file> | restore <file>');
  } catch (e) { console.error((e as Error).message); process.exitCode = 1; }
}
