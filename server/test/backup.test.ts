import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkBackup, KEEP, listBackups, makeBackup, restoreBackup } from '../src/db/backup.ts';
import { type Db, migrate, openDb } from '../src/db/client.ts';
import { addToken } from './helpers.ts';

let root: string; let dir: string; let data: string; let db: Db; const DAY = 86_400_000; const T = Date.UTC(2026, 0, 1, 2, 15);
beforeAll(async () => { root = mkdtempSync(join(tmpdir(), 'lab-backup-')); data = join(root, 'data'); dir = join(root, 'backups'); db = await openDb({ dataDir: data }); await migrate(db); await addToken(db, 'before'); });
afterAll(() => { rmSync(root, { recursive: true, force: true }); });

describe('backups', () => {
  it('copies the running database, reads the copy back, and restores it while keeping the newer one', async () => {
    const b = await makeBackup(db, dir, T); expect(b.file).toMatch(/lab-2026-01-01T0215\.tar\.gz$/); expect(await checkBackup(b.file)).toEqual({ accounts: 0, positions: 0, ledger: 0 }); await addToken(db, 'after');
    await db.close(); const aside = await restoreBackup(b.file, data, 5); expect(existsSync(aside!)).toBe(true); const mints = async (d: string) => { const x = await openDb({ dataDir: d }); const r = (await x.query('select mint from tokens order by mint')).map((t) => t.mint); await x.close(); return r; }; expect(await mints(data)).toEqual(['before']);
    db = await openDb({ dataDir: data });
  }, 60_000);
  it('refuses to restore under a running lab', async () => { writeFileSync(join(data, 'lab.lock'), String(process.ppid)); await expect(restoreBackup(listBackups(dir)[0]!.file, data)).rejects.toThrow(/in use/); rmSync(join(data, 'lab.lock')); expect(readdirSync(data)).toContain('pglite'); });
  it('keeps the newest seven and never touches other files', async () => {
    mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'holiday.tar.gz'), 'x'); writeFileSync(join(dir, 'lab-2025-01-01T0000.tar.gz.part'), 'x'); for (let i = 1; i <= KEEP; i++) writeFileSync(join(dir, `lab-2025-12-0${i}T0215.tar.gz`), 'x');
    await makeBackup(db, dir, T + DAY, async () => {}); const left = readdirSync(dir); expect(listBackups(dir)).toHaveLength(KEEP); expect(left).toContain('holiday.tar.gz'); expect(left).toContain('lab-2026-01-02T0215.tar.gz'); expect(left).toContain('lab-2026-01-01T0215.tar.gz'); expect(left).not.toContain('lab-2025-12-01T0215.tar.gz'); expect(left.some((f) => f.endsWith('.part'))).toBe(false);
  });
  it('an unreadable copy replaces nothing', async () => { const before = readdirSync(dir).sort(); await expect(makeBackup(db, dir, T + 2 * DAY, async () => { throw new Error('bad copy'); })).rejects.toThrow(/bad copy/); expect(readdirSync(dir).sort()).toEqual(before); writeFileSync(join(root, 'junk.tar.gz'), 'junk'); await expect(checkBackup(join(root, 'junk.tar.gz'))).rejects.toThrow(); await db.close(); });
});
