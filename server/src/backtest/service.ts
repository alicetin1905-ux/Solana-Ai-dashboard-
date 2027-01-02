import { z } from 'zod';
import type { Settings } from '../config/settings.ts';
import { settingsPatchSchema } from '../config/settings.ts';
import { errMsg } from '../core/util.ts';
import type { Db } from '../db/client.ts';
import { candleSeries, recordedSeries } from './data.ts';
import { type BacktestResult, runBacktest } from './engine.ts';

export const backtestRequest = z.strictObject({
  name: z.string().trim().min(1).max(120).default('Backtest'), mode: z.enum(['recorded', 'price_only']).default('recorded'), hours: z.number().min(0.1).max(24 * 90).default(24),
  strategy: z.enum(['all', 'early_launch', 'momentum_breakout', 'first_pullback', 'smart_money', 'resurrection', 'hybrid']).default('all'), recovery: z.enum(['small', 'quick', 'conservative', 'balanced', 'aggressive', 'adaptive']).default('balanced'), runner: z.enum(['conservative', 'balanced', 'aggressive']).default('balanced'),
  maxTokens: z.number().int().min(1).max(1000).default(150), assumedLiquidityUsd: z.number().min(1000).max(10_000_000).default(30_000), poolFeePct: z.number().min(0).max(10).default(1), overrides: settingsPatchSchema.default({}),
});
export type BacktestRequest = z.infer<typeof backtestRequest>;
const breathe = () => new Promise<void>((r) => { setImmediate(r); });

export class BacktestService {
  private busy = false; progress: string | null = null;
  constructor(private readonly db: Db, private readonly settings: () => Readonly<Settings>, private readonly solUsd: () => number | null) {}
  async init() { await this.db.query(`update backtests set status = 'failed', error = 'Interrupted by restart' where status = 'running'`); }

  async start(req: BacktestRequest): Promise<number> {
    if (this.busy) throw new Error('A backtest is already running');
    this.busy = true;
    try {
      const id = (await this.db.query(`insert into backtests (ts, name, status, config) values ($1,$2,'running',$3::jsonb) returning id`, [Date.now(), req.name, JSON.stringify(req)]))[0]!.id as number;
      void this.run(req).then((r) => this.db.query(`update backtests set status = 'done', result = $2::jsonb where id = $1`, [id, JSON.stringify(r)])).catch((e: unknown) => this.db.query(`update backtests set status = 'failed', error = $2 where id = $1`, [id, errMsg(e)])).finally(() => { this.busy = false; this.progress = null; });
      return id;
    } catch (e) { this.busy = false; throw e; }
  }

  async run(req: BacktestRequest): Promise<BacktestResult> {
    const sol = this.solUsd(); if (!sol) throw new Error('SOL/USD price is not available, so results cannot be valued');
    const to = Date.now(); const from = to - req.hours * 3_600_000; this.progress = 'Loading data';
    const { series, errors } = req.mode === 'recorded' ? { series: await recordedSeries(this.db, from, to, req.maxTokens), errors: [] } : await candleSeries(this.db, from, to, req.maxTokens, (p) => { this.progress = p; });
    if (!series.length) throw new Error(`No ${req.mode === 'recorded' ? 'recorded snapshots' : 'candles'} in this window. ${errors.slice(0, 3).join('; ') || 'Let the scanner run longer first.'}`);
    this.progress = `Replaying ${series.length} tokens`;
    const r = await runBacktest(series, { settings: { ...this.settings(), ...(req.overrides as Partial<Settings>) }, strategy: req.strategy, recovery: req.recovery, runner: req.runner, solUsd: sol, mode: req.mode, assumedLiquidityUsd: req.assumedLiquidityUsd, poolFeePct: req.poolFeePct }, breathe);
    if (errors.length) r.warnings.push(`${errors.length} token(s) had no candle data and are missing from the sample, which can bias it.`);
    r.warnings.push('SOL/USD is held constant at the current price.');
    return r;
  }
}
