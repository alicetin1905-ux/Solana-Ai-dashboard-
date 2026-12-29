import type { PositionState } from '../../../shared/types.ts';

const T: Record<PositionState, PositionState[]> = {
  ENTRY_PENDING: ['OPEN_UNRECOVERED', 'TRADE_FAILED'],
  OPEN_UNRECOVERED: ['RECOVERY_TRIGGERED', 'EXITING'],
  // back to OPEN/PARTIAL when the recovery sale fails or a restart finds it unfinished
  RECOVERY_TRIGGERED: ['RECOVERY_PARTIAL', 'CAPITAL_RECOVERED', 'OPEN_UNRECOVERED', 'EXITING'],
  RECOVERY_PARTIAL: ['RECOVERY_TRIGGERED', 'EXITING'],
  CAPITAL_RECOVERED: ['RUNNER_ACTIVE', 'CLOSED', 'EXITING'],
  RUNNER_ACTIVE: ['EXITING'],
  // back to the holding state when an exit attempt fails
  EXITING: ['CLOSED', 'RUG_EXIT', 'OPEN_UNRECOVERED', 'RECOVERY_PARTIAL', 'RUNNER_ACTIVE'],
  CLOSED: [], RUG_EXIT: [], TRADE_FAILED: [],
};
export const TERMINAL: PositionState[] = ['CLOSED', 'RUG_EXIT', 'TRADE_FAILED'];
export const canTransition = (from: PositionState, to: PositionState) => T[from].includes(to);
export function assertTransition(from: PositionState, to: PositionState) { if (!canTransition(from, to)) throw new Error(`Illegal position transition ${from} -> ${to}`); }
/** The state a position rests in, derived only from money already recovered. Used after failures and restarts. */
export function restingState(recovered: bigint, cost: bigint): PositionState { return recovered >= cost ? 'RUNNER_ACTIVE' : recovered > 0n ? 'RECOVERY_PARTIAL' : 'OPEN_UNRECOVERED'; }
