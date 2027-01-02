import type { Exitability, Frame, SecurityReport, StrategyId, StrategySignal } from '../../../shared/types.ts';
import type { Settings } from '../config/settings.ts';
import { fmt } from '../core/util.ts';

/** Extra entry rules that only tournament accounts can have. They can refuse a trade, never allow one. */
export interface TrialRules { minAlpha?: number; lossPause?: boolean; /** instead of the setting with the same name */ minLiquidityUsd?: number; smallWinPct?: number }
const HOUR = 3_600_000;
/** Two stop losses or rugs in a row within an hour stop buying for an hour after the second. Newest trade first. */
export const lossPauseUntil = (last: { closed_at: number; loss: boolean }[]): number | null => (last.length === 2 && last.every((x) => x.loss) && last[0]!.closed_at - last[1]!.closed_at <= HOUR ? last[0]!.closed_at + HOUR : null);

export interface RiskInput {
  rules?: TrialRules; alpha?: number | null;
  now: number; settings: Settings; strategy: StrategyId; signal: StrategySignal; security: SecurityReport | null; exit: Exitability | null; frame: Frame | null; ageMs: number | null;
  sizeSol: number;
  account: { availableSol: number; equitySol: number; atRiskSol: number; openPositions: number; realized24hSol: number; drawdownPct: number; sameCreatorOpen: number; alreadyHolding: boolean; lastClosedAt: number | null; lossPauseUntil?: number | null };
  system: { degradedCritical: string[]; killSwitch: boolean };
}
export interface Gate { code: string; label: string; pass: boolean; detail: string; stage: 'system' | 'security' | 'market' | 'portfolio' | 'strategy' }

/**
 * Deterministic risk gate. Pure function of its inputs: no model, agent or score can change the outcome.
 * Every gate is evaluated (no short-circuit) so a rejection lists all of its reasons.
 */
export function evaluateRisk(i: RiskInput): { approved: boolean; gates: Gate[] } {
  const s = i.settings; const a = i.account; const g: Gate[] = [];
  const add = (stage: Gate['stage'], code: string, label: string, pass: boolean, detail: string) => { g.push({ stage, code, label, pass, detail }); };
  add('system', 'KILL_SWITCH', 'Kill switch off', !i.system.killSwitch, i.system.killSwitch ? 'Kill switch is on' : 'off');
  add('system', 'SOURCES', 'Critical data sources healthy', i.system.degradedCritical.length === 0, i.system.degradedCritical.length ? `Degraded: ${i.system.degradedCritical.join(', ')}` : 'healthy');

  const v = i.security?.verdict ?? null;
  const ageS = i.security ? (i.now - i.security.ts) / 1000 : Infinity;
  add('security', 'SECURITY_VERDICT', 'Security verdict', v === 'PASS' || (v === 'CAUTION' && s.allowCaution), v ? `${v}${i.security!.rejectionReason ? `: ${i.security!.rejectionReason}` : ''}` : 'No security report');
  add('security', 'SECURITY_SCORE', `Security score at least ${s.minSecurityScore}`, (i.security?.score ?? -1) >= s.minSecurityScore, i.security ? `${i.security.score}/100` : 'none');
  add('security', 'SECURITY_FRESH', 'Security report is fresh', ageS <= s.securityTtlSec, Number.isFinite(ageS) ? `${fmt(ageS, 0)} s old` : 'none');
  add('security', 'EXIT_SCORE', `Exitability at least ${s.minExitabilityScore}`, (i.exit?.score ?? -1) >= s.minExitabilityScore, i.exit ? `${i.exit.score}/100` : 'none');
  add('security', 'SELL_ROUTE', 'Sell quote available', i.exit?.sellRouteAvailable === true, i.exit?.sellRouteAvailable === true ? 'yes' : 'no');
  const rt = i.exit?.roundTripLossPct ?? null;
  add('security', 'ROUND_TRIP', `Round-trip loss at most ${s.maxRoundTripLossPct}%`, rt !== null && rt <= s.maxRoundTripLossPct, rt === null ? 'unknown' : `${fmt(rt)}%`);

  const f = i.frame; const dataAge = f ? (i.now - f.ts) / 1000 : Infinity;
  add('market', 'DATA_FRESH', `Market data under ${s.maxDataAgeSec} s old`, dataAge <= s.maxDataAgeSec, Number.isFinite(dataAge) ? `${fmt(dataAge, 0)} s` : 'none');
  const minLiq = i.rules?.minLiquidityUsd ?? s.minLiquidityUsd;
  add('market', 'LIQUIDITY', `Liquidity at least $${fmt(minLiq, 0)}`, (f?.liquidityUsd ?? -1) >= minLiq, f?.liquidityUsd == null ? 'unknown' : `$${fmt(f.liquidityUsd, 0)}`);
  add('market', 'VOLUME', `5m volume at least $${fmt(s.minVolume5mUsd, 0)}`, (f?.vol5m ?? -1) >= s.minVolume5mUsd, f?.vol5m == null ? 'unknown' : `$${fmt(f.vol5m, 0)}`);
  add('market', 'MIN_AGE', `Age at least ${s.minAgeMin} min`, i.ageMs !== null && i.ageMs >= s.minAgeMin * 60_000, i.ageMs === null ? 'unknown' : `${fmt(i.ageMs / 60_000, 0)} min`);
  add('market', 'MAX_AGE', `Age at most ${s.maxAgeHours} h`, i.strategy === 'resurrection' || (i.ageMs !== null && i.ageMs <= s.maxAgeHours * 3_600_000), i.strategy === 'resurrection' ? 'not applied to resurrection' : i.ageMs === null ? 'unknown' : `${fmt(i.ageMs / 3_600_000)} h`);

  add('strategy', 'TRIGGER', 'Strategy trigger confirmed', i.signal.triggered, `${i.signal.score}/100: ${i.signal.summary}`);

  if (i.rules?.minAlpha !== undefined) add('strategy', 'MIN_ALPHA', `Alpha at least ${i.rules.minAlpha}`, (i.alpha ?? -1) >= i.rules.minAlpha, i.alpha == null ? 'none' : `${i.alpha}/100`);
  if (i.rules?.lossPause) { const until = a.lossPauseUntil ?? 0; add('portfolio', 'LOSS_PAUSE', 'No pause after two quick losses', i.now >= until, i.now >= until ? 'no pause' : `${fmt((until - i.now) / 60_000, 0)} min left`); }
  add('portfolio', 'ALREADY_HELD', 'Not held yet', !a.alreadyHolding, a.alreadyHolding ? 'open position exists' : 'no position');
  const cool = a.lastClosedAt === null ? Infinity : (i.now - a.lastClosedAt) / 60_000;
  add('portfolio', 'COOLDOWN', 'Re-entry cooldown passed', cool >= s.reentryCooldownMin, Number.isFinite(cool) ? `closed ${fmt(cool, 0)} min ago` : 'never traded');
  add('portfolio', 'MAX_POSITIONS', `Fewer than ${s.maxOpenPositions} open positions`, a.openPositions < s.maxOpenPositions, String(a.openPositions));
  const exp = a.equitySol > 0 ? (a.atRiskSol + i.sizeSol) / a.equitySol * 100 : Infinity;
  add('portfolio', 'EXPOSURE', `Exposure at most ${s.maxExposurePct}%`, exp <= s.maxExposurePct, `${fmt(exp)}% after entry`);
  add('portfolio', 'DAILY_LOSS', `24h realized loss below ${fmt(s.maxDailyLossSol)} SOL`, a.realized24hSol > -s.maxDailyLossSol, `${fmt(a.realized24hSol, 3)} SOL`);
  add('portfolio', 'DRAWDOWN', `Drawdown below ${s.maxDrawdownPct}%`, a.drawdownPct < s.maxDrawdownPct, `${fmt(a.drawdownPct)}%`);
  add('portfolio', 'CREATOR_EXPOSURE', `At most ${s.maxPerCreator} per creator`, a.sameCreatorOpen < s.maxPerCreator, String(a.sameCreatorOpen));
  const need = i.sizeSol + s.baseFeeSol + s.priorityFeeSol + s.ataRentSol;
  add('portfolio', 'CAPITAL', 'Paper capital available', i.sizeSol > 0 && a.availableSol >= need, `${fmt(a.availableSol, 3)} SOL available, ${fmt(need, 4)} needed`);
  return { approved: g.every((x) => x.pass), gates: g };
}
