import type { AgentRuntime } from '../agents/runtime.ts';
import type { Llm } from '../agents/llm.ts';
import type { BacktestService } from '../backtest/service.ts';
import { backtestRequest } from '../backtest/service.ts';
import { computeMetrics, wilson } from '../backtest/engine.ts';
import { SETTING_DEFS, type Settings } from '../config/settings.ts';
import type { SettingsStore } from '../core/settingsStore.ts';
import { errMsg, fmt, mean, median } from '../core/util.ts';
import type { Db, Row } from '../db/client.ts';
import type { PaperEngine } from '../execution/paperEngine.ts';
import { MAIN } from '../execution/positionManager.ts';
import { strategyEnabled } from '../strategies/index.ts';
import { filterEffectiveness, PEAK } from './missed.ts';

export interface Proposal { title: string; problem: string; evidence: Record<string, unknown>; change: Partial<Settings>; expected: string; sample: number }
/** Below this many observations a pattern is reported but cannot be approved. */
export const MIN_SAMPLE = 30;

interface Closed { strategy: string; pnl: number; cost: number; peak: number; mult: number; reason: string; rug: boolean; recovered: boolean; holdMin: number }
const TRADE = `strategy, realized_lamports::float8 / 1e9 pnl, cost_lamports::float8 / 1e9 cost, coalesce(peak_multiple,0) peak, proceeds_lamports::float8 / nullif(cost_lamports::float8,0) mult, coalesce(exit_reason,'') reason, state = 'RUG_EXIT' rug, runner_started_at is not null recovered, (closed_at - opened_at) / 60000.0::float8 hold_min`;
const toClosed = (r: Row): Closed => ({ strategy: r.strategy, pnl: r.pnl, cost: r.cost, peak: r.peak, mult: r.mult ?? 0, reason: r.reason, rug: r.rug, recovered: r.recovered, holdMin: r.hold_min });
const step = (key: keyof Settings, value: number) => { const d = SETTING_DEFS.find((x) => x.key === key)!; return Math.min(d.max!, Math.max(d.min!, Math.round(value * 100) / 100)); };

/** Looks for recurring errors in finished trades. Pure: returns proposals and changes nothing. */
export function findPatterns(t: Closed[], s: Settings, filters: Row[], byStrategy: Closed[] = t): Proposal[] {
  const out: Proposal[] = []; const share = (xs: Closed[]) => ({ n: xs.length, of: t.length, share: t.length ? xs.length / t.length : 0, interval95: wilson(xs.length, t.length) });
  if (t.length >= 5) {
    const stops = t.filter((x) => x.reason.startsWith('Stop loss')); const cameBack = stops.filter((x) => x.peak >= 1.25);
    if (cameBack.length / t.length > 0.2 && s.recoveryPolicy !== 'quick' && s.recoveryPolicy !== 'small') out.push({ title: 'Take capital out earlier', problem: 'Many losing trades were worth at least 1.25x at some point before hitting the stop.', evidence: { ...share(cameBack), medianPeak: median(cameBack.map((x) => x.peak)) }, change: { recoveryPolicy: 'quick' }, expected: 'Fewer round trips from profit to loss; smaller runners.', sample: t.length });
    if (stops.length / t.length > 0.5 && s.stopLossPct > 20) out.push({ title: 'Tighten the stop loss', problem: 'More than half of all trades end at the stop loss.', evidence: { ...share(stops), averageLossSol: mean(stops.map((x) => x.pnl)) }, change: { stopLossPct: step('stopLossPct', s.stopLossPct - 8) }, expected: 'Smaller average loss, but more trades stopped by noise.', sample: t.length });
    const rugs = t.filter((x) => x.rug); if (rugs.length / t.length > 0.08) out.push({ title: 'Require a higher security score', problem: 'Rug exits take a noticeable share of trades.', evidence: { ...share(rugs), lostSol: rugs.reduce((a, x) => a + x.pnl, 0) }, change: { minSecurityScore: step('minSecurityScore', s.minSecurityScore + 8) }, expected: 'Fewer rug losses and fewer trades overall.', sample: t.length });
    const timeouts = t.filter((x) => x.reason.startsWith('No capital recovery')); if (timeouts.length / t.length > 0.35) out.push({ title: 'Shorten the holding limit', problem: 'Many positions expire without ever recovering their capital.', evidence: { ...share(timeouts), averagePnlSol: mean(timeouts.map((x) => x.pnl)) }, change: { maxHoldMinutes: step('maxHoldMinutes', s.maxHoldMinutes * 0.6) }, expected: 'Capital freed sooner; slow starters are missed.', sample: t.length });
    const runners = t.filter((x) => x.recovered); const gaveBack = runners.filter((x) => x.peak > 2 && x.mult < x.peak * 0.5); if (runners.length >= 5 && gaveBack.length / runners.length > 0.5) out.push({ title: 'Trail runners more tightly', problem: 'Most runners gave back more than half of their peak value.', evidence: { n: gaveBack.length, of: runners.length, interval95: wilson(gaveBack.length, runners.length), medianPeak: median(gaveBack.map((x) => x.peak)), medianFinal: median(gaveBack.map((x) => x.mult)) }, change: { runnerTrailScale: step('runnerTrailScale', s.runnerTrailScale * 0.8) }, expected: 'Keeps more of the peak; exits some large moves early.', sample: runners.length });
    for (const id of new Set(byStrategy.map((x) => x.strategy))) { const xs = byStrategy.filter((x) => x.strategy === id); const key = ({ early_launch: 'strategyEarlyLaunch', momentum_breakout: 'strategyMomentum', first_pullback: 'strategyPullback', smart_money: 'strategySmartMoney', resurrection: 'strategyResurrection', hybrid: 'strategyHybrid' } as Record<string, keyof Settings>)[id]; const ci = wilson(xs.filter((x) => x.pnl > 0).length, xs.length); const sum = xs.reduce((a, x) => a + x.pnl, 0); if (key && xs.length >= 10 && sum < 0 && ci && ci[1] < 0.45) out.push({ title: `Pause strategy ${id}`, problem: `${id} loses money and even the upper end of its win-rate interval is low.`, evidence: { trades: xs.length, pnlSol: sum, winRateInterval95: ci }, change: { [key]: false } as Partial<Settings>, expected: 'Removes a losing source of trades.', sample: xs.length }); }
  }
  // Market filters may be questioned. Security filters never are, whatever a rejected token did afterwards.
  for (const f of filters) if (f.stage === 'market' && f.finished >= 10 && f.ran / f.finished > 0.35 && f.collapsed / f.finished < 0.25) {
    const map: Record<string, Partial<Settings>> = { LIQUIDITY: { minLiquidityUsd: step('minLiquidityUsd', s.minLiquidityUsd * 0.8) }, VOLUME: { minVolume5mUsd: step('minVolume5mUsd', s.minVolume5mUsd * 0.7) }, MAX_AGE: { maxAgeHours: step('maxAgeHours', s.maxAgeHours * 1.5) } }; const c = map[f.reason_code as string];
    if (c) out.push({ title: `Relax the ${f.reason_code} filter slightly`, problem: 'Many tokens stopped only by this market filter later at least doubled.', evidence: { finished: f.finished, ran: f.ran, collapsed: f.collapsed, interval95: wilson(f.ran, f.finished), note: 'Displayed prices, not sellable values' }, change: c, expected: 'More candidates, including more weak ones.', sample: f.finished });
  }
  return out;
}

export class Learning {
  constructor(private readonly db: Db, private readonly store: SettingsStore, private readonly bt: BacktestService, private readonly engine: PaperEngine, private readonly agents: AgentRuntime, private readonly llm: Llm) {}

  async closedTrades(account = MAIN): Promise<Closed[]> {
    return (await this.db.query(`select ${TRADE} from positions where account_id = $1 and state in ('CLOSED','RUG_EXIT') order by closed_at`, [account])).map(toClosed);
  }

  /**
   * Finished trades of every account, including archived ones, that today's rules would also have allowed. Accounts often buy the same
   * coin at the same moment, which is one observation and not several, so each coin counts once: the main account's trade first,
   * then one with the same recovery and runner policy.
   */
  async comparableTrades(): Promise<{ coins: Closed[]; byStrategy: Closed[]; total: number }> {
    const s = this.store.get() as Settings;
    const rows = await this.db.query(`select ${TRADE}, mint, entry->'security'->>'verdict' verdict, (entry->'security'->>'score')::float8 security, (entry->'frame'->>'liquidityUsd')::float8 liquidity, (entry->'frame'->>'vol5m')::float8 vol5m, (entry->>'ageMs')::float8 age
      from positions where state in ('CLOSED','RUG_EXIT') order by (account_id = '${MAIN}') desc, (recovery_policy = $1 and runner_profile = $2) desc, opened_at, id`, [s.recoveryPolicy, s.runnerProfile]);
    const ok = rows.filter((r) => (r.verdict === 'PASS' || (r.verdict === 'CAUTION' && s.allowCaution)) && r.security >= s.minSecurityScore && r.liquidity >= s.minLiquidityUsd && r.vol5m >= s.minVolume5mUsd && r.age !== null && r.age >= s.minAgeMin * 60_000 && (r.strategy === 'resurrection' || r.age <= s.maxAgeHours * 3_600_000) && strategyEnabled(s, r.strategy));
    const once = (key: (r: Row) => string) => { const seen = new Set<string>(); return ok.filter((r) => !seen.has(key(r)) && seen.add(key(r))).map(toClosed); };
    return { coins: once((r) => r.mint), byStrategy: once((r) => `${r.mint}|${r.strategy}`), total: rows.length };
  }

  async run() {
    this.agents.state('learning', 'Learning', 'Reviewing finished trades and rejections'); const { coins: trades, byStrategy, total } = await this.comparableTrades(); const found = findPatterns(trades, this.store.get() as Settings, await filterEffectiveness(this.db), byStrategy); let fresh = 0;
    for (const p of found) {
      const r = await this.db.query(`insert into hypotheses (ts, title, problem, evidence, change, expected, status, sample_size, fingerprint) values ($1,$2,$3,$4::jsonb,$5::jsonb,$6,$7,$8,$9) on conflict (fingerprint) do update set evidence = excluded.evidence, sample_size = excluded.sample_size, status = case when hypotheses.status = 'NEEDS_MORE_DATA' then excluded.status else hypotheses.status end returning (xmax = 0) as inserted`,
        [Date.now(), p.title, p.problem, JSON.stringify(p.evidence), JSON.stringify(p.change), p.expected, p.sample >= MIN_SAMPLE ? 'PROPOSED' : 'NEEDS_MORE_DATA', p.sample, JSON.stringify(p.change)]); if (r[0]?.inserted) fresh++;
    }
    this.agents.report('learning', { state: 'Learning', task: 'Outcome review', conclusion: `${total} finished trade(s) in all accounts, ${trades.length} coin(s) today's rules would also buy: ${trades.length < 5 ? 'at least 5 are needed before patterns are examined' : `${found.length} pattern(s) found, ${fresh} new`}`, confidence: Math.min(0.9, trades.length / 100), refs: ['positions', 'rejections'] });
  }

  /** Compares the current settings with the proposed change on the same recorded data, in and out of sample. */
  async test(id: number, hours = 24 * 14) {
    const h = (await this.db.query('select * from hypotheses where id = $1', [id]))[0]; if (!h) throw new Error('Unknown hypothesis');
    const s = this.store.get(); const base = { mode: 'recorded' as const, hours, maxTokens: 400, recovery: s.recoveryPolicy, runner: s.runnerProfile }; const change = h.change as Partial<Settings>;
    try {
      const a = await this.bt.run(backtestRequest.parse(base)); const b = await this.bt.run(backtestRequest.parse({ ...base, recovery: change.recoveryPolicy ?? s.recoveryPolicy, runner: change.runnerProfile ?? s.runnerProfile, overrides: change })); const pick = (r: typeof a) => ({ all: brief(r.metrics), outOfSample: brief(r.splits[2]!.metrics) });
      const oos = Math.min(a.splits[2]!.metrics.trades, b.splits[2]!.metrics.trades); const better = b.splits[2]!.metrics.pnlSol > a.splits[2]!.metrics.pnlSol && b.metrics.maxDrawdownPct <= a.metrics.maxDrawdownPct * 1.1;
      const res = { current: pick(a), proposed: pick(b), conclusion: oos < 10 ? `Inconclusive: only ${oos} out-of-sample trades` : better ? 'Better out of sample without a larger drawdown' : 'Not better out of sample', warnings: a.warnings };
      await this.db.query('update hypotheses set test_result = $2::jsonb, status = case when status in (\'PROPOSED\',\'TESTED\') then \'TESTED\' else status end where id = $1', [id, JSON.stringify(res)]); this.agents.report('learning', { state: 'Learning', task: `Test: ${h.title}`, conclusion: res.conclusion, confidence: Math.min(0.9, oos / 50), refs: [`hypothesis:${id}`] }); return res;
    } catch (e) { const res = { conclusion: `Could not be tested: ${errMsg(e)}` }; await this.db.query('update hypotheses set test_result = $2::jsonb where id = $1', [id, JSON.stringify(res)]); return res; }
  }

  async decide(id: number, approve: boolean) {
    const h = (await this.db.query('select * from hypotheses where id = $1', [id]))[0]; if (!h) throw new Error('Unknown hypothesis');
    if (['APPROVED', 'REJECTED'].includes(h.status)) throw new Error('Already decided');
    if (approve && h.status !== 'TESTED') throw new Error(h.status === 'NEEDS_MORE_DATA' ? `Needs at least ${MIN_SAMPLE} observations before it can be approved` : 'Test the change before approving it');
    if (approve) await this.store.update(h.change, 'human:dashboard', `Approved hypothesis #${id}: ${h.title}`);
    await this.db.query('update hypotheses set status = $2, decided_at = $3, decided_by = $4 where id = $1', [id, approve ? 'APPROVED' : 'REJECTED', Date.now(), 'human:dashboard']);
  }

  // ------------------------------------------------------------- reports
  /** Once a day, counted from the last report or the very first start, so restarting the lab never postpones it. */
  async dailyReports(now = Date.now()): Promise<boolean> {
    const last = (await this.db.query(`select coalesce((select max(ts) from reports where kind = 'daily'), (select min(created_at) from accounts)) ts`))[0]!.ts as number | null;
    if (last === null || now - last < 86_400_000) return false;
    for (const k of ['daily', 'strategy', 'security', 'missed'] as const) await this.report(k);
    return true;
  }
  async report(kind: 'daily' | 'strategy' | 'security' | 'rug' | 'missed' | 'smart_money' | 'health', extra: unknown = null) {
    this.agents.state('reporting', 'Researching', `Writing ${kind.replace('_', ' ')} report`); const since = Date.now() - 86_400_000; const pf = await this.engine.portfolio(MAIN); let title = ''; let body: Record<string, unknown> = {};
    if (kind === 'daily') { title = 'Daily performance'; body = { portfolio: pf, last24h: (await this.db.query(`select count(*)::int opened, count(*) filter (where closed_at > $1)::int closed, count(*) filter (where state='RUG_EXIT' and closed_at > $1)::int rugs from positions where account_id='main' and (opened_at > $1 or closed_at > $1)`, [since]))[0], discovered: (await this.db.query('select count(*)::int n from tokens where first_seen_at > $1', [since]))[0]!.n, reviewed: (await this.db.query('select count(distinct mint)::int n from security_reports where ts > $1', [since]))[0]!.n }; }
    if (kind === 'strategy') { title = 'Strategy comparison'; const rows = []; for (const a of await this.engine.accounts()) { const t = await this.closedTrades(a.id); const p = await this.engine.portfolio(a.id); rows.push({ account: a.name, config: a.config, trades: t.length, equity: p.equitySol, returnPct: p.returnPct, maxDrawdownPct: p.maxDrawdownPct, winRateInterval95: wilson(t.filter((x) => x.pnl > 0).length, t.length), profitFactor: p.profitFactor }); } body = { accounts: rows, note: 'Returns below 30 closed trades per account are mostly luck.' }; }
    if (kind === 'security') { title = 'Security review'; body = { verdicts: await this.db.query('select verdict, count(distinct mint)::int tokens from security_reports where ts > $1 group by verdict order by 2 desc', [since]), topReasons: await this.db.query(`select c->>'label' label, count(distinct mint)::int tokens from security_reports, jsonb_array_elements(report->'checks') c where ts > $1 and c->>'status' = 'fail' group by 1 order by 2 desc limit 12`, [since]) }; }
    if (kind === 'rug') { title = 'Rug case studies'; body = { cases: await this.db.query(`select mint, symbol, strategy, opened_at, closed_at, exit_reason, realized_lamports::float8/1e9 realized_sol, recovered_lamports::float8/1e9 recovered_sol, entry->'security' security_at_entry from positions where account_id='main' and state='RUG_EXIT' order by closed_at desc limit 20`) }; }
    if (kind === 'missed') { title = 'Missed opportunities'; body = { filters: await filterEffectiveness(this.db), biggest: await this.db.query(`select r.mint, t.symbol, r.strategy, r.reason_code, r.price_usd, r.max_price_usd, ${PEAK} peak, r.outcome from rejections r join tokens t on t.mint=r.mint where r.price_usd > 0 order by peak desc nulls last limit 15`), note: 'Peaks are displayed prices. Security filters are never relaxed because a rejected token rose.' }; }
    if (kind === 'smart_money') { title = 'Smart money'; body = { classes: await this.db.query('select classification, count(*)::int n from wallets group by 1 order by 2 desc'), best: await this.db.query('select address, classification, score, closed, win_rate, realized_sol from wallets where score is not null order by score desc limit 15'), signals: (await this.db.query('select count(*)::int n, avg(last_price_usd/nullif(our_price_usd,0)-1)*100 avg_change_pct, avg(latency_ms) avg_latency_ms from smart_signals'))[0] }; }
    if (kind === 'health') { title = 'System health'; body = { status: extra, events: await this.db.query('select type, level, count(*)::int n from system_events where ts > $1 group by 1,2 order by 3 desc limit 20', [since]) }; }
    const c = kind === 'health' ? null : await this.llm.comment(`Write commentary for the report "${title}"`, body);
    const id = (await this.db.query('insert into reports (ts, kind, title, body, commentary, commentary_engine) values ($1,$2,$3,$4::jsonb,$5,$6) returning id', [Date.now(), kind, title, JSON.stringify(body), c ? `${c.summary}\n\n${c.interpretation}\n\nRisks: ${c.risks.join('; ')}` : null, c ? 'llm' : null]))[0]!.id as number;
    this.agents.report('reporting', { state: 'Idle', task: `${title} report`, conclusion: `Report #${id} written. Equity ${fmt(pf.equitySol, 3)} SOL, ${pf.closedPositions} closed trade(s)`, confidence: 1, refs: [`report:${id}`] }); return id;
  }
}
const brief = (m: ReturnType<typeof computeMetrics>) => ({ trades: m.trades, pnlSol: m.pnlSol, winRate: m.winRate, maxDrawdownPct: m.maxDrawdownPct, profitFactor: m.profitFactor });
