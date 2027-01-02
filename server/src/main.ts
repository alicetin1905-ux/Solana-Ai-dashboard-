import type { SystemStatus } from '../../shared/types.ts';
import { meteora, orca, raydium } from './adapters/dexPools.ts';
import { dexscreener } from './adapters/dexscreener.ts';
import { gecko } from './adapters/geckoterminal.ts';
import { jupiter, quote } from './adapters/jupiter.ts';
import { pumpportal, PumpStream } from './adapters/pumpportal.ts';
import { rpc, tokenAmounts } from './adapters/rpc.ts';
import { rugcheck } from './adapters/rugcheck.ts';
import { Llm } from './agents/llm.ts';
import { AgentRuntime } from './agents/runtime.ts';
import { buildApi } from './api/server.ts';
import { BacktestService } from './backtest/service.ts';
import { env } from './config/env.ts';
import { bus } from './core/bus.ts';
import { EventLog } from './core/events.ts';
import { QueueTimeoutError } from './core/limiter.ts';
import { log } from './core/log.ts';
import { milestone } from './core/milestone.ts';
import { Notifier, pauseNotice, phoneMessage } from './core/notify.ts';
import { SettingsStore } from './core/settingsStore.ts';
import { Supervisor } from './core/supervisor.ts';
import { errMsg } from './core/util.ts';
import { migrate, openDb } from './db/client.ts';
import { Intel } from './engines/intel.ts';
import { Pipeline } from './engines/pipeline.ts';
import { VARIANTS } from './engines/tournament.ts';
import { type BackupInfo, backupDir, listBackups, makeBackup } from './db/backup.ts';
import { Universe } from './engines/universe.ts';
import { PaperEngine, toDto } from './execution/paperEngine.ts';
import { MAIN, PositionManager } from './execution/positionManager.ts';
import { Learning } from './learning/learning.ts';
import { trackRejections } from './learning/missed.ts';

const startedAt = Date.now();
const db = await openDb({ exclusive: true, url: env.databaseUrl, dataDir: env.dataDir }); const applied = await migrate(db); log.info({ database: db.kind, applied }, 'database ready');
const store = new SettingsStore(db); await store.load(); const settings = () => store.get();
const agents = new AgentRuntime(db); await agents.load(); const events = new EventLog(db); const phone = new Notifier(env.ntfyTopic, env.ntfyUrl); events.onEvent = (e) => { phone.push(phoneMessage(e)); }; const llm = new Llm();
const u = new Universe(db, agents); const engine = new PaperEngine(db, settings, () => u.solUsd);
const intel = new Intel(db, u, agents, events, settings);
const pm = new PositionManager(db, engine, u, intel, agents, events, settings, { quote, tokenAmounts, jupiterRpm: env.jupiterRpm });
const sources = [jupiter, dexscreener, rugcheck, rpc, gecko, pumpportal, meteora, raydium, orca];

/** Anything here stops new entries. Exits keep running. */
const blockers = (): string[] => {
  const out = sources.filter((s) => s.critical && ['down', 'degraded'].includes(s.health().status)).map((s) => `${s.name} is ${s.health().status}`);
  if (!u.solUsd || Date.now() - u.solUsdAt > 120_000) out.push('SOL/USD price is stale'); return out;
};
const pipeline = new Pipeline(db, u, intel, engine, agents, events, llm, settings, blockers); u.onFrame = (t) => { pipeline.onFrame(t); };
const bt = new BacktestService(db, settings, () => u.solUsd); await bt.init(); const learning = new Learning(db, store, bt, engine, agents, llm);

for (const n of await engine.reconcile()) events.emit('warn', 'RESTART_RECOVERY', n, null, null, 0);
await engine.ensureAccount(MAIN, 'Main paper account', 'main', {});
for (const v of VARIANTS) await engine.ensureAccount(v.id, v.name, 'tournament', { strategy: v.strategy ?? undefined, recovery: v.recovery, runner: v.runner, rules: v.rules, description: v.description });
const heldMints = [...new Set((await engine.live()).map((p) => p.mint))]; u.held = new Set(heldMints);
log.info({ restored: await u.restore(heldMints), openPositions: heldMints.length }, 'state restored');

const sup = new Supervisor((task, err) => { events.emit('warn', 'TASK_FAILED', `${task}: ${err}`, null, { task }, 300_000); });
let backup: BackupInfo | null = db.copyTo ? listBackups(backupDir())[0] ?? null : null;
const status = (): SystemStatus => {
  const b = [...blockers()]; if (settings().killSwitch) b.unshift('Kill switch is on');
  return { phone: phone.status(), backup: backup && { at: backup.at, bytes: backup.bytes }, startedAt, now: Date.now(), mode: 'PAPER', entriesAllowed: b.length === 0, entryBlockers: b, killSwitch: settings().killSwitch, database: db.kind, universe: u.tokens.size, work: { ...agents.work }, candidates: [...u.tokens.values()].filter((t) => t.signals.some((s) => s.triggered)).length, solUsd: u.solUsd, llm: { enabled: llm.enabled, calls: llm.calls }, sources: sources.map((s) => s.health()), tasks: sup.status(), market: pipeline.regime(), counters: { ...u.counters, ...pipeline.counters, reviewQueue: pipeline.queued } };
};

// --- loops -----------------------------------------------------------------
sup.add('sol price', 20_000, () => u.refreshSolPrice());
sup.add('market data', 4000, () => u.refreshMarket(), 1500);
sup.add('jupiter stats', 25_000, () => u.refreshJupiter(), 4000);
let i = 0; for (const [name, s] of Object.entries(u.discovery)) sup.add(`discovery: ${name}`, s.everyMs, async () => {
  agents.state('discovery', 'Scanning', name);
  let n: number; try { n = await s.run(); } catch (e) { if (!(e instanceof QueueTimeoutError)) throw e; agents.state('discovery', 'Waiting for data', `${name}: skipped, request budget is used by more urgent work`); return; }
  if (n > 0) agents.report('discovery', { state: 'Scanning', task: name, conclusion: `${n} new token${n === 1 ? '' : 's'} from ${name}`, confidence: 1, to: 'alpha', refs: [name] });
}, 1000 + i++ * 1500);
sup.add('review queue', 1000, () => pipeline.work(), 3000);
sup.add('positions', 1500, () => pm.tick(), 2500);
sup.add('smart money', 60_000, () => intel.updateSignals(), 45_000);
sup.add('wallet history', 180_000, () => intel.readMoreTrades(), 90_000);
sup.add('missed opportunities', 60_000, async () => { agents.did('learning', await trackRejections(db)); }, 60_000);
sup.add('evict', 30_000, async () => { u.evict(); }, 30_000);
sup.add('equity', 60_000, async () => { for (const a of await engine.accounts()) { await engine.recordEquity(a.id); agents.did('reporting'); } }, 10_000);
sup.add('learning', 3_600_000, () => learning.run(), 300_000);
sup.add('daily reports', 1_800_000, async () => { await learning.dailyReports(); }, 600_000);
if (db.copyTo) sup.add('backup', 1_800_000, async () => {
  if (backup && Date.now() - backup.at < 86_400_000) return;
  try { backup = await makeBackup(db, backupDir()); events.emit('info', 'BACKUP', `Backup made and read back: ${(backup.bytes / 1e6).toFixed(1)} MB`); }
  // Not thrown: a failed task is retried within a minute, and each attempt reads the whole database.
  catch (e) { events.emit(backup && Date.now() - backup.at < 2 * 86_400_000 ? 'warn' : 'critical', 'BACKUP_FAILED', `Backup failed: ${errMsg(e)}`, null, null, 21_600_000); }
}, 240_000);
sup.add('trade milestone', 60_000, async () => { const m = await milestone(db, MAIN, await engine.portfolio(MAIN)); if (m) events.emit('info', 'TRADE_MILESTONE', `${m.closed} trades closed: ${m.wins} won, ${m.closed - m.wins} lost`, null, m); }, 120_000);
const paused = pauseNotice(); sup.add('phone messages', 60_000, async () => { phone.push(paused(blockers())); }, 120_000);
sup.add('retention', 3_600_000, async () => {
  const cut = Date.now() - settings().snapshotRetentionDays * 86_400_000;
  // Tokens we traded keep their full history so replays stay complete.
  for (const t of ['snapshots', 'security_reports', 'exit_ladders', 'observed_trades']) await db.query(`delete from ${t} where ts < $1 and mint not in (select mint from positions)`, [cut]);
  // A wallet seen on one token only says nothing about its skill; keeping those rows would only fill the disk.
  await db.query(`delete from observed_trades where ts < $1 and mint not in (select mint from positions) and wallet in (select wallet from observed_trades group by wallet having count(distinct mint) = 1)`, [Date.now() - 3 * 86_400_000]);
  await db.query('delete from pool_reserves where ts < $1', [cut]); await db.query(`delete from agent_events where ts < $1 and mint is null`, [cut]);
}, 120_000);
sup.add('broadcast', 2000, async () => {
  bus.publish({ t: 'status', d: status() });
}, 2000);
sup.add('broadcast positions', 1000, async () => {
  bus.publish({ t: 'portfolio', d: await engine.portfolio(MAIN) });
  bus.publish({ t: 'positions', d: (await engine.live(MAIN)).map((p) => { const t = u.get(p.mint); return { ...toDto(p, { exitability: t?.exit?.score ?? null, verdict: t?.security?.verdict ?? null, lifecycle: t?.lifecycle ?? null }), entry: null }; }) });
}, 2000);
sup.add('broadcast radar', 4000, async () => { bus.publish({ t: 'radar', d: u.radar() }); }, 3000);
const stream = new PumpStream((m) => { u.onCreate(m); }, (m) => { u.onMigrate(m); }); stream.start();

const app = await buildApi({ db, u, intel, engine, pm, agents, events, store, bt, learning, status, phone });
await app.listen({ host: env.host, port: env.port }); log.info(`Paper trading lab on http://${env.host}:${env.port}`);
events.emit('info', 'STARTED', `Lab started in paper mode (${db.kind})`, null, null, 0);

let stopping = false;
const stop = async (sig: string) => {
  if (stopping) return; stopping = true; log.info({ sig }, 'shutting down');
  try { stream.stop(); await sup.stop(); await phone.flush(); agents.stop(); app.websocketServer.clients.forEach((c) => { c.terminate(); }); await app.close(); await db.close(); } catch (e) { log.error({ err: errMsg(e) }, 'shutdown problem'); }
  process.exit(0);
};
for (const s of ['SIGINT', 'SIGTERM'] as const) process.on(s, () => { void stop(s); });
process.on('unhandledRejection', (e) => { log.error({ err: errMsg(e) }, 'unhandled rejection'); });
