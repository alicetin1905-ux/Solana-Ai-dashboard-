import { z } from 'zod';

/** One declarative table drives validation, defaults, the settings panel and the docs. */
type Kind = 'number' | 'boolean' | 'select';
export interface SettingDef {
  key: string; group: string; label: string; help: string; kind: Kind;
  default: number | boolean | string; min?: number; max?: number; step?: number; unit?: string;
  options?: readonly string[];
  /** Risk settings are flagged in the UI and can only ever be changed by a human. */
  risk?: boolean;
}
const n = (key: string, group: string, label: string, def: number, min: number, max: number, unit: string, help: string, risk = false): SettingDef =>
  ({ key, group, label, help, kind: 'number', default: def, min, max, unit, risk });
const b = (key: string, group: string, label: string, def: boolean, help: string, risk = false): SettingDef =>
  ({ key, group, label, help, kind: 'boolean', default: def, risk });
const s = (key: string, group: string, label: string, def: string, options: readonly string[], help: string, risk = false): SettingDef =>
  ({ key, group, label, help, kind: 'select', default: def, options, risk });

export const SETTING_DEFS = [
  b('killSwitch', 'Control', 'Kill switch', false, 'Stops every new entry immediately. Open paper positions keep being monitored and can still exit.', true),
  n('initialBalanceSol', 'Capital', 'Initial paper balance', 20, 1, 1_000_000, 'SOL', 'Starting balance of a paper account. Only applied when an account is created or explicitly reset; changing it never alters a running balance.', true),
  n('entrySizeSol', 'Capital', 'Entry size', 1, 0.01, 1000, 'SOL', 'SOL spent on each new token, before network fees.', true),
  n('maxOpenPositions', 'Risk limits', 'Max open positions', 8, 1, 50, '', 'No new entry is made while this many positions are open.', true),
  n('maxExposurePct', 'Risk limits', 'Max portfolio exposure', 20, 1, 100, '%', 'Un-recovered capital in open positions may not exceed this share of equity.', true),
  n('maxDailyLossSol', 'Risk limits', 'Max daily loss', 5, 0.1, 100_000, 'SOL', 'When realized losses over the last 24 hours reach this amount, new entries stop.', true),
  n('maxDrawdownPct', 'Risk limits', 'Max drawdown', 25, 1, 100, '%', 'When equity is this far below its peak, new entries stop.', true),
  n('maxPerCreator', 'Risk limits', 'Max positions per creator', 1, 1, 10, '', 'Limits correlated exposure to tokens launched by the same wallet.', true),
  n('reentryCooldownMin', 'Risk limits', 'Re-entry cooldown', 240, 0, 10_080, 'min', 'Time to wait before buying a token again after closing it.', true),
  n('minLiquidityUsd', 'Token filters', 'Min liquidity', 15_000, 0, 10_000_000, 'USD', 'Pools below this are too thin to leave without severe price impact.', true),
  n('minAgeMin', 'Token filters', 'Min token age', 3, 0, 100_000, 'min', 'Avoids the first minutes, which are dominated by snipers and launch bundles.', true),
  n('maxAgeHours', 'Token filters', 'Max token age', 72, 0.1, 100_000, 'h', 'Upper age for all strategies except the Resurrection Scanner.'),
  n('minVolume5mUsd', 'Token filters', 'Min 5-minute volume', 2_000, 0, 10_000_000, 'USD', 'Requires real trading activity before a token is considered.'),
  n('minSecurityScore', 'Security', 'Min security score', 60, 0, 100, '/100', 'Applied on top of the verdict. A REJECT, UNKNOWN or DATA_DEGRADED verdict blocks entry whatever the score.', true),
  b('allowCaution', 'Security', 'Allow CAUTION verdicts', true, 'If off, only a PASS verdict can be traded. Most young memecoins receive CAUTION.', true),
  n('securityTtlSec', 'Security', 'Security report lifetime', 180, 30, 3600, 's', 'Older reports must be refreshed before an entry.', true),
  n('minExitabilityScore', 'Security', 'Min exitability score', 50, 0, 100, '/100', 'Based on real sell quotes for the size we would hold.', true),
  n('maxRoundTripLossPct', 'Security', 'Max round-trip loss', 12, 1, 90, '%', 'Loss if we bought and sold immediately at quoted prices. Includes pool fees and price impact.', true),
  b('strategyEarlyLaunch', 'Strategies', 'A - Early Launch Sniper', true, 'New tokens with orderly early distribution.'),
  b('strategyMomentum', 'Strategies', 'B - Momentum Breakout', true, 'Breakout above the local range with volume and buyer expansion.'),
  b('strategyPullback', 'Strategies', 'C - First Pullback Sniper', true, 'Controlled pullback after a strong first impulse, with buyers returning.'),
  b('strategySmartMoney', 'Strategies', 'D - Smart Money Accumulation', true, 'Needs wallets with a proven record in our own database, so it stays quiet until enough history exists.'),
  b('strategyResurrection', 'Strategies', 'E - Resurrection Scanner', true, 'Older tokens with recovering liquidity, volume and buyers.'),
  b('strategyHybrid', 'Strategies', 'F - Adaptive Hybrid', true, 'Weighted blend of A-E. Still needs one of them to trigger.'),
  n('weightEarlyLaunch', 'Strategy weights', 'Hybrid weight: Early Launch', 1, 0, 5, 'x', 'Influence on the hybrid score.'),
  n('weightMomentum', 'Strategy weights', 'Hybrid weight: Momentum', 1.2, 0, 5, 'x', 'Influence on the hybrid score.'),
  n('weightPullback', 'Strategy weights', 'Hybrid weight: Pullback', 1.2, 0, 5, 'x', 'Influence on the hybrid score.'),
  n('weightSmartMoney', 'Strategy weights', 'Hybrid weight: Smart Money', 1, 0, 5, 'x', 'Influence on the hybrid score.'),
  n('weightResurrection', 'Strategy weights', 'Hybrid weight: Resurrection', 0.8, 0, 5, 'x', 'Influence on the hybrid score.'),
  n('minStrategyScore', 'Strategies', 'Min strategy score', 65, 0, 100, '/100', 'A strategy must reach this score as well as its trigger.'),
  s('recoveryPolicy', 'Capital recovery', 'Recovery policy', 'balanced', ['small', 'quick', 'conservative', 'balanced', 'aggressive', 'adaptive'], 'When to sell just enough tokens to get the original SOL back. Small sells everything at once at the small win target and keeps nothing. Quick takes half at 1.25x and the other half at 1.6x, and after the first sale sells the rest if it falls 5% below what was paid. Conservative starts at 1.3x in two steps, balanced at 2x, aggressive at 3x, adaptive between 1.4x and 3x depending on volatility and exitability.'),
  n('smallWinPct', 'Capital recovery', 'Small win target', 13, 1, 500, '%', 'Only for the Small recovery policy: sell the whole position once a full sale would really pay this much more than the cost.'),
  s('runnerProfile', 'Runner', 'Runner profile', 'balanced', ['conservative', 'balanced', 'aggressive'], 'How much room the remaining tokens get after the capital is recovered. There is never a profit cap.'),
  n('runnerTrailScale', 'Runner', 'Trailing width multiplier', 1, 0.3, 3, 'x', 'Scales the volatility-based trailing distance of every runner profile.'),
  n('stopLossPct', 'Exits', 'Stop loss before recovery', 35, 5, 95, '%', 'Exit when the quoted exit value falls this far below cost and capital has not been recovered.', true),
  n('maxHoldMinutes', 'Exits', 'Max hold before recovery', 180, 5, 100_000, 'min', 'Exit positions that have not recovered their capital by then.'),
  n('maxRunnerHours', 'Exits', 'Max runner duration', 0, 0, 10_000, 'h', '0 means unlimited.'),
  n('liquidityCollapsePct', 'Exits', 'Liquidity collapse threshold', 40, 5, 95, '%', 'Drop from the peak liquidity seen while holding that counts as a rug signal and forces an exit.', true),
  n('slippageToleranceBps', 'Execution model', 'Slippage tolerance', 500, 10, 5000, 'bps', 'A paper order fails, as a real one would, if the price moves beyond this between decision and execution.'),
  n('extraSlippageBps', 'Execution model', 'Adverse selection haircut', 50, 0, 2000, 'bps', 'Subtracted from every quoted fill to account for MEV and competing flow.'),
  n('latencyMs', 'Execution model', 'Execution latency', 1500, 0, 30_000, 'ms', 'Wait between the decision quote and the execution quote.'),
  n('baseFeeSol', 'Execution model', 'Base network fee', 0.000005, 0, 0.1, 'SOL', 'Charged on every transaction, including failed ones.'),
  n('priorityFeeSol', 'Execution model', 'Priority fee / tip', 0.001, 0, 1, 'SOL', 'Charged on every transaction, including failed ones.'),
  n('ataRentSol', 'Execution model', 'Token account rent', 0.00204, 0, 0.1, 'SOL', 'Charged on entry and conservatively treated as not refunded.'),
  n('txFailurePct', 'Execution model', 'Random transaction failure rate', 3, 0, 100, '%', 'Share of paper transactions that fail to land for network reasons. Deterministic per order.'),
  n('maxQuoteAgeMs', 'Execution model', 'Max quote age', 10_000, 500, 60_000, 'ms', 'Older quotes are never filled.'),
  n('maxDataAgeSec', 'Data quality', 'Max market data age', 90, 10, 600, 's', 'Entries are refused on older market data.', true),
  b('tournamentEnabled', 'Tournament', 'Strategy tournament', true, 'Runs isolated paper accounts, each with its own strategy, recovery and runner combination.'),
  n('snapshotRetentionDays', 'Data quality', 'Snapshot retention', 14, 1, 365, 'days', 'Older market snapshots are deleted. Trades, ledger and decisions are kept forever.'),
  s('alertLevel', 'Alerts', 'Pop-up alert level', 'critical', ['info', 'warn', 'critical'], 'Lowest severity shown as a pop-up. All events are always logged.'),
] as const satisfies readonly SettingDef[];

export interface Settings {
  killSwitch: boolean; initialBalanceSol: number; entrySizeSol: number; maxOpenPositions: number; maxExposurePct: number;
  maxDailyLossSol: number; maxDrawdownPct: number; maxPerCreator: number; reentryCooldownMin: number; minLiquidityUsd: number;
  minAgeMin: number; maxAgeHours: number; minVolume5mUsd: number; minSecurityScore: number; allowCaution: boolean;
  securityTtlSec: number; minExitabilityScore: number; maxRoundTripLossPct: number; strategyEarlyLaunch: boolean;
  strategyMomentum: boolean; strategyPullback: boolean; strategySmartMoney: boolean; strategyResurrection: boolean;
  strategyHybrid: boolean; weightEarlyLaunch: number; weightMomentum: number; weightPullback: number; weightSmartMoney: number;
  weightResurrection: number; minStrategyScore: number; smallWinPct: number; recoveryPolicy: 'small' | 'quick' | 'conservative' | 'balanced' | 'aggressive' | 'adaptive';
  runnerProfile: 'conservative' | 'balanced' | 'aggressive'; runnerTrailScale: number; stopLossPct: number; maxHoldMinutes: number;
  maxRunnerHours: number; liquidityCollapsePct: number; slippageToleranceBps: number; extraSlippageBps: number; latencyMs: number;
  baseFeeSol: number; priorityFeeSol: number; ataRentSol: number; txFailurePct: number; maxQuoteAgeMs: number; maxDataAgeSec: number;
  tournamentEnabled: boolean; snapshotRetentionDays: number; alertLevel: 'info' | 'warn' | 'critical';
}

const fieldSchema = (d: SettingDef) =>
  d.kind === 'boolean' ? z.boolean()
    : d.kind === 'select' ? z.enum(d.options as [string, ...string[]])
      : z.number().min(d.min ?? -Infinity).max(d.max ?? Infinity);

export const settingsPatchSchema = z.strictObject(
  Object.fromEntries(SETTING_DEFS.map((d) => [d.key, fieldSchema(d).optional()])),
);

export const DEFAULT_SETTINGS = Object.fromEntries(SETTING_DEFS.map((d) => [d.key, d.default])) as unknown as Settings;
