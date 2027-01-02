import { lowestLiquidity } from './tournament.ts';
import type { StrategyId, StrategySignal } from '../../../shared/types.ts';
import { jupiter, quote } from '../adapters/jupiter.ts';
import type { Llm } from '../agents/llm.ts';
import type { AgentRuntime } from '../agents/runtime.ts';
import type { Settings } from '../config/settings.ts';
import type { EventLog } from '../core/events.ts';
import { PRIORITY } from '../core/limiter.ts';
import { log } from '../core/log.ts';
import { errMsg, fmt, sleep, SOL_MINT, toLamports } from '../core/util.ts';
import type { Db } from '../db/client.ts';
import { bpsCut, txFee } from '../execution/fill.ts';
import type { AccountRow, PaperEngine } from '../execution/paperEngine.ts';
import { MAIN } from '../execution/positionManager.ts';
import { evaluateAll, localHighBreak, strategyEnabled } from '../strategies/index.ts';
import type { Intel } from './intel.ts';
import { alphaScore, categorize, classifyLifecycle } from './market.ts';
import { evaluateRisk, type Gate } from './risk.ts';
import type { TokenState, Universe } from './universe.ts';

/** New frame -> lifecycle, scores, strategies -> security review -> risk gates -> paper order. */
export class Pipeline {
  private readonly queue = new Map<string, number>();
  private working = 0; private entering = false; private lastDecision = new Map<string, string>();
  readonly counters = { evaluations: 0, analyses: 0, entries: 0, rejections: 0, vetoes: 0 };
  constructor(private readonly db: Db, private readonly u: Universe, private readonly intel: Intel, private readonly engine: PaperEngine, private readonly agents: AgentRuntime, private readonly events: EventLog, private readonly llm: Llm, private readonly settings: () => Readonly<Settings>, private readonly blockers: () => string[]) {}

  onFrame(t: TokenState) {
    const f = t.frames.at(-1)!; const now = Date.now(); const m = t.meta; const s = this.settings();
    this.counters.evaluations++; this.agents.did('alpha');
    const age = this.u.ageMs(t, now); const life = classifyLifecycle({ frame: f, history: t.frames, dex: m.dex, createdAt: m.createdAt, poolCreatedAt: m.poolCreatedAt, now });
    if (life !== t.lifecycle) { t.lifecycle = life; t.persisted = false; }
    t.alpha = alphaScore(f, t.frames, age, t.smart.independentBuyers, now);
    t.signals = evaluateAll({ now, frame: f, history: t.frames, ageMs: age, poolAgeMs: m.poolCreatedAt === null ? null : now - m.poolCreatedAt, lifecycle: life, security: t.security, creator: t.creator, exit: t.exit, smart: t.smart }, s);
    t.categories = categorize({ lifecycle: life, frame: f, alpha: t.alpha.score, verdict: t.security?.verdict ?? null, smartBuyers: t.smart.independentBuyers, trending: now - t.trendingAt < 600_000, ageMs: age, breakout: localHighBreak(t.frames, now) });

    const base = (f.liquidityUsd ?? 0) >= lowestLiquidity(s) && (f.vol5m ?? 0) >= s.minVolume5mUsd && age !== null && age >= s.minAgeMin * 60_000 * 0.6;
    if (!base) return;
    this.agents.did('entry'); // an eligible token was checked for a trigger
    const best = Math.max(...t.signals.map((x) => x.score)); const trig = t.signals.some((x) => x.triggered);
    const ttl = t.security?.verdict === 'REJECT' ? 1_800_000 : (trig ? s.securityTtlSec : 600) * 1000;
    if ((trig || best >= s.minStrategyScore - 15 || t.alpha.score >= 50) && now - t.deepAt > ttl && !t.analysing) this.queue.set(m.mint, t.alpha.score + (trig ? 100 : 0) + (t.security ? 0 : 20));
    if (trig && t.security && now - t.security.ts <= s.securityTtlSec * 1000) void this.consider(t);
  }

  /** Drains the review queue, best candidates first, with limited concurrency so quotes stay available for exits. */
  async work() {
    // Reviews cost three quotes each: when the quote budget is behind, let it catch up before starting another.
    while (this.working < 2 && this.queue.size && jupiter.limiter.queued < 5) {
      const [mint] = [...this.queue].sort((a, b) => b[1] - a[1])[0]!; this.queue.delete(mint); const t = this.u.get(mint); if (!t || t.analysing) continue;
      this.working++;
      void this.review(t).catch((e: unknown) => { log.warn({ mint, err: errMsg(e) }, 'review failed'); this.agents.report('security', { state: 'Error', task: `Review ${t.meta.symbol}`, mint, conclusion: errMsg(e) }); }).finally(() => { this.working--; });
    }
  }
  get queued() { return this.queue.size + this.working; }

  private async review(t: TokenState) {
    const now = Date.now(); this.counters.analyses++; const first = !t.security; t.deepAt = now;
    if (first && t.alpha) this.agents.report('alpha', { state: 'Trade candidate', task: `Score ${t.meta.symbol}`, mint: t.meta.mint, to: 'security', confidence: t.alpha.factors.filter((x) => x.raw !== 'no data').length / t.alpha.factors.length, conclusion: `Alpha ${t.alpha.score}/100. ${t.alpha.interpretation}`, refs: [t.frames.at(-1)!.source] });
    await this.intel.analyse(t);
    const r = t.security!; const ok = r.verdict === 'PASS' || r.verdict === 'CAUTION';
    if (!ok) await this.reject(t, 'screen', 'security', `SECURITY_${r.verdict}`, r.rejectionReason ?? r.verdict, null);
    else {
      if (t.intelAt === 0 && (this.u.ageMs(t) ?? Infinity) < 6 * 3_600_000) { t.intelAt = now; void this.intel.launchForensics(t).catch((e: unknown) => { log.info({ err: errMsg(e) }, 'launch forensics unavailable'); }); }
      if (now - t.tradesAt > 300_000) { t.tradesAt = now; void this.intel.ingestTrades(t).catch((e: unknown) => { log.info({ err: errMsg(e) }, 'trade ingest unavailable'); }); }
    }
    this.onFrame(t);
  }

  /** Evaluates the main account and every tournament account for one token, then prices all approved entries with the same two real quotes. */
  private async consider(t: TokenState) {
    if (this.entering) return; this.entering = true;
    try {
      const s = this.settings(); const m = t.meta; const trig = t.signals.filter((x) => x.triggered && strategyEnabled(s, x.strategy)).sort((a, b) => b.score - a.score || (a.strategy === 'hybrid' ? 1 : -1)); if (!trig.length || m.decimals === null) return;
      const accounts = (await this.engine.accounts()).filter((a) => a.kind === 'main' || (a.kind === 'tournament' && s.tournamentEnabled)); const plans: { a: AccountRow; sig: StrategySignal; gates: Gate[] }[] = [];
      for (const a of accounts) {
        const sig = a.kind === 'main' || !a.config.strategy ? trig[0]! : t.signals.find((x) => x.strategy === a.config.strategy && x.triggered); if (!sig) continue;
        const risk = evaluateRisk({ rules: a.config.rules, alpha: t.alpha?.score ?? null, now: Date.now(), settings: s, strategy: sig.strategy, signal: sig, security: t.security, exit: t.exit, frame: t.frames.at(-1) ?? null, ageMs: this.u.ageMs(t), sizeSol: s.entrySizeSol, account: await this.engine.riskState(a.id, m.mint, m.creator), system: { degradedCritical: this.blockers(), killSwitch: s.killSwitch } });
        this.agents.did('risk'); if (a.kind === 'main') await this.logDecision(t, sig, risk.approved, risk.gates);
        if (risk.approved) plans.push({ a, sig, gates: risk.gates });
      }
      if (plans.length) await this.enter(t, plans);
    } catch (e) { log.error({ err: errMsg(e) }, 'entry evaluation failed'); this.events.emit('warn', 'ENTRY_ERROR', `Entry evaluation for ${t.meta.symbol} failed: ${errMsg(e)}`, t.meta.mint); } finally { this.entering = false; }
  }

  private async logDecision(t: TokenState, sig: StrategySignal, approved: boolean, gates: Gate[]) {
    const failed = gates.filter((g) => !g.pass); const code = approved ? 'APPROVED' : failed.map((g) => g.code).join(','); const key = `${t.meta.mint}|${sig.strategy}`;
    if (!approved && this.lastDecision.get(key) === code) return; this.lastDecision.set(key, code); if (this.lastDecision.size > 3000) this.lastDecision.clear();
    if (!approved && failed.some((g) => g.code === 'ALREADY_HELD')) return;
    await this.db.query('insert into decisions (ts, mint, account_id, strategy, outcome, reasons, context) values ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb)', [Date.now(), t.meta.mint, MAIN, sig.strategy, approved ? 'APPROVED' : 'REJECTED', JSON.stringify(gates), JSON.stringify(this.snapshot(t, sig))]);
    this.agents.report('risk', { state: approved ? 'Evaluating risk' : 'Vetoing', task: `${sig.strategy} on ${t.meta.symbol}`, mint: t.meta.mint, to: 'entry', decision: approved ? 'APPROVE' : 'VETO', confidence: 1, conclusion: approved ? `All ${gates.length} gates passed` : failed.map((g) => `${g.label}: ${g.detail}`).join('; '), refs: gates.map((g) => g.code) });
    if (approved) { await this.db.query('update rejections set later_eligible_at = $2, later_eligible_price_usd = $3 where mint = $1 and later_eligible_at is null', [t.meta.mint, Date.now(), t.frames.at(-1)?.priceUsd ?? null]); return; }
    this.counters.vetoes++; const lead = failed.find((g) => g.stage === 'security') ?? failed[0]!; await this.reject(t, sig.strategy, lead.stage, lead.code, failed.map((g) => `${g.label}: ${g.detail}`).join('; '), sig.score);
  }

  private async reject(t: TokenState, strategy: string, stage: string, code: string, reason: string, score: number | null) {
    const f = t.frames.at(-1); const r = await this.db.query(`insert into rejections (mint, strategy, ts, stage, reason, reason_code, verdict, security_score, strategy_score, alpha, liquidity_usd, price_usd, token_age_ms, smart_wallets, market, max_price_usd, min_price_usd, last_price_usd, last_liquidity_usd, last_checked_at)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$12,$12,$12,$11,$3) on conflict (mint, strategy, reason_code) do nothing returning id`,
    [t.meta.mint, strategy, Date.now(), stage, reason.slice(0, 1000), code, t.security?.verdict ?? null, t.security?.score ?? null, score, t.alpha?.score ?? null, f?.liquidityUsd ?? null, f?.priceUsd ?? null, this.u.ageMs(t), t.smart.independentBuyers, JSON.stringify(f ?? null)]);
    if (r.length) this.counters.rejections++;
  }

  private snapshot(t: TokenState, sig: StrategySignal) {
    return { frame: t.frames.at(-1), ageMs: this.u.ageMs(t), lifecycle: t.lifecycle, signal: sig, allSignals: t.signals.map((x) => ({ strategy: x.strategy, score: x.score, triggered: x.triggered })), alpha: t.alpha, security: t.security && { verdict: t.security.verdict, score: t.security.score, ts: t.security.ts, confidence: t.security.confidence },
      creatorScore: t.creator?.limited ? null : t.creator?.score ?? null, smart: t.smart, exit: t.exit && { score: t.exit.score, roundTripLossPct: t.exit.roundTripLossPct, ts: t.exit.ts }, pool: t.meta.poolAddress, dex: t.meta.dex, dataSources: [t.frames.at(-1)?.source, 'rugcheck', 'solana-rpc', 'jupiter'] };
  }

  private async enter(t: TokenState, plans: { a: AccountRow; sig: StrategySignal; gates: Gate[] }[]) {
    const s = this.settings(); const m = t.meta; const f = t.frames.at(-1)!; const begun: { e: { positionId: number; orderId: number; key: string }; a: AccountRow; sig: StrategySignal }[] = [];
    const exit = t.exit?.roundTripLossPct; const level = (t.security?.verdict === 'PASS' ? 'moderate' : 'high');
    for (const { a, sig, gates } of plans) {
      const recoveryPolicy = a.config.recovery ?? s.recoveryPolicy; const runnerProfile = a.config.runner ?? s.runnerProfile;
      const e = await this.engine.beginEntry({ accountId: a.id, mint: m.mint, symbol: m.symbol, pool: m.poolAddress, dex: m.dex, creator: m.creator, decimals: m.decimals!, strategy: sig.strategy, recoveryPolicy, runnerProfile, sizeSol: s.entrySizeSol, liquidityUsd: f.liquidityUsd,
        entry: { ...this.snapshot(t, sig), riskLevel: level, confidence: t.security?.confidence ?? null, gates: gates.map((g) => ({ code: g.code, detail: g.detail })), reasoning: [`Strategy: ${sig.summary}`, `Alpha: ${t.alpha?.interpretation}`, `Security: ${t.security?.verdict} ${t.security?.score}/100`, `Exitability: ${t.exit?.score}/100`] } });
      if ('rejected' in e) { log.info({ account: a.id, why: e.rejected }, 'entry not started'); continue; } begun.push({ e, a, sig });
    }
    if (!begun.length) return;
    const main = begun.find((b) => b.a.kind === 'main'); if (main) this.agents.state('entry', 'Trade candidate', `Pricing ${m.symbol}`);
    const lam = toLamports(s.entrySizeSol); const ask = () => quote(SOL_MINT, m.mint, lam, s.slippageToleranceBps, PRIORITY.entry).catch((e: unknown) => { log.warn({ err: errMsg(e) }, 'buy quote failed'); return null; });
    const dq = await ask(); if (dq) await sleep(s.latencyMs); const eq = dq ? await ask() : null;
    const mark = exit == null ? null : bpsCut(BigInt(Math.round(Number(lam) * (1 - exit / 100))), s.extraSlippageBps) - txFee(s);
    for (const b of begun) {
      const r = await this.engine.settleEntry(b.e, dq, eq, mark);
      if (b.a.kind !== 'main') continue;
      if (r.ok) { this.counters.entries++; this.u.held.add(m.mint); }
      this.agents.report('entry', { state: r.ok ? 'Monitoring position' : 'Error', task: `Buy ${m.symbol}`, mint: m.mint, to: r.ok ? 'recovery' : null, decision: r.ok ? 'ENTER' : 'FAILED', confidence: t.security?.confidence ?? null, conclusion: r.ok ? `Paper bought ${s.entrySizeSol} SOL via ${b.sig.strategy} (${b.sig.score}/100)` : `Paper order failed: ${r.failure}`, refs: [`position:${b.e.positionId}`, `order:${b.e.orderId}`] });
      this.events.emit(r.ok ? 'info' : 'warn', r.ok ? 'ENTRY' : 'ENTRY_FAILED', r.ok ? `Bought ${m.symbol} for ${s.entrySizeSol} SOL (${b.sig.strategy})` : `${m.symbol} entry failed: ${r.failure}`, m.mint, { position: b.e.positionId, symbol: m.symbol, sol: s.entrySizeSol }, 0);
      if (r.ok && this.llm.enabled) void this.llm.comment('Comment on this paper entry', { symbol: m.symbol, ...this.snapshot(t, b.sig) }).then((c) => { if (c) this.agents.report('alpha', { state: 'Analyzing', task: `Commentary on ${m.symbol}`, mint: m.mint, engine: 'llm', confidence: c.confidence, conclusion: `${c.summary} ${c.interpretation} Risks: ${c.risks.join('; ')}`, refs: [`position:${b.e.positionId}`] }); });
    }
  }

  regime(): { regime: string; detail: string } {
    const xs = [...this.u.tokens.values()].map((t) => t.frames.at(-1)).filter((f) => f && f.change1h !== null && (f.vol1h ?? 0) > 5000).map((f) => f!.change1h!); if (xs.length < 10) return { regime: 'Not enough data', detail: `${xs.length} active tokens` };
    const up = xs.filter((x) => x > 0).length / xs.length; const label = up > 0.6 ? 'Risk-on' : up < 0.4 ? 'Risk-off' : 'Mixed';
    return { regime: label, detail: `${fmt(up * 100, 0)}% of ${xs.length} active tokens are up over 1h` };
  }
}
export type { StrategyId };
