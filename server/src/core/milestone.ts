import type { PortfolioDto } from '../../../shared/types.ts';
import type { Db } from '../db/client.ts';

/** A moment to look back: one message for every so many closed trades. */
export const REVIEW_EVERY = 30;
export interface Milestone { count: number; closed: number; wins: number; pnl: number }

/**
 * The newest round number of closed trades that was not reported yet, or null. What was reported is read from the event log,
 * so a restart does not repeat it, and a reset account starts counting again.
 */
export async function milestone(db: Pick<Db, 'query'>, accountId: string, p: Pick<PortfolioDto, 'closedPositions' | 'winRate' | 'realizedSol'>, every = REVIEW_EVERY): Promise<Milestone | null> {
  const count = Math.floor(p.closedPositions / every) * every; if (!count) return null;
  const said = (await db.query(`select 1 from system_events e join accounts a on a.id = $1 where e.type = 'TRADE_MILESTONE' and e.ts >= a.created_at and (e.data->>'count')::int >= $2 limit 1`, [accountId, count])).length > 0;
  return said ? null : { count, closed: p.closedPositions, wins: Math.round((p.winRate ?? 0) * p.closedPositions), pnl: p.realizedSol };
}
