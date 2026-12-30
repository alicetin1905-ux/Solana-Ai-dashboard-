import type { RecoveryPolicyId, RunnerProfileId, StrategyId } from '../../../shared/types.ts';
import type { TrialRules } from './risk.ts';
export interface Variant { id: string; name: string; strategy: StrategyId; recovery: RecoveryPolicyId; runner: RunnerProfileId; description: string; rules?: TrialRules }
/** Variants of the hybrid strategy are compared with this account. */
export const BASELINE = 't-hybrid';
const v = (id: string, name: string, strategy: StrategyId, recovery: RecoveryPolicyId, runner: RunnerProfileId, description: string, rules?: TrialRules): Variant => ({ id: `t-${id}`, name, strategy, recovery, runner, description, rules });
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
];
