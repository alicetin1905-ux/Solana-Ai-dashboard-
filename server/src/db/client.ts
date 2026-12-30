import { constants, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { uptime } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { PGlite } from '@electric-sql/pglite';

export type Row = Record<string, any>;
export interface Queryable { query<T extends Row = Row>(sql: string, params?: unknown[]): Promise<T[]> }
export interface Db extends Queryable {
  readonly kind: 'postgres' | 'pglite';
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
  /** Copies the files of the embedded database to a new folder, as they are between two queries. */
  copyTo?(dir: string): Promise<void>;
}

/** The embedded database is a single-process store: a second process on the same files would corrupt it. */
export function lockDir(dir: string): () => void {
  const file = join(dir, 'lab.lock');
  const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };
  if (existsSync(file)) {
    const pid = Number(readFileSync(file, 'utf8'));
    const reboot = statSync(file).mtimeMs < Date.now() - uptime() * 1000 - 60_000; // then the number belongs to another program by now
    if (pid && pid !== process.pid && !reboot && alive(pid)) throw new Error(`The data directory ${dir} is in use by process ${pid}. Stop it first, or set DATABASE_URL to use a PostgreSQL server.`);
    unlinkSync(file); // left behind by a crash
  }
  writeFileSync(file, String(process.pid), { flag: 'wx' });
  return () => { if (existsSync(file) && Number(readFileSync(file, 'utf8')) === process.pid) unlinkSync(file); };
}

/** Real PostgreSQL when a URL is given, otherwise PostgreSQL compiled to WASM (same SQL, same migrations). */
export async function openDb(opts: { url?: string; dataDir?: string; /** Only one trading server may run per database. */ exclusive?: boolean }): Promise<Db> {
  if (opts.url) {
    pg.types.setTypeParser(20, Number); // BIGINT is only used for ids and millisecond timestamps
    const pool = new pg.Pool({ connectionString: opts.url, max: 8 });
    pool.on('error', () => {}); // idle client errors surface on the next query
    await pool.query('select 1');
    let guard: pg.PoolClient | null = null;
    if (opts.exclusive) {
      guard = await pool.connect(); guard.on('error', () => {});
      if (!(await guard.query('select pg_try_advisory_lock(718281828) ok')).rows[0].ok) { guard.release(); await pool.end(); throw new Error('Another lab server is already using this PostgreSQL database.'); }
    }
    return {
      kind: 'postgres',
      query: async (sql, p) => (await pool.query(sql, p as unknown[])).rows,
      exec: async (sql) => { await pool.query(sql); },
      close: async () => { guard?.release(true); await pool.end(); },
      async tx(fn) {
        const c = await pool.connect();
        try {
          await c.query('begin');
          const r = await fn({ query: async (sql, p) => (await c.query(sql, p as unknown[])).rows });
          await c.query('commit');
          return r;
        } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); }
      },
    };
  }
  if (opts.dataDir) mkdirSync(opts.dataDir, { recursive: true });
  const unlock = opts.dataDir ? lockDir(opts.dataDir) : () => {};
  const lite = await PGlite.create(opts.dataDir ? join(opts.dataDir, 'pglite') : undefined);
  return {
    kind: 'pglite',
    query: async <T extends Row>(sql: string, p?: unknown[]) => (await lite.query<T>(sql, p as any[])).rows,
    exec: async (sql) => { await lite.exec(sql); },
    close: async () => { await lite.close(); unlock(); },
    // No query runs meanwhile, so the copy is what a power cut would leave: PostgreSQL recovers it on opening. APFS clones it instantly.
    ...(opts.dataDir ? { copyTo: async (dir: string) => { await lite.exec('checkpoint'); await lite.runExclusive(async () => { cpSync(join(opts.dataDir!, 'pglite'), dir, { recursive: true, mode: constants.COPYFILE_FICLONE }); }); } } : {}),
    tx: (fn) => lite.transaction(async (t) => fn({ query: async <T extends Row>(sql: string, p?: unknown[]) => (await t.query<T>(sql, p as any[])).rows })),
  };
}

export async function migrate(db: Db): Promise<string[]> {
  await db.exec('create table if not exists schema_migrations (name text primary key, applied_at bigint not null)');
  const done = new Set((await db.query('select name from schema_migrations')).map((r) => r.name));
  const dir = join(import.meta.dirname, 'migrations');
  const applied: string[] = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) {
    if (done.has(f)) continue;
    const sql = readFileSync(join(dir, f), 'utf8');
    await db.exec(`begin; ${sql}; insert into schema_migrations values ('${f}', ${Date.now()}); commit;`);
    applied.push(f);
  }
  return applied;
}
