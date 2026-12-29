import { log } from './log.ts';
import { errMsg } from './util.ts';

interface Task { name: string; everyMs: number; fn: () => Promise<void>; timer: NodeJS.Timeout | null; running: Promise<void> | null; lastRunAt: number | null; lastOkAt: number | null; lastError: string | null; runs: number; failures: number }

/** Runs background loops: never overlaps a task with itself, survives failures, backs off, and stops cleanly. */
export class Supervisor {
  private tasks: Task[] = [];
  private stopping = false;

  constructor(private readonly onError: (task: string, error: string) => void = () => {}) {}

  add(name: string, everyMs: number, fn: () => Promise<void>, delayMs = 0) {
    const t: Task = { name, everyMs, fn, timer: null, running: null, lastRunAt: null, lastOkAt: null, lastError: null, runs: 0, failures: 0 };
    this.tasks.push(t);
    t.timer = setTimeout(() => { this.tick(t); }, delayMs);
  }

  private tick(t: Task) {
    if (this.stopping) return;
    t.lastRunAt = Date.now();
    t.runs++;
    let streak = 0;
    t.running = t.fn()
      .then(() => { t.lastOkAt = Date.now(); t.lastError = null; })
      .catch((e: unknown) => {
        t.failures++; streak = 1; t.lastError = errMsg(e);
        log.warn({ task: t.name, err: t.lastError }, 'background task failed');
        this.onError(t.name, t.lastError);
      })
      .finally(() => {
        t.running = null;
        if (!this.stopping) t.timer = setTimeout(() => { this.tick(t); }, streak ? Math.min(60_000, t.everyMs * 2) : t.everyMs);
      });
  }

  status() { return this.tasks.map(({ name, lastRunAt, lastOkAt, lastError, runs, failures }) => ({ name, lastRunAt, lastOkAt, lastError, runs, failures })); }

  async stop(timeoutMs = 10_000) {
    this.stopping = true;
    for (const t of this.tasks) if (t.timer) clearTimeout(t.timer);
    await Promise.race([Promise.allSettled(this.tasks.map((t) => t.running)), new Promise((r) => { setTimeout(r, timeoutMs).unref(); })]);
  }
}
