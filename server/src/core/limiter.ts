/**
 * Sliding-window limiter with a priority queue. Exits must never wait behind discovery traffic,
 * so callers pass a priority (lower runs first).
 */
export const PRIORITY = { exit: 0, entry: 1, mark: 2, security: 3, enrich: 4, discovery: 5 } as const;
export type Priority = (typeof PRIORITY)[keyof typeof PRIORITY];

interface Job { run: () => void; reject: (e: Error) => void; priority: number; seq: number; deadline: number }

export class QueueTimeoutError extends Error {}

export class RateLimiter {
  private stamps: number[] = [];
  private queue: Job[] = [];
  private seq = 0;
  private timer: NodeJS.Timeout | null = null;
  private pausedUntil = 0;
  private lastStart = 0;

  constructor(readonly rpm: number, private readonly burst = Math.max(1, Math.ceil(rpm / 6)), private readonly windowMs = 60_000) {}

  get queued() { return this.queue.length; }

  /** Called on HTTP 429 with the time the upstream told us to come back. */
  pause(ms: number) { this.pausedUntil = Math.max(this.pausedUntil, Date.now() + ms); this.pump(); }

  acquire(priority: number, maxWaitMs = 60_000): Promise<void> {
    return new Promise((resolve, reject) => {
      this.queue.push({ run: resolve, reject, priority, seq: this.seq++, deadline: Date.now() + maxWaitMs });
      this.queue.sort((a, b) => a.priority - b.priority || a.seq - b.seq);
      this.pump();
    });
  }

  private nextDelay(now: number): number {
    if (now < this.pausedUntil) return this.pausedUntil - now;
    this.stamps = this.stamps.filter((t) => now - t < this.windowMs);
    if (this.stamps.length >= this.rpm) return this.stamps[0]! + this.windowMs - now;
    // after the initial burst, spread calls evenly so high-priority work always finds a slot soon
    const recent = this.stamps.filter((t) => now - t < this.windowMs / 6).length;
    if (recent >= this.burst) return Math.max(0, this.lastStart + this.windowMs / this.rpm - now);
    return 0;
  }

  private pump() {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    for (;;) {
      const now = Date.now();
      this.queue = this.queue.filter((j) => {
        if (j.deadline > now) return true;
        j.reject(new QueueTimeoutError('rate-limit queue wait exceeded'));
        return false;
      });
      if (!this.queue.length) return;
      const wait = this.nextDelay(now);
      if (wait > 0) {
        const soonest = Math.min(...this.queue.map((j) => j.deadline - now));
        this.timer = setTimeout(() => this.pump(), Math.max(1, Math.min(wait, soonest)));
        return;
      }
      this.stamps.push(now);
      this.lastStart = now;
      this.queue.shift()!.run();
    }
  }
}
