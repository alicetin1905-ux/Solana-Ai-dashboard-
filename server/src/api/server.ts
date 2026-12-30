import { timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import Fastify, { type FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { PositionDto, SystemStatus, WsMessage } from '../../../shared/types.ts';
import { gtCandles } from '../adapters/geckoterminal.ts';
import { QueueTimeoutError } from '../core/limiter.ts';
import type { AgentRuntime } from '../agents/runtime.ts';
import { buildReplay } from '../backtest/replay.ts';
import { backtestRequest, type BacktestService } from '../backtest/service.ts';
import { env, isLoopback } from '../config/env.ts';
import { SETTING_DEFS } from '../config/settings.ts';
import { bus } from '../core/bus.ts';
import type { EventLog } from '../core/events.ts';
import type { Notifier } from '../core/notify.ts';
import type { SettingsStore } from '../core/settingsStore.ts';
import { errMsg, isAddress } from '../core/util.ts';
import type { Db } from '../db/client.ts';
import type { Intel } from '../engines/intel.ts';
import type { Universe } from '../engines/universe.ts';
import { rowToFrame } from '../engines/universe.ts';
import { type PaperEngine, type Pos, toDto } from '../execution/paperEngine.ts';
import { MAIN, type PositionManager } from '../execution/positionManager.ts';
import type { Learning } from '../learning/learning.ts';
import { filterEffectiveness, PEAK } from '../learning/missed.ts';
import { BASELINE } from '../engines/tournament.ts';

export interface ApiDeps { db: Db; u: Universe; intel: Intel; engine: PaperEngine; pm: PositionManager; agents: AgentRuntime; events: EventLog; store: SettingsStore; bt: BacktestService; learning: Learning; status: () => SystemStatus; phone?: Notifier; webDir?: string }
class ApiError extends Error { constructor(readonly statusCode: number, message: string) { super(message); } }
const same = (a: string, b: string) => { const x = Buffer.from(a); const y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
const hostOf = (h: string) => h.replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
const POS_CLOSED = `('CLOSED','RUG_EXIT','TRADE_FAILED')`;

export async function buildApi(d: ApiDeps, opts: { host?: string; token?: string; allowedHosts?: string[] } = {}): Promise<FastifyInstance> {
  const host = opts.host ?? env.host; const token = opts.token ?? env.apiToken; const allowed = opts.allowedHosts ?? env.allowedHosts;
  if (!isLoopback(host) && token.length < 16) throw new Error('API_TOKEN of at least 16 characters is required when HOST is not a loopback address');
  const app = Fastify({ logger: false, bodyLimit: 64 * 1024 });
  await app.register(fastifyWebsocket, { options: { maxPayload: 4096 } });

  app.addHook('onRequest', async (req, reply) => {
    reply.headers({ 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY', 'content-security-policy': "default-src 'self'; img-src 'self' https: data:; style-src 'self' 'unsafe-inline'; connect-src 'self' ws: wss:; frame-ancestors 'none'" });
    // Without a token, only requests addressed to this machine are served: blocks DNS rebinding from a web page.
    const to = hostOf(req.headers.host ?? '').toLowerCase(); if (!token && !isLoopback(to) && !allowed.includes(to)) throw new ApiError(403, 'Host not allowed');
    const origin = req.headers.origin; const needs = req.method !== 'GET' && req.method !== 'HEAD'; const ws = req.headers.upgrade?.toLowerCase() === 'websocket';
    if ((needs || ws) && origin) { let o: URL | null = null; try { o = new URL(origin); } catch { /* handled below */ } if (!o || (o.host !== req.headers.host && !(isLoopback(hostOf(o.host)) && isLoopback(host)))) throw new ApiError(403, 'Origin not allowed'); }
    if (needs && !(req.headers['content-type'] ?? '').startsWith('application/json')) throw new ApiError(415, 'Send application/json');
    if (token && req.url.startsWith('/api') && req.url !== '/api/health') {
      const q = ws ? new URL(req.url, 'http://x').searchParams.get('token') ?? '' : ''; const h = (req.headers.authorization ?? '').replace(/^Bearer /, '');
      if (!same(h || q, token)) throw new ApiError(401, 'API token required');
    }
  });
  app.setErrorHandler((e: Error & { statusCode?: number }, _req, reply) => {
    if (e instanceof z.ZodError) return reply.code(400).send({ error: e.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') });
    return reply.code(e.statusCode ?? 500).send({ error: e.message });
  });

  const num = (v: unknown, def: number, max: number) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? Math.min(n, max) : def; };
  const mintOf = (p: unknown) => { const m = (p as { mint: string }).mint; if (!isAddress(m)) throw new ApiError(400, 'Not a valid token address'); return m; };
  const idOf = (p: unknown) => { const n = Number((p as { id: string }).id); if (!Number.isInteger(n) || n < 1) throw new ApiError(400, 'Invalid id'); return n; };
  const acct = async (v: unknown) => { const id = typeof v === 'string' && v ? v : MAIN; if (!(await d.db.query('select 1 from accounts where id = $1', [id])).length) throw new ApiError(404, 'Unknown account'); return id; };
  const dto = (p: Pos): PositionDto => { const t = d.u.get(p.mint); return toDto(p, { exitability: t?.exit?.score ?? null, verdict: t?.security?.verdict ?? null, lifecycle: t?.lifecycle ?? null }); };
  const Q = (r: { query: unknown }) => r.query as Record<string, string | undefined>;

  app.get('/api/health', async (_r, reply) => { const s = d.status(); const down = s.sources.filter((x) => x.critical && x.status === 'down').map((x) => x.name); try { await d.db.query('select 1'); } catch { return reply.code(503).send({ ok: false, database: 'down' }); } return { ok: true, mode: 'PAPER', degraded: down }; });
  app.get('/api/status', async () => d.status());
  app.get('/api/metrics', async (_r, reply) => {
    const s = d.status(); const p = await d.engine.portfolio(MAIN); const L: string[] = []; const g = (n: string, v: number | null, l = '') => { if (v !== null && Number.isFinite(v)) L.push(`lab_${n}${l} ${v}`); };
    g('uptime_seconds', (s.now - s.startedAt) / 1000); g('universe_tokens', s.universe); g('entries_allowed', Number(s.entriesAllowed)); g('equity_sol', p.equitySol); g('available_sol', p.availableSol); g('open_positions', p.openPositions); g('drawdown_pct', p.drawdownPct);
    for (const [k, v] of Object.entries(s.counters)) g(`${k}_total`, v);
    for (const x of s.sources) { const l = `{source="${x.name}"}`; g('source_requests_total', x.requests, l); g('source_errors_total', x.errors, l); g('source_rate_limited_total', x.rateLimited, l); g('source_latency_ms', x.latencyMs, l); }
    for (const x of s.tasks) g('task_failures_total', x.failures, `{task="${x.name}"}`);
    return reply.type('text/plain; version=0.0.4').send(`${L.join('\n')}\n`);
  });

  // ------------------------------------------------------------- portfolio
  app.get('/api/portfolio', async (r) => d.engine.portfolio(await acct(Q(r).account)));
  app.get('/api/positions', async (r) => {
    const q = Q(r); const a = await acct(q.account); if (q.state !== 'closed') return (await d.engine.live(a)).map(dto);
    const ids = await d.db.query(`select id from positions where account_id = $1 and state in ${POS_CLOSED} order by closed_at desc limit $2`, [a, num(q.limit, 200, 2000)]);
    const out: PositionDto[] = []; for (const x of ids) { const p = await d.engine.get(x.id); if (p) out.push({ ...dto(p), entry: null }); } return out;
  });
  app.get('/api/positions/:id', async (r) => {
    const p = await d.engine.get(idOf(r.params)); if (!p) throw new ApiError(404, 'Unknown position');
    const [events, orders, ledger] = await Promise.all([
      d.db.query('select ts, from_state, to_state, kind, detail from position_events where position_id = $1 order by id', [p.id]),
      d.db.query('select id, side, purpose, status, created_at, filled_at, requested_in::text, expected_out::text, quoted_out::text, filled_out::text, fee_lamports::float8/1e9 fee_sol, slippage_lamports::text, price_impact_pct, quote, failure from orders where position_id = $1 order by id', [p.id]),
      d.db.query('select ts, kind, delta_lamports::float8/1e9 delta, balance_lamports::float8/1e9 balance, note from ledger where position_id = $1 order by id', [p.id]),
    ]);
    return { position: dto(p), decimals: p.decimals, events, orders, ledger };
  });
  app.get('/api/ledger', async (r) => d.db.query('select id, ts, kind, delta_lamports::float8/1e9 delta, balance_lamports::float8/1e9 balance, position_id, order_id, note from ledger where account_id = $1 order by id desc limit $2', [await acct(Q(r).account), num(Q(r).limit, 200, 2000)]));
  app.get('/api/equity', async (r) => {
    const a = await acct(Q(r).account); const hours = num(Q(r).hours, 24 * 30, 24 * 3650); const from = Date.now() - hours * 3_600_000; const [b] = await d.db.query('select count(*)::int n from equity_points where account_id = $1 and ts > $2', [a, from]); const every = Math.max(1, Math.ceil(b!.n / 800));
    return d.db.query('select ts, equity, cash, drawdown_pct, sol_usd from (select *, row_number() over (order by ts desc) rn from equity_points where account_id = $1 and ts > $2) x where (rn - 1) % $3 = 0 order by ts', [a, from, every]);
  });
  app.get('/api/analytics', async (r) => {
    const a = await acct(Q(r).account); const base = `from positions where account_id = $1 and state in ('CLOSED','RUG_EXIT')`; const agg = 'count(*)::int trades, count(*) filter (where realized_lamports > 0)::int wins, sum(realized_lamports)::float8/1e9 pnl, sum(runner_proceeds_lamports)::float8/1e9 runner, count(*) filter (where runner_started_at is not null)::int recovered, count(*) filter (where state = \'RUG_EXIT\')::int rugs';
    const [byStrategy, byLifecycle, byDay, trades, totals] = await Promise.all([
      d.db.query(`select strategy k, ${agg} ${base} group by 1 order by pnl desc`, [a]), d.db.query(`select coalesce(entry->>'lifecycle','UNKNOWN') k, ${agg} ${base} group by 1 order by pnl desc`, [a]), d.db.query(`select (closed_at / 86400000) * 86400000 as day, ${agg} ${base} group by 1 order by 1`, [a]),
      d.db.query(`select id, symbol, closed_at, realized_lamports::float8/1e9 pnl, proceeds_lamports::float8/nullif(cost_lamports::float8,0) multiple ${base} order by closed_at desc limit 1000`, [a]),
      d.db.query(`select sum(least(recovered_lamports, cost_lamports))::float8/1e9 recovered, sum(runner_proceeds_lamports)::float8/1e9 runner, sum(realized_lamports) filter (where state = 'RUG_EXIT')::float8/1e9 rug_pnl, sum(fees_lamports)::float8/1e9 fees, sum(slippage_lamports)::float8/1e9 slippage, avg(closed_at - runner_started_at) filter (where runner_started_at is not null)::float8 avg_runner_ms ${base}`, [a]),
    ]);
    return { byStrategy, byLifecycle, byDay, trades, totals: totals[0] };
  });
  app.post('/api/positions/:id/close', async (r) => { if (!(await d.pm.closeManually(idOf(r.params)))) throw new ApiError(409, 'This position cannot be closed right now'); return { ok: true }; });
  // The channel name is only shown on request and never part of the status that every page receives.
  app.get('/api/phone', async () => ({ topic: d.phone?.on ? d.phone.topic : null }));
  app.post('/api/phone/test', async () => { if (!d.phone?.on) throw new ApiError(409, 'Phone messages are off'); d.phone.push({ title: 'Test message', body: 'Messages from the lab arrive on this phone', tag: 'bell' }); await d.phone.flush(12_000); const s = d.phone.status(); if (s.waiting) throw new ApiError(502, `Not sent yet: ${s.lastError ?? 'still busy'}`); if (s.lastError) throw new ApiError(502, s.lastError); return { ok: true }; });
  app.post('/api/account/reset', async (r) => { const b = z.strictObject({ confirm: z.literal('RESET'), reason: z.string().trim().min(3).max(300) }).parse(r.body); try { await d.engine.reset(MAIN, b.reason); } catch (e) { throw new ApiError(409, errMsg(e)); } d.events.emit('warn', 'ACCOUNT_RESET', `Paper account reset by user: ${b.reason}`, null, null, 0); return { ok: true }; });

  // ------------------------------------------------------------- tokens
  app.get('/api/radar', async () => d.u.radar());
  app.get('/api/token/:mint', async (r) => {
    const mint = mintOf(r.params); const t = d.u.get(mint); const row = (await d.db.query('select * from tokens where mint = $1', [mint]))[0]; if (!t && !row) throw new ApiError(404, 'This token has not been observed by the lab');
    const [frames, sec, links, dec, exit, trades, signals, positions, cre, pools] = await Promise.all([
      d.db.query('select * from (select * from snapshots where mint = $1 order by ts desc limit 600) x order by ts', [mint]), d.db.query('select report from security_reports where mint = $1 order by ts desc limit 1', [mint]), d.intel.links(mint), d.db.query('select ts, strategy, outcome, reasons from decisions where mint = $1 order by ts desc limit 20', [mint]),
      d.db.query('select report from exit_ladders where mint = $1 order by ts desc limit 1', [mint]), d.db.query('select ts, wallet, side, usd, sol, price_usd, tx from observed_trades where mint = $1 order by ts desc limit 60', [mint]), d.db.query('select s.*, w.classification, w.score from smart_signals s left join wallets w on w.address = s.wallet where s.mint = $1 order by observed_at desc limit 30', [mint]),
      d.db.query(`select id from positions where mint = $1 and account_id = 'main' order by id desc limit 20`, [mint]), d.db.query('select profile from creators where wallet = $1', [t?.meta.creator ?? row?.creator ?? '']), d.db.query('select address, dex, quote_mint, lp_locked_pct from pools where mint = $1 limit 10', [mint]),
    ]);
    const meta = t?.meta ?? { mint, symbol: row!.symbol, name: row!.name, decimals: row!.decimals, icon: row!.icon, tokenProgram: row!.token_program, creator: row!.creator, launchpad: row!.launchpad, createdAt: row!.created_at, poolAddress: row!.pool_address, dex: row!.dex, poolCreatedAt: row!.pool_created_at, links: row!.links, firstSeenAt: row!.first_seen_at, sources: row!.sources };
    const pos: PositionDto[] = []; for (const p of positions) { const x = await d.engine.get(p.id); if (x) pos.push({ ...dto(x), entry: null }); }
    const live = t?.frames.slice(-600) ?? []; const saved = frames.map(rowToFrame);
    return { meta, tracked: !!t, lifecycle: t?.lifecycle ?? row?.lifecycle ?? 'UNKNOWN', categories: t?.categories ?? [], frames: live.length > saved.length ? live : saved, security: t?.security ?? sec[0]?.report ?? null, creator: t?.creator ?? cre[0]?.profile ?? null, exit: t?.exit ?? exit[0]?.report ?? null, signals: t?.signals ?? [], alpha: t?.alpha ?? null, links, decisions: dec, trades, smart: signals, pools, positions: pos };
  });
  const tf = { '1m': ['minute', 1], '5m': ['minute', 5], '15m': ['minute', 15], '1h': ['hour', 1] } as const;
  const cache = new Map<string, { at: number; v: unknown }>();
  app.get('/api/token/:mint/candles', async (r) => {
    const mint = mintOf(r.params); const k = Q(r).tf as keyof typeof tf; const [unit, aggregate] = tf[k] ?? tf['1m']; const pool = d.u.get(mint)?.meta.poolAddress ?? (await d.db.query('select pool_address from tokens where mint = $1', [mint]))[0]?.pool_address; if (!pool) throw new ApiError(404, 'No pool known for this token');
    const key = `${pool}|${unit}|${aggregate}`; const hit = cache.get(key); if (hit && Date.now() - hit.at < 45_000) return hit.v;
    try { const v = { source: 'geckoterminal', candles: await gtCandles(pool, { limit: 300, unit, aggregate, maxWaitMs: 15_000 }) }; cache.set(key, { at: Date.now(), v }); if (cache.size > 200) cache.delete(cache.keys().next().value!); return v; } catch (e) { throw new ApiError(503, e instanceof QueueTimeoutError ? 'The GeckoTerminal request budget is used up for the moment. Try again shortly, or use the Live view.' : `Candles are not available right now: ${errMsg(e)}`); }
  });
  app.post('/api/token/:mint/ladder', async (r) => {
    const mint = mintOf(r.params); const t = d.u.get(mint); if (!t || t.meta.decimals === null) throw new ApiError(409, 'This token is not being tracked right now'); const held = (await d.engine.live(MAIN)).find((p) => p.mint === mint)?.held ?? null;
    try { t.exit = await d.intel.exitability(t, d.store.get().entrySizeSol, held, true); } catch (e) { throw new ApiError(503, `Quotes are not available right now: ${errMsg(e)}`); } return t.exit;
  });
  app.post('/api/token/:mint/analyse', async (r) => { const t = d.u.get(mintOf(r.params)); if (!t) throw new ApiError(409, 'This token is not being tracked right now'); if (!t.analysing) await d.intel.analyse(t); return t.security; });

  // ------------------------------------------------------------- agents, events, decisions
  app.get('/api/agents', async () => d.agents.list());
  app.get('/api/agent-events', async (r) => { const a = Q(r).agent; return d.db.query(`select e.id, e.ts, agent, state, task, conclusion, confidence, engine, e.mint, to_agent "to", decision, refs from agent_events e ${a ? 'where agent = $2' : ''} order by e.id desc limit $1`, [num(Q(r).limit, 100, 1000), ...(a ? [a] : [])]); });
  app.get('/api/events', async (r) => { const l = Q(r).level; return d.db.query(`select e.*, t.symbol from system_events e left join tokens t on t.mint = e.mint ${l === 'critical' ? `where level = 'critical'` : l === 'warn' ? `where level <> 'info'` : ''} order by e.id desc limit $1`, [num(Q(r).limit, 100, 1000)]); });
  app.get('/api/decisions', async (r) => d.db.query('select x.id, x.ts, x.mint, t.symbol, x.strategy, x.outcome, x.reasons from decisions x join tokens t on t.mint = x.mint order by x.id desc limit $1', [num(Q(r).limit, 100, 500)]));
  app.get('/api/security', async () => ({
    recent: await d.db.query(`select * from (select distinct on (s.mint) s.mint, t.symbol, t.icon, s.ts, s.verdict, s.score, s.report->>'rejectionReason' reason, (select string_agg((c->>'label') || ': ' || (c->>'detail'), '; ' order by (c->>'penalty')::float8 desc) from jsonb_array_elements(s.report->'checks') c where c->>'status' in ('fail','warn') and (c->>'penalty')::float8 >= 10) concerns, (s.report->>'confidence')::float8 confidence from security_reports s join tokens t on t.mint = s.mint where s.ts > $1 order by s.mint, s.ts desc) x order by ts desc limit 200`, [Date.now() - 86_400_000]),
    topFails: await d.db.query(`select c->>'label' label, count(distinct mint)::int tokens from security_reports, jsonb_array_elements(report->'checks') c where ts > $1 and c->>'status' = 'fail' group by 1 order by 2 desc limit 12`, [Date.now() - 86_400_000]),
  }));
  app.get('/api/wallets', async () => ({ classes: await d.db.query('select classification, count(*)::int n from wallets group by 1 order by 2 desc'), wallets: await d.db.query('select address, classification, score, tokens, closed, win_rate, realized_sol, stats, updated_at from wallets order by score desc nulls last, tokens desc limit 100'), signals: await d.db.query('select s.*, t.symbol, w.classification from smart_signals s join tokens t on t.mint = s.mint left join wallets w on w.address = s.wallet order by observed_at desc limit 100'), observed: (await d.db.query('select count(*)::int trades, count(distinct wallet)::int wallets from observed_trades'))[0] }));

  // ------------------------------------------------------------- research
  app.get('/api/tournament', async () => { const out = []; for (const a of await d.engine.accounts()) { const p = await d.engine.portfolio(a.id); const curve = await d.db.query('select ts, equity from (select ts, equity, row_number() over (order by ts desc) rn, count(*) over () c from equity_points where account_id = $1) x where (rn - 1) % greatest(1, c / 60) = 0 order by ts', [a.id]); const base = a.config.strategy === 'hybrid' && a.id !== BASELINE ? (await d.db.query(`select count(*) filter (where closed_at is not null)::int closed, coalesce(sum(realized_lamports),0)::float8 / 1e9 pnl from positions where account_id = $1 and opened_at >= (select created_at from accounts where id = $2)`, [BASELINE, a.id]))[0] : null; out.push({ base, id: a.id, name: a.name, kind: a.kind, config: a.config, portfolio: p, curve }); } return out; });
  app.get('/api/missed', async () => ({ filters: await filterEffectiveness(d.db), rows: await d.db.query(`select r.id, r.mint, t.symbol, r.strategy, r.ts, r.stage, r.reason, r.reason_code, r.verdict, r.security_score, r.strategy_score, r.alpha, r.liquidity_usd, r.price_usd, r.token_age_ms, r.smart_wallets, r.max_price_usd, r.max_at, r.last_price_usd, r.last_liquidity_usd, r.outcome, r.later_eligible_at, r.later_eligible_price_usd, r.done, ${PEAK} peak from rejections r join tokens t on t.mint = r.mint order by peak desc nulls last limit 300`) }));
  app.get('/api/backtests', async () => ({ progress: d.bt.progress, rows: await d.db.query(`select id, ts, name, status, config, error, result->'metrics' metrics from backtests order by id desc limit 50`) }));
  app.get('/api/backtests/:id', async (r) => { const x = (await d.db.query('select * from backtests where id = $1', [idOf(r.params)]))[0]; if (!x) throw new ApiError(404, 'Unknown backtest'); return x; });
  app.post('/api/backtests', async (r) => { const b = backtestRequest.parse(r.body ?? {}); try { return { id: await d.bt.start(b) }; } catch (e) { throw new ApiError(409, errMsg(e)); } });
  app.get('/api/replays', async () => d.db.query(`select t.mint, t.symbol, t.icon, max(s.ts) last_ts, count(*)::int frames, exists(select 1 from positions p where p.mint = t.mint and p.account_id = 'main') traded, (select outcome from decisions d where d.mint = t.mint order by ts desc limit 1) decision from tokens t join snapshots s on s.mint = t.mint group by t.mint, t.symbol, t.icon having count(*) >= 5 order by traded desc, last_ts desc limit 150`));
  app.get('/api/replay/:mint', async (r) => { const x = await buildReplay(d.db, mintOf(r.params)); if (!x) throw new ApiError(404, 'This token has not been observed by the lab'); return x; });
  app.get('/api/hypotheses', async () => d.db.query('select * from hypotheses order by id desc limit 100'));
  app.post('/api/hypotheses/scan', async () => { await d.learning.run(); return { ok: true }; });
  app.post('/api/hypotheses/:id/test', async (r) => d.learning.test(idOf(r.params)));
  app.post('/api/hypotheses/:id/decide', async (r) => { const b = z.strictObject({ approve: z.boolean() }).parse(r.body); try { await d.learning.decide(idOf(r.params), b.approve); } catch (e) { throw new ApiError(409, errMsg(e)); } return { ok: true }; });
  app.get('/api/reports', async () => d.db.query('select * from reports order by id desc limit 60'));
  app.post('/api/reports', async (r) => { const b = z.strictObject({ kind: z.enum(['daily', 'strategy', 'security', 'rug', 'missed', 'smart_money', 'health']) }).parse(r.body); return { id: await d.learning.report(b.kind, b.kind === 'health' ? d.status() : null) }; });

  // ------------------------------------------------------------- settings
  app.get('/api/settings', async () => ({ defs: SETTING_DEFS, values: d.store.get(), audit: await d.db.query('select * from settings_audit order by id desc limit 50') }));
  app.patch('/api/settings', async (r) => { const b = z.strictObject({ values: z.record(z.string(), z.unknown()), reason: z.string().max(300).nullish() }).parse(r.body); const v = await d.store.update(b.values, 'human:dashboard', b.reason ?? null); d.events.emit('info', 'SETTINGS_CHANGED', `Changed by user: ${Object.keys(b.values).join(', ')}`, null, b.values, 0); return v; });

  // ------------------------------------------------------------- live stream
  app.get('/api/ws', { websocket: true }, (socket) => {
    const send = (m: WsMessage) => { if (socket.readyState === 1 && socket.bufferedAmount < 4_000_000) socket.send(JSON.stringify(m)); };
    send({ t: 'status', d: d.status() }); send({ t: 'agents', d: d.agents.list() }); send({ t: 'radar', d: d.u.radar() });
    void d.engine.portfolio(MAIN).then((p) => { send({ t: 'portfolio', d: p }); }).catch(() => {}); void d.engine.live(MAIN).then((ps) => { send({ t: 'positions', d: ps.map((p) => ({ ...dto(p), entry: null })) }); }).catch(() => {});
    const off = bus.onMessage(send); const ping = setInterval(() => { socket.ping(); }, 25_000);
    socket.on('close', () => { off(); clearInterval(ping); }); socket.on('error', () => { socket.close(); });
  });

  const web = d.webDir ?? resolve(import.meta.dirname, '../../../web/dist');
  if (existsSync(web)) { await app.register(fastifyStatic, { root: web }); app.setNotFoundHandler((req, reply) => (req.method === 'GET' && !req.url.startsWith('/api') ? reply.sendFile('index.html') : reply.code(404).send({ error: 'Not found' }))); }
  else app.get('/', async () => ({ message: 'API is running. Build the dashboard with "npm run build" or run "npm run dev".' }));
  return app;
}
