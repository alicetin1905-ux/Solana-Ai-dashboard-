import type { RecoveryPolicyId, RunnerProfileId, StrategyId } from '../../../shared/types.ts';
import type { TrialRules } from './risk.ts';
export interface Variant { id: string; name: string; /** null: the best enabled signal, like the main account */ strategy: StrategyId | null; recovery: RecoveryPolicyId; runner: RunnerProfileId; description: string; rules?: TrialRules }
/** Variants of the hybrid strategy are compared with this account. */
export const BASELINE = 't-hybrid';
const v = (id: string, name: string, strategy: StrategyId | null, recovery: RecoveryPolicyId, runner: RunnerProfileId, description: string, rules?: TrialRules): Variant => ({ id: `t-${id}`, name, strategy, recovery, runner, description, rules });
/** Entry variants differ only in strategy; recovery and runner variants differ only in that one part, so results are comparable. */
export const VARIANTS: Variant[] = [
  v('launch-safe', 'Launch, conservative', 'early_launch', 'conservative', 'conservative', 'Early launches with quick capital recovery and tight runner'),
  v('launch-bold', 'Launch, aggressive', 'early_launch', 'aggressive', 'aggressive', 'Early launches with late recovery and wide runner'),
  v('breakout', 'Breakout', 'momentum_breakout', 'balanced', 'balanced', 'Momentum breakout baseline'),
  v('pullback', 'Pullback', 'first_pullback', 'balanced', 'balanced', 'First pullback baseline'),
  v('smart', 'Smart money', 'smart_money', 'balanced', 'balanced', 'Proven wallet accumulation baseline'),
  v('revival', 'Resurrection', 'resurrection', 'balanced', 'balanced', 'Older tokens with renewed activity'),
  v('hybrid', 'Hybrid', 'hybrid', 'balanced', 'balanced', 'Hybrid baseline for the recovery and runner comparisons'),
  v('rec-safe', 'Hybrid, early recovery', 'hybrid', 'conservative', 'balanced', 'Isolates the conservative recovery policy'),
  v('rec-bold', 'Hybrid, late recovery', 'hybrid', 'aggressive', 'balanced', 'Isolates the aggressive recovery policy'),
  v('rec-adaptive', 'Hybrid, adaptive recovery', 'hybrid', 'adaptive', 'balanced', 'Isolates the adaptive recovery policy'),
  v('run-safe', 'Hybrid, tight runner', 'hybrid', 'balanced', 'conservative', 'Isolates the conservative runner'),
  v('run-bold', 'Hybrid, wide runner', 'hybrid', 'balanced', 'aggressive', 'Isolates the aggressive runner'),
  v('alpha', 'Hybrid, alpha 55 or more', 'hybrid', 'balanced', 'balanced', 'Isolates a minimum alpha score of 55', { minAlpha: 55 }),
  v('first-slice', 'Hybrid, first sale at 1.2x', 'hybrid', 'early', 'balanced', 'Isolates taking 40% of the cost back at 1.2x'),
  v('quick', 'Hybrid, quick profit', 'hybrid', 'quick', 'balanced', 'Isolates taking half the cost back at 1.25x and protecting the rest'),
  v('loss-pause', 'Hybrid, pause after losses', 'hybrid', 'balanced', 'balanced', 'Isolates an hour without buying after two quick losses', { lossPause: true }),
  // These start from the small-win rules of the main account and change one part each.
  v('small-10', 'Small win at 10%', null, 'small', 'balanced', 'Small win, but sells at 10% profit', { smallWinPct: 10 }),
  v('small-90k', 'Small win from $90k', null, 'small', 'balanced', 'Small win, but buys from $90,000 liquidity', { minLiquidityUsd: 90_000 }),
  v('small-revival', 'Small win, resurrection only', 'resurrection', 'small', 'balanced', 'Small win, but only on older tokens with renewed activity'),
];
/** The fixed rules of a test account; the main account has none. */
export const trialRules = (accountId: string): TrialRules | undefined => VARIANTS.find((x) => x.id === accountId)?.rules;
/** The lowest liquidity any running account may buy at, so a token is looked at before each account decides for itself. */
export const lowestLiquidity = (s: { minLiquidityUsd: number; tournamentEnabled: boolean }): number => (s.tournamentEnabled ? Math.min(s.minLiquidityUsd, ...VARIANTS.flatMap((x) => x.rules?.minLiquidityUsd ?? [])) : s.minLiquidityUsd);
