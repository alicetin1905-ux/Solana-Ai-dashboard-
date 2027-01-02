import type { Frame, PositionDto, RunnerProfileId, SecurityReport, StrategyId } from '../../../shared/types.ts';
import type { Settings } from '../config/settings.ts';
import { clamp, LAMPORTS, mean, median } from '../core/util.ts';
import { type Curve, curveIn, curveOut, exitScore, LADDER_SIZES } from '../engines/exitModel.ts';
import { buySellRatio, classifyLifecycle, growthPct, volatility5m, volumeAcceleration, withdrawnPct } from '../engines/market.ts';
import { evaluateRisk } from '../engines/risk.ts';
import { planRecovery, recoveryStages, restStop, takeAll } from '../execution/recovery.ts';
import { decideRunner, hardExit, type HardExitInput, RUNNER_PROFILES } from '../execution/runner.ts';
import { evaluateAll, strategyEnabled } from '../strategies/index.ts';

export interface Series { mint: string; symbol: string; dex: string | null; creator: string | null; createdAt: number | null; poolCreatedAt: number | null; frames: Frame[]; security: SecurityReport[] }
export interface BacktestConfig {
  settings: Settings; strategy: StrategyId | 'all'; recovery: Settings['recoveryPolicy']; runner: RunnerProfileId; solUsd: number;
  /** recorded: every gate uses reports as they were known then. price_only: candles without security or liquidity history. */
  mode: 'recorded' | 'price_only';
  /** Constant assumed pool depth for price_only mode. Shown with the results. */
  assumedLiquidityUsd: number; poolFeePct: number;
}
export interface BtTrade { mint: string; symbol: string; strategy: StrategyId; openedAt: number; closedAt: number; cost: number; proceeds: number; recovered: boolean; recoveredAt: number | null; runnerProceeds: number; pnl: number; peakMultiple: number; multiple: number; reason: string; rug: boolean; fees: number; slippage: number; lifecycle: string; dataEnded: boolean }
export interface Metrics { trades: number; initial: number; final: number; returnPct: number; pnlSol: number; pnlUsd: number; winRate: number | null; winRateLow: number | null; winRateHigh: number | null; profitFactor: number | null; avg: number | null; median: number | null; best: number | null; worst: number | null; maxDrawdownPct: number; maxConsecutiveLosses: number; rugLosses: number; fees: number; slippage: number; recoveryRate: number | null; runnerContribution: number; avgRunnerMs: number | null; avgHoldMs: number | null }
export interface BacktestResult { metrics: Metrics; splits: { name: string; from: number; to: number; metrics: Metrics }[]; byStrategy: Record<string, Metrics>; byLifecycle: Record<string, Metrics>; equity: { ts: number; equity: number }[]; trades: BtTrade[]; tokens: number; frames: number; signals: number; rejected: number; rejectedBy: Record<string, number>; missed: { mint: string; symbol: string; at: number; code: string; maxMultipleAfter: number }[]; warnings: string[] }

/** Constant-product pool in SOL per token unit, built from the frame's own price and depth. */
function pool(f: Frame, liq: number, solUsd: number, feePct: number): Curve | null {
  if (!f.priceUsd || liq <= 0) return null;
  const p = f.priceUsd / solUsd; const x = liq / 2 / solUsd; const fee = 1 - feePct / 100;
  return { a: p * fee, b: (p * fee) / x };
}
const buyTokens = (f: Frame, liq: number, solUsd: number, feePct: number, sol: number) => { const p = f.priceUsd! / solUsd; const x = liq / 2 / solUsd; const dx = sol * (1 - feePct / 100); return (x / p) * (dx / (x + dx)); };

interface Open { s: Series; strategy: StrategyId; openedAt: number; cost: number; tokens: number; held: number; proceeds: number; recovered: number; state: 'open' | 'runner'; peak: number; peakMultiple: number; stage: number; recoveredAt: number | null; runnerProceeds: number; fees: number; slippage: number; lifecycle: string; noRouteSince: number | null }
interface Pending { kind: 'buy' | 'sell'; dueAt: number; open?: Open; sig?: { strategy: StrategyId; lifecycle: string }; raw?: number; purpose?: 'recovery' | 'reduce' | 'exit'; reason: string; rug?: boolean; ref: number }

/**
 * Event-driven replay over all tokens in one chronological stream, calling the same strategy, risk, recovery and runner functions
 * as the live system. Look-ahead is prevented by construction: a decision sees frames up to its own timestamp, and is filled at the
 * token's NEXT frame, at that frame's price and depth.
 */
export async function runBacktest(series: Series[], cfg: BacktestConfig, onYield?: () => Promise<void>): Promise<BacktestResult> {
  const s: Settings = { ...cfg.settings, recoveryPolicy: cfg.recovery, runnerProfile: cfg.runner }; const priceOnly = cfg.mode === 'price_only';
  const fee = s.baseFeeSol + s.priorityFeeSol; const hc = 1 - s.extraSlippageBps / 10_000; const tol = 1 - s.slippageToleranceBps / 10_000;
  const stream = series.flatMap((x, si) => x.frames.map((f, fi) => ({ ts: f.ts, si, fi }))).sort((a, b) => a.ts - b.ts || a.si - b.si);
  let cash = s.initialBalanceSol; let peakEq = cash; let maxDd = 0; let signals = 0; let rejected = 0;
  const open = new Map<number, Open>(); const pend = new Map<number, Pending>(); const trades: BtTrade[] = []; const equity: { ts: number; equity: number }[] = []; const marks = new Map<number, number>(); const lastClosed = new Map<number, number>(); const rejBy: Record<string, number> = {}; const missed = new Map<number, { at: number; price: number; code: string }>(); const realized: { ts: number; pnl: number }[] = [];
  const depth = (f: Frame) => (priceOnly ? cfg.assumedLiquidityUsd : f.liquidityUsd ?? 0);
  const close = (si: number, o: Open, ts: number, reason: string, rug: boolean, ended = false) => { const pnl = o.proceeds - o.cost; trades.push({ mint: o.s.mint, symbol: o.s.symbol, strategy: o.strategy, openedAt: o.openedAt, closedAt: ts, cost: o.cost, proceeds: o.proceeds, recovered: o.recoveredAt !== null, recoveredAt: o.recoveredAt, runnerProceeds: o.runnerProceeds, pnl, peakMultiple: o.peakMultiple, multiple: o.proceeds / o.cost, reason, rug, fees: o.fees, slippage: o.slippage, lifecycle: o.lifecycle, dataEnded: ended }); realized.push({ ts, pnl }); open.delete(si); marks.delete(si); pend.delete(si); lastClosed.set(si, ts); };

  for (const [n, ev] of stream.entries()) {
    if (onYield && n % 400 === 399) await onYield();
    const x = series[ev.si]!; const f = x.frames[ev.fi]!; const now = f.ts; const liq = depth(f); const c = pool(f, liq, cfg.solUsd, cfg.poolFeePct);

    // 1. settle an order decided on an earlier frame
    const pd = pend.get(ev.si);
    if (pd && now >= pd.dueAt) {
      pend.delete(ev.si);
      if (pd.kind === 'buy') {
        cash -= fee;
        const got = c ? buyTokens(f, liq, cfg.solUsd, cfg.poolFeePct, s.entrySizeSol) * hc : 0;
        if (got > 0 && got >= pd.ref * tol && cash >= s.entrySizeSol + s.ataRentSol) {
          cash -= s.entrySizeSol + s.ataRentSol; const cost = s.entrySizeSol + s.ataRentSol + fee;
          open.set(ev.si, { s: x, strategy: pd.sig!.strategy, openedAt: now, cost, tokens: got, held: got, proceeds: 0, recovered: 0, state: 'open', peak: 0, peakMultiple: 0, stage: 0, recoveredAt: null, runnerProceeds: 0, fees: fee + s.ataRentSol, slippage: Math.max(0, s.entrySizeSol * (1 - got * (f.priceUsd! / cfg.solUsd) / s.entrySizeSol)), lifecycle: pd.sig!.lifecycle, noRouteSince: null });
        } else rejBy.FAILED_FILL = (rejBy.FAILED_FILL ?? 0) + 1;
      } else if (pd.open && open.get(ev.si) === pd.open) {
        const o = pd.open; const q = Math.min(pd.raw!, o.held); const out = c ? curveOut(c, q) * hc : 0; cash -= fee; o.fees += fee;
        const urgent = pd.rug || pd.reason.startsWith('Security');
        if (out > fee && out >= pd.ref * (urgent ? 0.7 : tol)) {
          cash += out; const net = out - fee; o.proceeds += net; o.held -= q; o.slippage += Math.max(0, q * (f.priceUsd! / cfg.solUsd) - out); if (o.state === 'runner') o.runnerProceeds += net; o.recovered = clamp(o.proceeds, 0, o.cost);
          if (pd.purpose === 'recovery' && o.recovered >= o.cost * 0.995) { o.state = 'runner'; o.recoveredAt = now; o.peak = 0; } if (pd.purpose === 'reduce') { o.stage++; o.peak *= o.held / (o.held + q); }
          if (o.held <= o.tokens * 1e-9) close(ev.si, o, now, pd.reason, pd.rug ?? false);
        } else o.proceeds -= fee;
      }
    }

    // 2. manage the open position
    const h = x.frames.slice(Math.max(0, ev.fi - 240), ev.fi + 1); const o = open.get(ev.si); const sec = lastReport(x.security, now); const age = x.createdAt === null ? x.poolCreatedAt === null ? null : now - x.poolCreatedAt : now - x.createdAt;
    if (o) {
      const full = c ? curveOut(c, o.held) * hc - fee : 0; marks.set(ev.si, Math.max(0, full)); o.peakMultiple = Math.max(o.peakMultiple, (Math.max(0, full) + o.proceeds) / o.cost); o.noRouteSince = c ? null : o.noRouteSince ?? now;
      const hard: HardExitInput = { verdict: priceOnly ? null : sec?.verdict ?? null, rejectionReason: sec?.rejectionReason ?? null, liquidityDropPct: priceOnly ? null : withdrawnPct(h, o.openedAt), liquidityCollapsePct: s.liquidityCollapsePct, noRouteMs: o.noRouteSince === null ? null : now - o.noRouteSince, creatorDump: null };
      const order = (raw: number, purpose: Pending['purpose'], reason: string, rug = false) => { if (!pend.has(ev.si)) pend.set(ev.si, { kind: 'sell', dueAt: now + s.latencyMs, open: o, raw, purpose, reason, rug, ref: c ? curveOut(c, raw) : 0 }); };
      const hx = hardExit(hard);
      if (!c && o.noRouteSince !== null && now - o.noRouteSince > 600_000) close(ev.si, o, now, 'No liquidity left: written off', true);
      else if (o.state === 'runner') {
        o.peak = Math.max(o.peak, full); const sup = h.filter((k) => k.ts >= now - RUNNER_PROFILES[s.runnerProfile].supportMinutes * 60_000 && k.ts <= now - 60_000 && k.priceUsd !== null).map((k) => k.priceUsd!);
        const d = decideRunner({ profile: s.runnerProfile, trailScale: s.runnerTrailScale, value: full, peak: o.peak, volatility5mPct: volatility5m(h, now), change5m: f.change5m, buySell: buySellRatio(f), volumeAccel: volumeAcceleration(f, age), liquidityGrowth15m: growthPct(h, 'liquidityUsd', now, 900_000), exitability: null, support: sup.length >= 4 ? Math.min(...sup) : null, price: f.priceUsd, reduceStage: o.stage, ageHours: (now - (o.recoveredAt ?? now)) / 3_600_000, maxHours: s.maxRunnerHours, hard });
        if (d.action !== 'HOLD') order(d.action === 'EXIT' ? o.held : o.held * d.fraction, d.action === 'EXIT' ? 'exit' : 'reduce', d.reason, d.rug);
      } else if (hx) order(o.held, 'exit', hx.reason, hx.rug);
      else if ((1 - (full + o.recovered) / o.cost) * 100 >= s.stopLossPct) order(o.held, 'exit', 'Stop loss');
      else if (takeAll(s.recoveryPolicy, (full + o.recovered) / o.cost, s.smallWinPct)) order(o.held, 'exit', 'Small win');
      else if (restStop(s.recoveryPolicy, { cost: o.cost, recovered: o.recovered, heldShare: o.held / o.tokens, netFullExit: full }) !== null) order(o.held, 'exit', 'Profit protection');
      else if (now - o.openedAt >= s.maxHoldMinutes * 60_000) order(o.held, 'exit', 'Maximum hold without recovery');
      else if (c) {
        const L = (v: number) => BigInt(Math.round(v * LAMPORTS)); const plan = planRecovery({ costLamports: L(o.cost), recoveredLamports: L(o.recovered), netFullExitLamports: L(Math.max(0, full)), stages: recoveryStages(s.recoveryPolicy, { volatility5mPct: volatility5m(h, now), exitability: null, verdict: sec?.verdict ?? null }, s.smallWinPct) });
        if (plan.action === 'SELL') { const q = curveIn(c, (Number(plan.targetLamports) / LAMPORTS * 1.01 + fee) / hc); if (q !== null && q < o.held) order(q, 'recovery', plan.reason); }
      }
    } else if (!pend.has(ev.si) && ev.fi >= 3 && f.priceUsd) {
      // 3. look for an entry
      const life = classifyLifecycle({ frame: f, history: h, dex: x.dex, createdAt: x.createdAt, poolCreatedAt: x.poolCreatedAt, now });
      const sigs = evaluateAll({ now, frame: f, history: h, ageMs: age, poolAgeMs: x.poolCreatedAt === null ? null : now - x.poolCreatedAt, lifecycle: life, security: sec, creator: null, exit: null, smart: { independentBuyers: 0, avgScore: null, insiderLinked: 0 }, priceOnly }, s);
      const sig = sigs.filter((k) => k.triggered && (cfg.strategy === 'all' ? strategyEnabled(s, k.strategy) : k.strategy === cfg.strategy)).sort((a, b) => b.score - a.score)[0];
      if (sig && c) {
        signals++; const tok = buyTokens(f, liq, cfg.solUsd, cfg.poolFeePct, s.entrySizeSol); const rt = (1 - curveOut(c, tok) / s.entrySizeSol) * 100; const spot = f.priceUsd / cfg.solUsd;
        const ladder = LADDER_SIZES.map((z) => ({ sizeSol: z, tokensRaw: '0', outSol: curveOut(c, z / spot), impactPct: null, lossPct: (1 - curveOut(c, z / spot) / z) * 100, basis: 'interpolated' as const }));
        const ex = exitScore({ ladder, roundTripLossPct: rt, sellRoute: true, liquidityUsd: liq, liquidityChange30mPct: growthPct(h, 'liquidityUsd', now, 1_800_000), lpLockedPct: 100, quoteAgeMs: 0 });
        const eq = cash + [...marks.values()].reduce((a, v) => a + v, 0); const risk = evaluateRisk({ now, settings: s, strategy: sig.strategy, signal: sig, security: sec, frame: priceOnly ? { ...f, liquidityUsd: liq } : f, ageMs: age, sizeSol: s.entrySizeSol, exit: { mint: x.mint, ts: now, score: ex.score, roundTripLossPct: rt, sellRouteAvailable: true, ladder, notes: ex.notes }, account: { availableSol: cash, equitySol: eq, atRiskSol: [...open.values()].reduce((a, k) => a + Math.max(0, k.cost - k.recovered), 0), openPositions: open.size + pend.size, realized24hSol: realized.filter((r) => r.ts > now - 86_400_000).reduce((a, r) => a + r.pnl, 0), drawdownPct: peakEq > 0 ? (1 - eq / peakEq) * 100 : 0, sameCreatorOpen: x.creator ? [...open.values()].filter((k) => k.s.creator === x.creator).length : 0, alreadyHolding: false, lastClosedAt: lastClosed.get(ev.si) ?? null }, system: { degradedCritical: [], killSwitch: false } });
        // Snapshots are sparser than live data, so report age is allowed up to 15 minutes; security gates do not exist in price_only mode.
        const failed = risk.gates.filter((g) => !g.pass && !(priceOnly && g.stage === 'security') && !(priceOnly && g.code === 'VOLUME' && f.vol5m === null) && !(g.code === 'SECURITY_FRESH' && sec && now - sec.ts < 900_000));
        if (!failed.length) pend.set(ev.si, { kind: 'buy', dueAt: now + s.latencyMs, sig: { strategy: sig.strategy, lifecycle: life }, reason: sig.summary, ref: tok });
        else { rejected++; const code = failed[0]!.code; rejBy[code] = (rejBy[code] ?? 0) + 1; if (!missed.has(ev.si)) missed.set(ev.si, { at: now, price: f.priceUsd, code }); }
      }
    }
    const eq = cash + [...marks.values()].reduce((a, v) => a + v, 0); peakEq = Math.max(peakEq, eq); maxDd = Math.max(maxDd, (1 - eq / peakEq) * 100);
    if (!equity.length || now - equity.at(-1)!.ts > 60_000) equity.push({ ts: now, equity: eq });
  }
  // 4. data ended while holding: value at the last observed frame through the same exit model, zero if the pool was gone
  let ended = 0;
  for (const [si, o] of open) { const v = marks.get(si) ?? 0; const last = o.s.frames.at(-1)!; cash += v; o.proceeds += v; if (o.state === 'runner') o.runnerProceeds += v; ended++; const gone = !priceOnly && (last.liquidityUsd ?? 0) < 1000; close(si, o, last.ts, gone ? 'Pool drained when observation ended' : 'Observation ended while holding: valued at the last frame', gone, true); }
  if (stream.length) equity.push({ ts: stream.at(-1)!.ts, equity: cash });

  const t0 = stream[0]?.ts ?? 0; const t1 = stream.at(-1)?.ts ?? 0; const cut = (p: number) => t0 + (t1 - t0) * p; const met = (ts: BtTrade[]) => computeMetrics(ts, s.initialBalanceSol, cfg.solUsd);
  const group = (k: 'strategy' | 'lifecycle') => Object.fromEntries([...new Set(trades.map((t) => t[k]))].map((v) => [v, met(trades.filter((t) => t[k] === v))]));
  const m = met(trades); m.final = cash; m.pnlSol = cash - s.initialBalanceSol; m.pnlUsd = m.pnlSol * cfg.solUsd; m.returnPct = (cash / s.initialBalanceSol - 1) * 100; m.maxDrawdownPct = maxDd;
  const warnings = [
    ...(trades.length < 30 ? [`Only ${trades.length} trades: far too few to conclude anything about profitability.`] : []), ...(t1 - t0 < 7 * 86_400_000 ? [`Covers ${((t1 - t0) / 3_600_000).toFixed(1)} hours: one market regime at most.`] : []),
    ...(ended ? [`${ended} position(s) were still open when the data ended and are valued at the last frame.`] : []), 'Fills use a constant-product model of the recorded pool depth, not historical quotes.',
    ...(priceOnly ? ['Price-only data: security, holder, wallet and liquidity gates were NOT applied, so rug risk is understated.', `Pool depth is assumed constant at $${cfg.assumedLiquidityUsd.toLocaleString('en-US')}.`] : ['Creator, smart-money and live exit-quote inputs are not replayed; conditions that need them do not pass.']),
  ];
  return { metrics: m, splits: [['Training', 0, 0.5], ['Validation', 0.5, 0.75], ['Out-of-sample', 0.75, 1.0001]].map(([name, a, b]) => ({ name: name as string, from: cut(a as number), to: cut(Math.min(1, b as number)), metrics: met(trades.filter((t) => t.openedAt >= cut(a as number) && t.openedAt < cut(b as number))) })), byStrategy: group('strategy'), byLifecycle: group('lifecycle'), equity: thin(equity, 600), trades, tokens: series.length, frames: stream.length, signals, rejected, rejectedBy: rejBy,
    missed: [...missed].map(([si, k]) => ({ mint: series[si]!.mint, symbol: series[si]!.symbol, at: k.at, code: k.code, maxMultipleAfter: Math.max(...series[si]!.frames.filter((q) => q.ts >= k.at && q.priceUsd).map((q) => q.priceUsd! / k.price)) })).sort((a, b) => b.maxMultipleAfter - a.maxMultipleAfter).slice(0, 30), warnings };
}
/** Latest report that already existed at `ts`. */
export function lastReport(r: SecurityReport[], ts: number): SecurityReport | null { let out: SecurityReport | null = null; for (const x of r) { if (x.ts > ts) break; out = x; } return out; }
const thin = <T>(xs: T[], n: number) => (xs.length <= n ? xs : xs.filter((_, i) => i % Math.ceil(xs.length / n) === 0 || i === xs.length - 1));

export function wilson(k: number, n: number, z = 1.96): [number, number] | null { if (!n) return null; const p = k / n; const d = 1 + z * z / n; const c = (p + z * z / (2 * n)) / d; const w = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d; return [Math.max(0, c - w), Math.min(1, c + w)]; }
export function computeMetrics(ts: Pick<BtTrade, 'pnl' | 'openedAt' | 'closedAt' | 'rug' | 'fees' | 'slippage' | 'recovered' | 'recoveredAt' | 'runnerProceeds'>[], initial: number, solUsd: number): Metrics {
  const xs = [...ts].sort((a, b) => a.closedAt - b.closedAt); const p = xs.map((t) => t.pnl); const w = p.filter((v) => v > 0); const l = p.filter((v) => v <= 0); const sum = p.reduce((a, v) => a + v, 0); const loss = -l.reduce((a, v) => a + v, 0);
  let eq = initial; let pk = initial; let dd = 0; let run = 0; let maxRun = 0; for (const v of p) { eq += v; pk = Math.max(pk, eq); dd = Math.max(dd, (1 - eq / pk) * 100); run = v <= 0 ? run + 1 : 0; maxRun = Math.max(maxRun, run); }
  const ci = wilson(w.length, p.length); const rec = xs.filter((t) => t.recoveredAt !== null);
  return { trades: p.length, initial, final: initial + sum, returnPct: sum / initial * 100, pnlSol: sum, pnlUsd: sum * solUsd, winRate: p.length ? w.length / p.length : null, winRateLow: ci?.[0] ?? null, winRateHigh: ci?.[1] ?? null, profitFactor: loss > 0 ? w.reduce((a, v) => a + v, 0) / loss : null, avg: p.length ? mean(p) : null, median: p.length ? median(p) : null, best: p.length ? Math.max(...p) : null, worst: p.length ? Math.min(...p) : null, maxDrawdownPct: dd, maxConsecutiveLosses: maxRun, rugLosses: xs.filter((t) => t.rug).length, fees: xs.reduce((a, t) => a + t.fees, 0), slippage: xs.reduce((a, t) => a + t.slippage, 0), recoveryRate: p.length ? rec.length / p.length : null, runnerContribution: xs.reduce((a, t) => a + t.runnerProceeds, 0), avgRunnerMs: rec.length ? mean(rec.map((t) => t.closedAt - t.recoveredAt!)) : null, avgHoldMs: p.length ? mean(xs.map((t) => t.closedAt - t.openedAt)) : null };
}
export type { PositionDto };
