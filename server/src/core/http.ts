import type { SourceHealth } from '../../../shared/types.ts';
import { RateLimiter } from './limiter.ts';
import { errMsg, sleep } from './util.ts';

export class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

interface ReqOpts { priority: number; init?: RequestInit; maxWaitMs?: number; timeoutMs?: number; retries?: number; headers?: Record<string, string> }

/** One upstream: its rate budget, retry policy and health record. */
export class Source {
  readonly limiter: RateLimiter;
  private okAt: number | null = null;
  private errAt: number | null = null;
  private lastError: string | null = null;
  private requests = 0;
  private errors = 0;
  private limited = 0;
  private latency: number | null = null;
  private consecutive = 0;

  constructor(readonly name: string, readonly rpm: number, readonly critical: boolean) { this.limiter = new RateLimiter(rpm); }

  ok(latencyMs?: number) {
    this.okAt = Date.now(); this.consecutive = 0;
    if (latencyMs !== undefined) this.latency = this.latency === null ? latencyMs : this.latency * 0.8 + latencyMs * 0.2;
  }
  fail(msg: string) { this.errAt = Date.now(); this.lastError = msg.slice(0, 240); this.errors++; this.consecutive++; }

  health(): SourceHealth {
    const status = this.requests === 0 && !this.okAt ? 'idle' : this.consecutive >= 5 ? 'down' : this.consecutive >= 2 ? 'degraded' : 'ok';
    return {
      name: this.name, status, critical: this.critical, lastOkAt: this.okAt, lastErrorAt: this.errAt, lastError: this.lastError,
      requests: this.requests, errors: this.errors, rateLimited: this.limited, latencyMs: this.latency && Math.round(this.latency),
      queued: this.limiter.queued, rpm: this.rpm || null,
    };
  }

  /** GET/POST JSON with queueing, timeout, 429 back-off and exponential retry on transient failures. */
  async json<T>(url: string, o: ReqOpts): Promise<T> {
    const retries = o.retries ?? 2;
    for (let attempt = 0; ; attempt++) {
      await this.limiter.acquire(o.priority, o.maxWaitMs);
      this.requests++;
      const t0 = performance.now();
      let failure: Error;
      let retryable = true;
      try {
        const res = await fetch(url, {
          ...o.init,
          headers: { accept: 'application/json', ...(o.init?.body ? { 'content-type': 'application/json' } : {}), ...o.headers },
          signal: AbortSignal.timeout(o.timeoutMs ?? 12_000),
        });
        if (res.ok) {
          const body = (await res.json()) as T;
          this.ok(performance.now() - t0);
          return body;
        }
        const text = (await res.text()).slice(0, 200);
        failure = new HttpError(res.status, `HTTP ${res.status} ${text}`);
        if (res.status === 429) {
          this.limited++;
          const reset = Number(res.headers.get('x-ratelimit-reset')) * 1000 - Date.now();
          const after = Number(res.headers.get('retry-after')) * 1000;
          this.limiter.pause(Math.min(30_000, after > 0 ? after : reset > 0 ? reset : 2000 * 2 ** attempt));
        } else if (res.status < 500) {
          // The upstream answered; "not found" or "no route" is information, not an outage.
          this.ok(performance.now() - t0);
          throw failure;
        }
      } catch (e) {
        if (e instanceof HttpError && e.status !== 429 && e.status < 500) throw e;
        failure = e instanceof Error ? e : new Error(errMsg(e));
        if (failure instanceof SyntaxError) retryable = false;
      }
      if (attempt >= retries || !retryable) { this.fail(failure.message); throw failure; }
      await sleep(400 * 2 ** attempt * (0.7 + Math.random() * 0.6));
    }
  }
}
