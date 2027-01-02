import type { Frame } from '../../../shared/types.ts';
import type { Quote } from '../adapters/jupiter.ts';
import type { AgentRuntime } from '../agents/runtime.ts';
import type { Settings } from '../config/settings.ts';
import type { EventLog } from '../core/events.ts';
import { PRIORITY } from '../core/limiter.ts';
import { log } from '../core/log.ts';
import { errMsg, fmt, sleep, SOL_MINT, toLamports, toSol } from '../core/util.ts';
import type { Db } from '../db/client.ts';
import { type Curve, curveOut, fitCurve } from '../engines/exitModel.ts';
import type { Intel } from '../engines/intel.ts';
import { buySellRatio, growthPct, volatility5m, volumeAcceleration, withdrawnPct } from '../engines/market.ts';
import { trialRules } from '../engines/tournament.ts';
import type { TokenState, Universe } from '../engines/universe.ts';
import { bpsCut, txFee } from './fill.ts';
import { isRecovered, type PaperEngine, type Pos, type SellPurpose } from './paperEngine.ts';
import { planRecovery, recoveryStages, restStop, sizeRecoverySale, takeAll, type SellQuoter } from './recovery.ts';
import { decideRunner, hardExit, type HardExitInput, RUNNER_PROFILES } from './runner.ts';

export type QuoteFn = (input: string, output: string, raw: bigint, bps: number, priority: number) => Promise<Quote | null>;
export const MAIN = 'main';
/** Exits that mean the token collapsed, however the exit was labelled. The same pattern is in migration 002. */
export const COLLAPSE = /liquidity collapsed|as rugged|no sell route for \d+ minutes|exit value is (9\d|100)(\.\d+)?% below/i;

export function supportLevel(h: Frame[], now: number, minutes: number): number | null {
  const xs = h.filter((f) => f.ts >= now - minutes * 60_000 && f.ts <= now - 60_000 && f.priceUsd !== null).map((f) => f.priceUsd!);
  return xs.length >= 4 ? Math.min(...xs) : null;
}

/**
 * How often each token gets a fresh sell quote. Marks may use half of the Jupiter budget, so exits and entries always have room.
 * Tokens of the main account come first; tokens held only by tournament accounts get at most half of the marks.
 */
export function markIntervals(rpm: number, main: number, others: number): { main: number; others: number } {
  const budget = rpm * 0.5; const o = Math.max(20_000, others * 60_000 / (budget * 0.5)); const used = others * 60_000 / o;
  return { main: Math.max(5000, main * 60_000 / (budget - used)), others: main ? o : Math.max(20_000, others * 60_000 / budget) };
}

/** Marks, protects, recovers and trails every open position, in all accounts. */
export class PositionManager {
  private readonly quotes = new Map<string, { at: number; spot: number | null; /** pool price read from the chain */ chain?: number | null; curve: Curve | null; noRoute: boolean }>();
  private readonly reserves = new Map<string, { peak: number; last: number; at: number; price: number | null; savedAt: number }>();
  /** After a failed sale: when to try again. A newer sell quote overrules the wait. */
  private readonly retry = new Map<number, { failedAt: number; at: number; saidAt: number }>();
  private vaultsAt = 0;
  /** One real post-decision quote per token and round, shared by the tournament accounts selling in that round. */
  private readonly exitQuotes = new Map<string, { round: number; curve: Curve | null }>();
  private round = 0;
  constructor(private readonly db: Db, private readonly engine: PaperEngine, private readonly u: Universe, private readonly intel: Intel, private readonly agents: AgentRuntime, private readonly events: EventLog, private readonly settings: () => Readonly<Settings>,
    private readonly io: { quote: QuoteFn; tokenAmounts: (a: string[]) => Promise<(bigint | null)[]>; jupiterRpm: number; sleep?: typeof sleep }) {}

  async tick() {
    this.round++;
    const live = (await this.engine.live()).filter((p) => p.state !== 'ENTRY_PENDING');
    const by = new Map<string, Pos[]>(); for (const p of live) by.set(p.mint, [...(by.get(p.mint) ?? []), p]);
    this.u.held = new Set(by.keys());
    for (const [mint, ps] of by) if (!this.u.get(mint)) this.u.add({ mint, source: 'held', symbol: ps[0]!.symbol, trending: true });
    for (const m of this.quotes.keys()) if (!by.has(m)) { this.quotes.delete(m); this.reserves.delete(m); }
    if (!by.size) { this.agents.state('runner', 'Idle', 'No open positions'); this.agents.state('recovery', 'Idle', 'No open positions'); return; }
    await this.pollReserves([...by.keys()]).catch((e: unknown) => { log.warn({ err: errMsg(e) }, 'reserve poll failed'); });
    const mine = [...by.values()].filter((ps) => ps.some((p) => p.accountId === MAIN)).length; const every = markIntervals(this.io.jupiterRpm, mine, by.size - mine);
    const res = await Promise.allSettled([...by].map(([mint, ps]) => this.manageMint(mint, ps, ps.some((p) => p.accountId === MAIN) ? every.main : every.others)));
    for (const r of res) if (r.status === 'rejected') log.warn({ err: errMsg(r.reason) }, 'position management failed');
  }

  /** Reads pool vaults straight from the chain. This sees a liquidity pull before any indexer does. */
  private async pollReserves(mints: string[]) {
    if (Date.now() - this.vaultsAt < 4000) return; this.vaultsAt = Date.now();
    const pools = mints.map((m) => this.u.get(m)?.meta.poolAddress).filter((x): x is string => !!x);
    const rows = await this.db.query('select address, mint, base_vault, quote_vault, dex from pools where address = any($1::text[]) and quote_vault is not null', [pools]); if (!rows.length) return;
    const vals = await this.io.tokenAmounts(rows.slice(0, 50).flatMap((r) => [r.base_vault, r.quote_vault])); const now = Date.now();
    for (const [i, r] of rows.slice(0, 50).entries()) {
      const q = vals[i * 2 + 1]; if (q === null || q === undefined) continue; // bonding-curve reserves are not token accounts
      // sqrt(base * quote) stays constant while people trade and only falls when liquidity is taken out.
      const b = vals[i * 2]; const last = b ? Math.sqrt(Number(q)) * Math.sqrt(Number(b)) : Number(q); const e = this.reserves.get(r.mint) ?? { peak: last, last, at: now, price: null, savedAt: 0 }; const drop = e.last > 0 ? (1 - last / e.last) * 100 : 0; e.last = last; e.peak = Math.max(e.peak, last); e.at = now; e.price = b ? Number(q) / Number(b) : null; this.reserves.set(r.mint, e);
      if (now - e.savedAt >= 10_000 || drop > 1) { e.savedAt = now; await this.db.query('insert into pool_reserves (pool, ts, base_raw, quote_raw) values ($1,$2,$3,$4) on conflict do nothing', [r.address, now, vals[i * 2]?.toString() ?? null, q.toString()]); }
      if (drop > 20) this.events.emit('critical', 'LIQUIDITY_WITHDRAWAL', `${this.u.get(r.mint)?.meta.symbol}: ${fmt(drop)}% of the pool's liquidity was taken out within seconds (read on-chain)`, r.mint, { pool: r.address });
    }
  }

  private async manageMint(mint: string, ps: Pos[], interval: number) {
    const now = Date.now(); const s = this.settings(); const t = this.u.get(mint); const f = t?.frames.at(-1) ?? null; const spot = f?.priceSol ?? null;
    let q = this.quotes.get(mint) ?? null; const res = this.reserves.get(mint); const reserveDrop = res && res.peak > 0 ? (1 - res.last / res.peak) * 100 : null;
    const moved = q?.spot && spot ? Math.abs(spot / q.spot - 1) > 0.04 : false;
    // The chain shows a falling price before any indexer does. The value itself still comes from a real sell quote.
    const falling = q?.chain && res?.price && res.at > q.at ? 1 - res.price / q.chain > 0.04 : false;
    if (!q || now - q.at > interval || (falling && now - q.at > 3000) || (now - q.at > 6000 && (moved || q.noRoute)) || ((reserveDrop ?? 0) > 8 && res!.at > q.at)) {
      const size = ps.reduce((a, p) => (p.held > a ? p.held : a), 0n);
      try {
        const r = await this.io.quote(mint, SOL_MINT, size, s.slippageToleranceBps, PRIORITY.mark);
        q = { at: Date.now(), spot, chain: res?.price ?? null, noRoute: r === null, curve: r ? fitCurve([{ inRaw: Number(size), out: Number(r.outRaw), impact: r.impact }]) : null }; this.quotes.set(mint, q);
      } catch (e) {
        this.events.emit('warn', 'MARK_FAILED', `Could not price ${ps[0]!.symbol}: ${errMsg(e)}`, mint);
        if (!q || now - q.at > 180_000) return; // keep the last mark; do not invent one
      }
    }
    if (!q) return;
    if (t && !t.analysing && now - t.deepAt > 240_000) { t.deepAt = now; void this.intel.analyse(t).catch((e: unknown) => { log.warn({ err: errMsg(e) }, 'security refresh failed'); }); }
    for (const p of ps) await this.managePosition(p, q, t, reserveDrop);
  }

  /**
   * Tournament accounts model their fill on a real quote taken after the decision and the latency, exactly when the main account
   * would have been filled. A curve cached before the decision must never be used: it could predate a liquidity withdrawal.
   */
  private async postDecisionCurve(mint: string, size: bigint, s: Readonly<Settings>): Promise<Curve | null> {
    const c = this.exitQuotes.get(mint); if (c?.round === this.round) return c.curve;
    await (this.io.sleep ?? sleep)(s.latencyMs); const r = await this.io.quote(mint, SOL_MINT, size, s.slippageToleranceBps, PRIORITY.exit);
    const curve = r ? fitCurve([{ inRaw: Number(size), out: Number(r.outRaw), impact: r.impact }]) : null; this.exitQuotes.set(mint, { round: this.round, curve });
    this.quotes.set(mint, { at: Date.now(), spot: this.u.get(mint)?.frames.at(-1)?.priceSol ?? null, chain: this.reserves.get(mint)?.price ?? null, noRoute: r === null, curve }); // a retry must start from what the pool pays now
    return curve;
  }

  private modelled(mint: string, c: Curve, raw: bigint): Quote { const out = BigInt(Math.floor(curveOut(c, Number(raw)))); return { inputMint: mint, outputMint: SOL_MINT, inRaw: raw, outRaw: out, minOutRaw: out, impact: 1 - 1 / (1 + c.b * Number(raw)), route: [{ pool: 'modelled from the latest real quote', dex: 'model' }], at: Date.now(), indicative: true }; }

  private async managePosition(p: Pos, q: { at: number; curve: Curve | null; noRoute: boolean }, t: TokenState | null, reserveDrop: number | null) {
    const s = this.settings(); const now = Date.now(); const h = t?.frames ?? []; const f = h.at(-1) ?? null; const main = p.accountId === MAIN; this.agents.did(p.state === 'RUNNER_ACTIVE' ? 'runner' : 'recovery');
    const net = (raw: bigint) => bpsCut(BigInt(Math.floor(curveOut(q.curve!, Number(raw)))), s.extraSlippageBps) - txFee(s);
    const full = q.noRoute || !q.curve ? null : net(p.held);
    const liqDrop = withdrawnPct(h, p.openedAt - 120_000);
    const vol = volatility5m(h, now); const sec = t?.security ?? null; const exitSc = t?.exit?.score ?? null;
    const hard: HardExitInput = { verdict: sec?.verdict ?? null, rejectionReason: sec?.rejectionReason ?? null, liquidityDropPct: Math.max(liqDrop ?? 0, reserveDrop ?? 0), liquidityCollapsePct: s.liquidityCollapsePct, noRouteMs: full === null ? now - (p.noRouteSince ?? now) : null, creatorDump: this.intel.creatorDump(p.mint) };

    if (full === null) {
      await this.engine.mark(p, null, 'no sell route', { at: q.at, liquidityUsd: f?.liquidityUsd });
      if (hard.noRouteMs! > 600_000) {
        if (await this.engine.writeOff(p.id, `No sell route for ${fmt(hard.noRouteMs! / 60_000, 0)} minutes`)) this.closed(p, 'Rug: position written off', 'critical', main);
        return;
      }
    }
    if (p.state === 'RUNNER_ACTIVE') {
      const value = full === null ? 0 : Number(full); const prof = RUNNER_PROFILES[p.runnerProfile]; const age = t ? this.u.ageMs(t) : null;
      const d = decideRunner({ profile: p.runnerProfile, trailScale: s.runnerTrailScale, value, peak: Math.max(Number(p.runnerPeak ?? 0n), value), volatility5mPct: vol, change5m: f?.change5m ?? null, buySell: f ? buySellRatio(f) : null, volumeAccel: f ? volumeAcceleration(f, age) : null, liquidityGrowth15m: growthPct(h, 'liquidityUsd', now, 900_000), exitability: exitSc, support: supportLevel(h, now, prof.supportMinutes), price: f?.priceUsd ?? null, reduceStage: p.reduceStage, ageHours: (now - (p.runnerStartedAt ?? now)) / 3_600_000, maxHours: s.maxRunnerHours, hard });
      if (full !== null) await this.engine.mark(p, full, main ? 'jupiter quote' : 'modelled from quote', { at: q.at, liquidityUsd: f?.liquidityUsd, trailPct: d.trailPct });
      if (main) this.agents.state('runner', 'Monitoring position', `${p.symbol}: ${d.reason}`);
      if (d.action !== 'HOLD') await this.sell(p, q.curve, d.action === 'EXIT' ? p.held : BigInt(Math.ceil(Number(p.held) * d.fraction)), d.action === 'EXIT' ? 'exit' : 'reduce', d.reason, d.rug, hardExit(hard) !== null);
      return;
    }
    if (full !== null) await this.engine.mark(p, full, main ? 'jupiter quote' : 'modelled from quote', { at: q.at, liquidityUsd: f?.liquidityUsd });
    const x = hardExit(hard); if (x) { await this.sell(p, q.curve, p.held, 'exit', x.reason, x.rug, true); return; }
    if (full === null) return;
    const mult = Number(full + p.recovered) / Number(p.cost); const held = (now - p.openedAt) / 60_000;
    if ((1 - mult) * 100 >= s.stopLossPct) { await this.sell(p, q.curve, p.held, 'exit', `Stop loss: exit value is ${fmt((1 - mult) * 100, 1)}% below cost`, false); return; }
    const winAt = trialRules(p.accountId)?.smallWinPct ?? s.smallWinPct;
    if (takeAll(p.recoveryPolicy, mult, winAt)) { await this.sell(p, q.curve, p.held, 'exit', `Small win: a full sale pays ${fmt((mult - 1) * 100, 1)}% more than the cost`, false); return; }
    const below = restStop(p.recoveryPolicy, { cost: Number(p.cost), recovered: Number(p.recovered), heldShare: Number(p.held) / Number(p.initialRaw), netFullExit: Number(full) });
    if (below !== null) { await this.sell(p, q.curve, p.held, 'exit', `Profit protection: after the first sale, the rest fell ${fmt(below, 1)}% below what was paid`, false); return; }
    if (held >= s.maxHoldMinutes) { await this.sell(p, q.curve, p.held, 'exit', `No capital recovery within ${s.maxHoldMinutes} minutes`, false); return; }
    const plan = planRecovery({ costLamports: p.cost, recoveredLamports: p.recovered, netFullExitLamports: full, stages: recoveryStages(p.recoveryPolicy, { volatility5mPct: vol, exitability: exitSc, verdict: sec?.verdict ?? null }, winAt) });
    if (main) this.agents.state('recovery', 'Monitoring position', `${p.symbol}: ${plan.reason}`);
    if (plan.action !== 'SELL') return;
    // One percent headroom so ordinary price movement during latency does not leave the recovery short.
    const target = plan.targetLamports + plan.targetLamports / 100n;
    const quoter: SellQuoter = async (raw) => { const r = main ? await this.io.quote(p.mint, SOL_MINT, raw, s.slippageToleranceBps, PRIORITY.exit) : this.modelled(p.mint, q.curve!, raw); return r && { net: bpsCut(r.outRaw, s.extraSlippageBps) - txFee(s), impact: r.impact }; };
    const sized = await sizeRecoverySale(p.held, target, full, quoter);
    if (!sized.feasible) { if (main) this.agents.report('recovery', { state: 'Waiting for data', task: `Recover capital from ${p.symbol}`, mint: p.mint, conclusion: `Not possible now: ${sized.explanation}`, confidence: 0.9, refs: [`position:${p.id}`] }); return; }
    await this.sell(p, q.curve, sized.raw, 'recovery', `${plan.reason}. ${sized.explanation}`, false);
  }

  private async sell(p: Pos, curve: Curve | null, raw: bigint, purpose: SellPurpose, reason: string, rug: boolean, urgent = false) {
    const wait = this.retry.get(p.id); if (wait && Date.now() < wait.at && !(curve && (this.quotes.get(p.mint)?.at ?? 0) > wait.failedAt)) return;
    const s = this.settings(); const main = p.accountId === MAIN; const i = await this.engine.beginSell(p.id, raw, purpose, reason); if (!i) return;
    const ask = async (after = false): Promise<Quote | null> => { try { if (main) return await this.io.quote(p.mint, SOL_MINT, i.raw, s.slippageToleranceBps, PRIORITY.exit); const c = after ? await this.postDecisionCurve(p.mint, i.raw, s) : curve; return c ? this.modelled(p.mint, c, i.raw) : null; } catch (e) { log.warn({ err: errMsg(e) }, 'sell quote failed'); return null; } };
    const decision = await ask(); if (main && decision) await (this.io.sleep ?? sleep)(s.latencyMs); const exec = decision ? await ask(true) : null;
    const r = await this.engine.settleSell(i, decision, exec, reason, rug, urgent);
    if (!r.ok) {
      // Without a buyer, asking every 1.5 s only burns the quote budget that other exits need.
      const now = Date.now(); const quiet = now - (wait?.saidAt ?? 0) < 60_000; this.retry.set(p.id, { failedAt: now, at: now + (r.failure === 'NO_ROUTE' ? 10_000 : 1500), saidAt: quiet ? wait!.saidAt : now });
      if (main && !quiet) { this.events.emit('warn', 'SELL_FAILED', `${p.symbol}: ${purpose} failed (${r.failure})`, p.mint, { position: p.id }); this.agents.report(purpose === 'recovery' ? 'recovery' : 'runner', { state: 'Error', task: `${purpose} ${p.symbol}`, mint: p.mint, conclusion: `Sale failed: ${r.failure}`, refs: [`position:${p.id}`] }); }
      return;
    }
    this.retry.delete(p.id);
    if (main) this.agents.report(purpose === 'recovery' ? 'recovery' : 'runner', { state: 'Monitoring position', task: `${purpose} ${p.symbol}`, mint: p.mint, decision: purpose.toUpperCase(), confidence: 1, conclusion: `Received ${toSol(r.net).toFixed(4)} SOL net. ${reason}`, refs: [`position:${p.id}`, `order:${i.orderId}`] });
    if (r.state === 'RUNNER_ACTIVE' && purpose === 'recovery' && main) this.events.emit('info', 'CAPITAL_RECOVERED', `${p.symbol}: original capital recovered, runner active`, p.mint, { position: p.id, symbol: p.symbol }, 0);
    if (r.state === 'RECOVERY_PARTIAL' && purpose === 'recovery' && main) this.events.emit('info', 'PART_SOLD', `${p.symbol}: part sold, ${toSol(r.net).toFixed(4)} SOL of the cost is back`, p.mint, { position: p.id, symbol: p.symbol, sol: toSol(r.net) }, 0);
    if (r.state === 'CLOSED' || r.state === 'RUG_EXIT') this.closed(p, reason, rug ? 'critical' : 'info', main);
  }
  private closed(p: Pos, reason: string, level: 'info' | 'critical', main: boolean) { this.retry.delete(p.id); if (COLLAPSE.test(reason)) void this.intel.rememberRug(p.mint, p.creator, reason).catch((e: unknown) => { log.warn({ err: errMsg(e) }, 'rug memory failed'); }); if (main) void this.engine.get(p.id).then((x) => { this.events.emit(level, 'TRADE_CLOSED', `${p.symbol} closed with ${x ? toSol(x.realized).toFixed(4) : '?'} SOL realized: ${reason}`, p.mint, { position: p.id, symbol: p.symbol, reason, pnl: x && toSol(x.realized), pct: x && x.cost > 0n ? Number(x.realized) / Number(x.cost) * 100 : null }, 0); }); }

  /** Manual exit from the dashboard: same path, same realism. */
  async closeManually(id: number): Promise<boolean> { const p = await this.engine.get(id); if (!p || p.accountId !== MAIN) return false; await this.sell(p, this.quotes.get(p.mint)?.curve ?? null, p.held, 'exit', 'Closed manually by the user', false); return true; }
}
export { isRecovered, toLamports };
