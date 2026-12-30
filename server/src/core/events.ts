import type { SystemEvent } from '../../../shared/types.ts';
import type { Db } from '../db/client.ts';
import { bus } from './bus.ts';
import { log } from './log.ts';
import { errMsg } from './util.ts';

/** Persistent system event log. Repeats of the same event are suppressed for `dedupeMs`. */
export class EventLog {
  private seen = new Map<string, number>();
  /** Told about every event that is kept. Must not throw. */
  onEvent: (e: SystemEvent) => void = () => {};
  constructor(private readonly db: Db) {}
  emit(level: SystemEvent['level'], type: string, message: string, mint: string | null = null, data?: unknown, dedupeMs = 60_000) {
    const key = `${type}|${mint}|${dedupeMs ? '' : message}`; const now = Date.now();
    if (dedupeMs && now - (this.seen.get(key) ?? 0) < dedupeMs) return;
    this.seen.set(key, now);
    if (this.seen.size > 5000) for (const [k, t] of this.seen) if (now - t > 600_000) this.seen.delete(k);
    const e: SystemEvent = { ts: now, level, type, message, mint, data };
    log[level === 'critical' ? 'error' : level]({ type, mint }, message);
    this.onEvent(e);
    this.db.query('insert into system_events (ts, level, type, message, mint, data) values ($1,$2,$3,$4,$5,$6::jsonb) returning id', [now, level, type, message, mint, JSON.stringify(data ?? null)])
      .then((r) => { bus.publish({ t: 'event', d: { ...e, id: r[0]!.id } }); })
      .catch((err: unknown) => { log.error({ err: errMsg(err) }, 'could not persist system event'); });
  }
}
