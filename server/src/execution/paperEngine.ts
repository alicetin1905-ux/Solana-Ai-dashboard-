import type { PortfolioDto, PositionDto, PositionState, RecoveryPolicyId, RunnerProfileId, StrategyId } from '../../../shared/types.ts';
import type { Quote } from '../adapters/jupiter.ts';
import type { Settings } from '../config/settings.ts';
import { toLamports, toSol } from '../core/util.ts';
import type { Db, Queryable, Row } from '../db/client.ts';
import { simulateFill } from './fill.ts';
import { assertTransition, restingState, TERMINAL } from './stateMachine.ts';

const LIVE = `state not in ('CLOSED','RUG_EXIT','TRADE_FAILED')`;
/** Capital counts as recovered within half a percent of cost: chasing the last lamports would only burn fees. */
const RECOVERY_TOLERANCE_BPS = 50n;
export const isRecovered = (recovered: bigint, cost: bigint) => recovered >= cost - (cost * RECOVERY_TOLERANCE_BPS) / 10_000n;

import { lossPauseUntil, type TrialRules } from '../engines/risk.ts';
export interface AccountRow { id: string; name: string; kind: 'main' | 'tournament' | 'archived'; config: { strategy?: StrategyId; recovery?: RecoveryPolicyId; runner?: RunnerProfileId; description?: string; rules?: TrialRules }; cash: bigint; initial: bigint }
export interface Pos {
  id: number; accountId: string; mint: string; symbol: string; pool: string | null; dex: string | null; creator: string | null; strategy: StrategyId; state: PositionState;
  recoveryPolicy: RecoveryPolicyId; runnerProfile: RunnerProfileId; decimals: number; openedAt: number; closedAt: number | null; size: bigint; cost: bigint; initialRaw: bigint; held: bigint;
  proceeds: bigint; recovered: bigint; runnerProceeds: bigint; realized: bigint; realizedUsd: number; fees: bigint; slippage: bigint; mark: bigint | null; markAt: number | null; markBasis: string | null;
  peakMark: bigint | null; peakMultiple: number | null; runnerStartedAt: number | null; runnerPeak: bigint | null; runnerMaxDd: number; trailPct: number | null; reduceStage: number; peakLiquidity: number | null;
  failedSells: number; noRouteSince: number | null; exitReason: string | null; entry: Record<string, any> | null;
}
const big = (x: unknown) => BigInt(x as string);
const bigN = (x: unknown) => (x === null || x === undefined ? null : BigInt(x as string));
export const toPos = (r: Row): Pos => ({
  id: r.id, accountId: r.account_id, mint: r.mint, symbol: r.symbol, pool: r.pool, dex: r.dex, creator: r.creator, strategy: r.strategy, state: r.state, recoveryPolicy: r.recovery_policy, runnerProfile: r.runner_profile,
  decimals: r.decimals, openedAt: r.opened_at, closedAt: r.closed_at, size: big(r.size_lamports), cost: big(r.cost_lamports), initialRaw: big(r.initial_raw), held: big(r.held_raw), proceeds: big(r.proceeds_lamports),
  recovered: big(r.recovered_lamports), runnerProceeds: big(r.runner_proceeds_lamports), realized: big(r.realized_lamports), realizedUsd: r.realized_usd, fees: big(r.fees_lamports), slippage: big(r.slippage_lamports),
  mark: bigN(r.mark_lamports), markAt: r.mark_at, markBasis: r.mark_basis, peakMark: bigN(r.peak_mark_lamports), peakMultiple: r.peak_multiple, runnerStartedAt: r.runner_started_at, runnerPeak: bigN(r.runner_peak_lamports),
  runnerMaxDd: r.runner_max_dd_pct, trailPct: r.trail_pct, reduceStage: r.reduce_stage, peakLiquidity: r.peak_liquidity_usd, failedSells: r.failed_sells, noRouteSince: r.no_route_since, exitReason: r.exit_reason, entry: r.entry,
});

export interface EntryRequest { accountId: string; mint: string; symbol: string; pool: string | null; dex: string | null; creator: string | null; decimals: number; strategy: StrategyId; recoveryPolicy: RecoveryPolicyId; runnerProfile: RunnerProfileId; sizeSol: number; liquidityUsd: number | null; entry: Record<string, unknown> }
export type SellPurpose = 'recovery' | 'reduce' | 'exit';
export interface SellIntent { orderId: number; key: string; positionId: number; raw: bigint; purpose: SellPurpose; mint: string }
export interface SettleResult { ok: boolean; failure: string | null; net: bigint; state: PositionState }

/**
 * The only code that moves paper money.
 * Every order is written as PENDING before pricing and settled in one transaction together with the ledger, cash balance and
 * position. A crash in between leaves a PENDING row and no money moved; `reconcile` cancels it on the next start.
 */
export class PaperEngine {
  constructor(private readonly db: Db, private readonly settings: () => Readonly<Settings>, private readonly solUsd: () => number | null, private readonly now: () => number = Date.now) {}

  async ensureAccount(id: string, name: string, kind: AccountRow['kind'], config: AccountRow['config']) {
    const initial = toLamports(this.settings().initialBalanceSol); const now = this.now();
    await this.db.tx(async (q) => {
      const r = await q.query('insert into accounts (id, name, kind, config, initial_lamports, cash_lamports, peak_equity_lamports, created_at) values ($1,$2,$3,$4::jsonb,$5,$5,$5,$6) on conflict (id) do nothing returning id', [id, name, kind, JSON.stringify(config), initial.toString(), now]);
      if (r.length) await q.query(`insert into ledger (account_id, ts, kind, delta_lamports, balance_lamports, note) values ($1,$2,'INITIAL_DEPOSIT',$3,$3,'Virtual starting balance')`, [id, now, initial.toString()]);
    });
  }

  async accounts(): Promise<AccountRow[]> {
    return (await this.db.query('select * from accounts where archived_at is null order by created_at, id')).map((r) => ({ id: r.id, name: r.name, kind: r.kind, config: r.config, cash: big(r.cash_lamports), initial: big(r.initial_lamports) }));
  }

  /** Cancels work that a crash or restart interrupted. No funds moved for a PENDING order, so nothing needs refunding. */
  async reconcile(): Promise<string[]> {
    const notes: string[] = []; const now = this.now();
    await this.db.tx(async (q) => {
      const pend = await q.query(`update orders set status = 'ABORTED', failure = 'Interrupted by restart before settlement; no funds moved' where status = 'PENDING' returning id, position_id, purpose`);
      for (const o of pend) notes.push(`Order ${o.id} (${o.purpose}) on position ${o.position_id} was interrupted and cancelled`);
      for (const r of await q.query(`select * from positions where state in ('ENTRY_PENDING','RECOVERY_TRIGGERED','EXITING','CAPITAL_RECOVERED') for update`)) {
        const p = toPos(r);
        const to: PositionState = p.state === 'ENTRY_PENDING' ? 'TRADE_FAILED' : restingState(isRecovered(p.recovered, p.cost) ? p.cost : p.recovered, p.cost);
        await this.move(q, p, to, 'RESTART_RECOVERY', `Restored to ${to} after restart`, null, now);
        await q.query('update positions set state = $2, closed_at = $3, exit_reason = coalesce($4, exit_reason), runner_started_at = case when $2 = \'RUNNER_ACTIVE\' then coalesce(runner_started_at, $5) else runner_started_at end, updated_at = $5 where id = $1',
          [p.id, to, to === 'TRADE_FAILED' ? now : null, to === 'TRADE_FAILED' ? 'Entry interrupted by restart' : null, now]);
      }
    });
    return notes;
  }

  // ---------------------------------------------------------------- entry
  async beginEntry(r: EntryRequest): Promise<{ positionId: number; orderId: number; key: string } | { rejected: string }> {
    const now = this.now(); const s = this.settings(); const size = toLamports(r.sizeSol);
    return this.db.tx(async (q) => {
      const a = (await q.query('select cash_lamports from accounts where id = $1 and archived_at is null for update', [r.accountId]))[0];
      if (!a) return { rejected: 'Unknown account' };
      if ((await q.query(`select 1 from positions where account_id = $1 and mint = $2 and ${LIVE}`, [r.accountId, r.mint])).length) return { rejected: 'A live position in this token already exists' };
      const reserved = big((await q.query(`select coalesce(sum(size_lamports),0)::text s from positions where account_id = $1 and state = 'ENTRY_PENDING'`, [r.accountId]))[0]!.s);
      if (big(a.cash_lamports) - reserved < size + toLamports(s.baseFeeSol + s.priorityFeeSol + s.ataRentSol)) return { rejected: 'Not enough available SOL' };
      const p = (await q.query(`insert into positions (account_id, mint, symbol, pool, dex, creator, strategy, state, recovery_policy, runner_profile, decimals, opened_at, updated_at, size_lamports, peak_liquidity_usd, entry)
        values ($1,$2,$3,$4,$5,$6,$7,'ENTRY_PENDING',$8,$9,$10,$11,$11,$12,$13,$14::jsonb) returning id`, [r.accountId, r.mint, r.symbol, r.pool, r.dex, r.creator, r.strategy, r.recoveryPolicy, r.runnerProfile, r.decimals, now, size.toString(), r.liquidityUsd, JSON.stringify(r.entry)]))[0]!;
      const key = `pos:${p.id}:entry`;
      const o = (await q.query(`insert into orders (position_id, account_id, idem_key, side, purpose, status, created_at, requested_in) values ($1,$2,$3,'buy','entry','PENDING',$4,$5) returning id`, [p.id, r.accountId, key, now, size.toString()]))[0]!;
      await q.query(`insert into position_events (position_id, ts, to_state, kind, detail) values ($1,$2,'ENTRY_PENDING','ENTRY_REQUESTED',$3)`, [p.id, now, `${r.strategy}: buy ${r.sizeSol} SOL of ${r.symbol}`]);
      return { positionId: p.id, orderId: o.id, key };
    });
  }

  /** `exitValue` is the net amount a sale right after entry was quoted to return; it becomes the first mark. */
  async settleEntry(e: { positionId: number; orderId: number; key: string }, decision: Quote | null, exec: Quote | null, exitValue: bigint | null): Promise<SettleResult> {
    const now = this.now(); const fill = simulateFill(decision, exec, this.settings(), e.key, now, 'buy');
    return this.db.tx(async (q) => {
      const p = toPos((await q.query('select * from positions where id = $1 for update', [e.positionId]))[0]!);
      if (!(await q.query(`select 1 from orders where id = $1 and status = 'PENDING' for update`, [e.orderId])).length) return { ok: false, failure: 'ALREADY_SETTLED', net: 0n, state: p.state };
      await this.closeOrder(q, e.orderId, fill, decision, exec, now);
      if (fill.fee > 0n) await this.pay(q, p.accountId, -fill.fee, fill.ok ? 'ENTRY_FEE' : 'FAILED_TX_FEE', p.id, e.orderId, now);
      if (!fill.ok) {
        await this.move(q, p, 'TRADE_FAILED', 'ENTRY_FAILED', fill.detail, { failure: fill.failure }, now);
        await q.query(`update positions set state = 'TRADE_FAILED', closed_at = $2, updated_at = $2, exit_reason = $3, fees_lamports = $4, realized_lamports = $5, realized_usd = $6 where id = $1`, [p.id, now, fill.detail, fill.fee.toString(), (-fill.fee).toString(), -toSol(fill.fee) * (this.solUsd() ?? 0)]);
        return { ok: false, failure: fill.failure, net: 0n, state: 'TRADE_FAILED' };
      }
      await this.pay(q, p.accountId, -p.size, 'BUY', p.id, e.orderId, now);
      const cost = p.size + fill.fee; const slip = p.size - (p.size * fill.out) / (fill.out + fill.slippage);
      await this.move(q, p, 'OPEN_UNRECOVERED', 'ENTRY_FILLED', `Bought ${Number(fill.out) / 10 ** p.decimals} ${p.symbol} for ${toSol(p.size)} SOL plus ${toSol(fill.fee)} SOL fees`, { route: exec!.route }, now);
      await q.query(`update positions set state = 'OPEN_UNRECOVERED', cost_lamports = $2, initial_raw = $3, held_raw = $3, fees_lamports = $4, slippage_lamports = $5, mark_lamports = $6, peak_mark_lamports = $6, mark_at = $7, mark_basis = 'entry quote', updated_at = $7 where id = $1`,
        [p.id, cost.toString(), fill.out.toString(), fill.fee.toString(), slip.toString(), (exitValue ?? p.size).toString(), now]);
      return { ok: true, failure: null, net: -cost, state: 'OPEN_UNRECOVERED' };
    });
  }

  // ---------------------------------------------------------------- sells
  async beginSell(positionId: number, raw: bigint, purpose: SellPurpose, reason: string): Promise<SellIntent | null> {
    const now = this.now();
    return this.db.tx(async (q) => {
      const row = (await q.query('select * from positions where id = $1 for update', [positionId]))[0];
      if (!row) return null;
      const p = toPos(row);
      // Row lock plus state check: a second caller sees the changed state and stops here.
      if (!['OPEN_UNRECOVERED', 'RECOVERY_PARTIAL', 'RUNNER_ACTIVE'].includes(p.state) || p.held <= 0n) return null;
      if (purpose === 'recovery' && p.state === 'RUNNER_ACTIVE') return null;
      if (purpose === 'reduce' && p.state !== 'RUNNER_ACTIVE') return null;
      const qty = raw > p.held ? p.held : raw; if (qty <= 0n) return null;
      const done = await q.query(`select count(*) filter (where status = 'FILLED')::int filled, count(*)::int total from orders where position_id = $1 and purpose like $2`, [p.id, `${purpose}%`]);
      const label = `${purpose}:${done[0]!.filled}`; const key = `pos:${p.id}:${label}:${done[0]!.total}`;
      const o = await q.query(`insert into orders (position_id, account_id, idem_key, side, purpose, status, created_at, requested_in) values ($1,$2,$3,'sell',$4,'PENDING',$5,$6) on conflict do nothing returning id`, [p.id, p.accountId, key, label, now, qty.toString()]);
      if (!o.length) return null;
      const to: PositionState | null = purpose === 'recovery' ? 'RECOVERY_TRIGGERED' : purpose === 'exit' ? 'EXITING' : null;
      if (to) { await this.move(q, p, to, `${purpose.toUpperCase()}_REQUESTED`, reason, null, now); await q.query('update positions set state = $2, updated_at = $3 where id = $1', [p.id, to, now]); }
      else await q.query(`insert into position_events (position_id, ts, from_state, to_state, kind, detail) values ($1,$2,$3,$3,'REDUCE_REQUESTED',$4)`, [p.id, now, p.state, reason]);
      return { orderId: o[0]!.id, key, positionId: p.id, raw: qty, purpose, mint: p.mint };
    });
  }

  /** `urgent` widens the slippage tolerance to 30 %, as a real emergency exit would. */
  async settleSell(i: SellIntent, decision: Quote | null, exec: Quote | null, reason: string, rug: boolean, urgent = false): Promise<SettleResult> {
    const now = this.now(); const s = this.settings();
    const fill = simulateFill(decision, exec, urgent ? { ...s, slippageToleranceBps: Math.max(3000, s.slippageToleranceBps) } : s, i.key, now, 'sell'); const usd = this.solUsd() ?? 0;
    return this.db.tx(async (q) => {
      const p = toPos((await q.query('select * from positions where id = $1 for update', [i.positionId]))[0]!);
      if (!(await q.query(`select 1 from orders where id = $1 and status = 'PENDING' for update`, [i.orderId])).length) return { ok: false, failure: 'ALREADY_SETTLED', net: 0n, state: p.state };
      await this.closeOrder(q, i.orderId, fill, decision, exec, now);
      const net = fill.out - fill.fee;
      if (!fill.ok) {
        if (fill.fee > 0n) await this.pay(q, p.accountId, -fill.fee, 'FAILED_TX_FEE', p.id, i.orderId, now);
        const back = restingState(isRecovered(p.recovered, p.cost) ? p.cost : p.recovered, p.cost);
        await this.move(q, p, back, `${i.purpose.toUpperCase()}_FAILED`, fill.detail, { failure: fill.failure }, now);
        await q.query('update positions set state = $2, updated_at = $3, failed_sells = failed_sells + 1, fees_lamports = fees_lamports + $4, realized_lamports = realized_lamports - $4, realized_usd = realized_usd - $5 where id = $1', [p.id, back, now, fill.fee.toString(), toSol(fill.fee) * usd]);
        return { ok: false, failure: fill.failure, net: -fill.fee, state: back };
      }
      await this.pay(q, p.accountId, fill.out, 'SELL', p.id, i.orderId, now);
      await this.pay(q, p.accountId, -fill.fee, 'EXIT_FEE', p.id, i.orderId, now);
      const held = p.held - i.raw; const proceeds = p.proceeds + net; const recovered = proceeds > p.cost ? p.cost : proceeds > 0n ? proceeds : 0n;
      // Difference of remaining basis before and after, so rounding cancels out and all sales together add up to the exact cost.
      const basis = remainingBasis(p) - remainingBasis({ ...p, held });
      const pnl = net - basis; const wasRunner = p.state === 'RUNNER_ACTIVE' || isRecovered(p.recovered, p.cost);
      const done = isRecovered(recovered, p.cost);
      let state: PositionState; const steps: PositionState[] = [];
      if (held === 0n) { state = rug ? 'RUG_EXIT' : 'CLOSED'; if (i.purpose === 'recovery') { steps.push('EXITING', 'CLOSED'); state = 'CLOSED'; } else steps.push(state); }
      else if (i.purpose === 'recovery') { state = done ? 'RUNNER_ACTIVE' : 'RECOVERY_PARTIAL'; if (done) steps.push('CAPITAL_RECOVERED', 'RUNNER_ACTIVE'); else steps.push('RECOVERY_PARTIAL'); }
      else state = 'RUNNER_ACTIVE';
      let cur = p;
      for (const [n, st] of steps.entries()) {
        const last = n === steps.length - 1;
        await this.move(q, cur, st, st === 'CAPITAL_RECOVERED' ? 'CAPITAL_RECOVERED' : st === 'RUNNER_ACTIVE' ? 'RUNNER_STARTED' : last && held === 0n ? 'POSITION_CLOSED' : `${i.purpose.toUpperCase()}_FILLED`,
          st === 'RUNNER_ACTIVE' ? `${Number(held) / 10 ** p.decimals} ${p.symbol} kept as runner` : `Sold ${(Number(i.raw) / Number(p.initialRaw) * 100).toFixed(1)}% of the original position for ${toSol(net).toFixed(4)} SOL net. ${reason}`, n === 0 ? { net: net.toString(), realized: pnl.toString() } : null, now);
        cur = { ...cur, state: st };
      }
      if (!steps.length) await q.query(`insert into position_events (position_id, ts, from_state, to_state, kind, detail, data) values ($1,$2,$3,$3,'REDUCE_FILLED',$4,$5::jsonb)`, [p.id, now, p.state, `Reduced by ${(Number(i.raw) / Number(p.held) * 100).toFixed(0)}% for ${toSol(net).toFixed(4)} SOL net. ${reason}`, JSON.stringify({ net: net.toString(), realized: pnl.toString() })]);
      const scale = (x: bigint | null) => (x === null ? null : ((x * held) / p.held).toString());
      await q.query(`update positions set state = $2, held_raw = $3, proceeds_lamports = $4, recovered_lamports = $5, runner_proceeds_lamports = runner_proceeds_lamports + $6, realized_lamports = realized_lamports + $7, realized_usd = realized_usd + $8,
        fees_lamports = fees_lamports + $9, slippage_lamports = slippage_lamports + $10, mark_lamports = $11, runner_peak_lamports = $12, runner_started_at = case when $2 = 'RUNNER_ACTIVE' then coalesce(runner_started_at, $13) else runner_started_at end,
        reduce_stage = reduce_stage + $14, failed_sells = 0, no_route_since = null, closed_at = $15, exit_reason = $16, updated_at = $13 where id = $1`,
      [p.id, state, held.toString(), proceeds.toString(), recovered.toString(), (wasRunner ? net : 0n).toString(), pnl.toString(), toSol(pnl) * usd, fill.fee.toString(), fill.slippage.toString(), held === 0n ? '0' : scale(p.mark),
        held === 0n ? p.runnerPeak?.toString() ?? null : i.purpose === 'recovery' ? scale(p.mark) : scale(p.runnerPeak), now, i.purpose === 'reduce' ? 1 : 0, held === 0n ? now : null, held === 0n ? reason : null]);
      return { ok: true, failure: null, net, state };
    });
  }

  /** Total loss of what is left: the pool is gone and tokens cannot be sold at any price. */
  async writeOff(positionId: number, reason: string): Promise<boolean> {
    const now = this.now();
    return this.db.tx(async (q) => {
      const p = toPos((await q.query('select * from positions where id = $1 for update', [positionId]))[0]!);
      if (!['OPEN_UNRECOVERED', 'RECOVERY_PARTIAL', 'RUNNER_ACTIVE'].includes(p.state)) return false;
      const basis = remainingBasis(p);
      await this.move(q, p, 'EXITING', 'WRITE_OFF', reason, { realized: (-basis).toString() }, now); await this.move(q, { ...p, state: 'EXITING' }, 'RUG_EXIT', 'POSITION_CLOSED', `Written off with ${toSol(basis).toFixed(4)} SOL of cost basis. ${reason}`, null, now);
      await q.query(`update positions set state = 'RUG_EXIT', held_raw = 0, mark_lamports = 0, realized_lamports = realized_lamports - $2, realized_usd = realized_usd - $3, closed_at = $4, updated_at = $4, exit_reason = $5 where id = $1`, [p.id, basis.toString(), toSol(basis) * (this.solUsd() ?? 0), now, reason]);
      return true;
    });
  }

  /** Records what a full exit would pay right now. `null` means a quote was requested and no route exists. */
  async mark(p: Pos, net: bigint | null, basis: string, extra: { /** when the quote behind this value was received */ at?: number; liquidityUsd?: number | null; trailPct?: number | null }): Promise<void> {
    const now = this.now(); const at = extra.at ?? now; const v = net === null ? 0n : net > 0n ? net : 0n;
    if (net !== null && p.markAt === at && p.mark === v && p.noRouteSince === null && p.state !== 'RUNNER_ACTIVE') return; // same quote as last time: nothing to store
    const runner = p.state === 'RUNNER_ACTIVE'; const rPeak = runner ? max(p.runnerPeak ?? 0n, v) : null;
    const dd = runner && rPeak! > 0n ? (1 - Number(v) / Number(rPeak)) * 100 : 0;
    const multiple = p.cost > 0n ? Number(v + p.proceeds) / Number(p.cost) : 0;
    await this.db.query(`update positions set mark_lamports = $2, mark_at = $12, mark_basis = $4, peak_mark_lamports = greatest(coalesce(peak_mark_lamports,0), $2), peak_multiple = greatest(coalesce(peak_multiple,0), $5::float8),
      runner_peak_lamports = coalesce($6, runner_peak_lamports), runner_max_dd_pct = greatest(runner_max_dd_pct, $7::float8), trail_pct = coalesce($8::float8, trail_pct), peak_liquidity_usd = greatest(coalesce(peak_liquidity_usd,0), coalesce($9::float8,0)),
      no_route_since = $10, updated_at = $3 where id = $1 and state = $11`,
    [p.id, v.toString(), now, basis, multiple, rPeak?.toString() ?? null, dd, extra.trailPct ?? null, extra.liquidityUsd ?? null, net === null ? p.noRouteSince ?? now : null, p.state, at]);
  }

  // ---------------------------------------------------------------- reads
  async live(accountId?: string): Promise<Pos[]> { return (await this.db.query(`select * from positions where ${LIVE} ${accountId ? 'and account_id = $1' : ''} order by id`, accountId ? [accountId] : [])).map(toPos); }
  async get(id: number): Promise<Pos | null> { const r = await this.db.query('select * from positions where id = $1', [id]); return r[0] ? toPos(r[0]) : null; }

  async portfolio(accountId: string): Promise<PortfolioDto> {
    const a = (await this.db.query('select * from accounts where id = $1', [accountId]))[0]; if (!a) throw new Error('Unknown account');
    const x = (await this.db.query(`select
      coalesce(sum(size_lamports) filter (where state = 'ENTRY_PENDING'),0)::text reserved, coalesce(sum(mark_lamports) filter (where ${LIVE}),0)::text marks, coalesce(sum(realized_lamports),0)::text realized, coalesce(sum(realized_usd),0) realized_usd,
      coalesce(sum(case when initial_raw > 0 then cost_lamports * held_raw / initial_raw else 0 end) filter (where ${LIVE}),0)::text basis, coalesce(sum(recovered_lamports),0)::text recovered,
      coalesce(sum(mark_lamports) filter (where state = 'RUNNER_ACTIVE'),0)::text runner, count(*) filter (where ${LIVE} and state <> 'ENTRY_PENDING')::int open, count(*) filter (where state in ('CLOSED','RUG_EXIT'))::int closed,
      count(*) filter (where state in ('CLOSED','RUG_EXIT') and realized_lamports > 0)::int wins, coalesce(sum(realized_lamports) filter (where state in ('CLOSED','RUG_EXIT') and realized_lamports > 0),0)::text win_sum,
      coalesce(sum(realized_lamports) filter (where state in ('CLOSED','RUG_EXIT') and realized_lamports <= 0),0)::text loss_sum, coalesce(sum(fees_lamports),0)::text fees, coalesce(sum(slippage_lamports),0)::text slip,
      count(*) filter (where state = 'RUG_EXIT')::int rugs, count(*) filter (where state = 'TRADE_FAILED')::int failed, avg(closed_at - opened_at) filter (where state in ('CLOSED','RUG_EXIT')) dur, count(*) filter (where ${LIVE} and no_route_since is not null)::int unpriced
      from positions where account_id = $1`, [accountId]))[0]!;
    const cash = big(a.cash_lamports); const initial = big(a.initial_lamports); const marks = big(x.marks); const equity = cash + marks; const peak = max(big(a.peak_equity_lamports), equity); const usd = this.solUsd();
    const unreal = toSol(marks) - Number(x.basis) / 1e9; const losses = x.closed - x.wins; const dd = peak > 0n ? (1 - Number(equity) / Number(peak)) * 100 : 0;
    return {
      accountId, initialSol: toSol(initial), availableSol: toSol(cash - big(x.reserved)), reservedSol: toSol(x.reserved), equitySol: toSol(equity), equityUsd: usd === null ? null : toSol(equity) * usd, peakEquitySol: toSol(peak), drawdownPct: dd, maxDrawdownPct: Math.max(dd, a.max_drawdown_pct),
      realizedSol: toSol(x.realized), realizedUsd: Number(x.realized_usd), unrealizedSol: unreal, unrealizedUsd: usd === null ? null : unreal * usd, recoveredSol: toSol(x.recovered), runnerValueSol: toSol(x.runner), openPositions: x.open, closedPositions: x.closed,
      winRate: x.closed ? x.wins / x.closed : null, avgWinSol: x.wins ? toSol(x.win_sum) / x.wins : null, avgLossSol: losses ? toSol(x.loss_sum) / losses : null, profitFactor: Number(x.loss_sum) < 0 ? Number(x.win_sum) / -Number(x.loss_sum) : null,
      returnPct: (Number(equity) / Number(initial) - 1) * 100, feesSol: toSol(x.fees), slippageSol: toSol(x.slip), rugLosses: x.rugs, failedTrades: x.failed, avgDurationMs: x.dur === null ? null : Number(x.dur), unpricedPositions: x.unpriced, solUsd: usd, ts: this.now(),
    };
  }

  async recordEquity(accountId: string): Promise<PortfolioDto> {
    const p = await this.portfolio(accountId);
    await this.db.query('update accounts set peak_equity_lamports = greatest(peak_equity_lamports, $2), max_drawdown_pct = greatest(max_drawdown_pct, $3) where id = $1', [accountId, toLamports(p.equitySol).toString(), p.drawdownPct]);
    await this.db.query('insert into equity_points (account_id, ts, equity, cash, drawdown_pct, sol_usd) values ($1,$2,$3,$4,$5,$6) on conflict do nothing', [accountId, p.ts, p.equitySol, p.availableSol + p.reservedSol, p.drawdownPct, p.solUsd]);
    return p;
  }

  async riskState(accountId: string, mint: string, creator: string | null) {
    const now = this.now(); const p = await this.portfolio(accountId);
    const x = (await this.db.query(`select coalesce(sum(greatest(cost_lamports - recovered_lamports, 0)) filter (where ${LIVE}),0)::text risk, count(*) filter (where ${LIVE})::int open, count(*) filter (where ${LIVE} and mint = $2)::int held,
      count(*) filter (where ${LIVE} and creator is not null and creator = $3)::int same_creator, max(closed_at) filter (where mint = $2) last_closed from positions where account_id = $1`, [accountId, mint, creator]))[0]!;
    // Loss limit uses settled sales and fees from the last 24 h, whichever position they belong to.
    const r = (await this.db.query(`select coalesce(sum((data->>'realized')::numeric),0)::text r from position_events e join positions p on p.id = e.position_id where p.account_id = $1 and e.ts > $2 and jsonb_typeof(e.data) = 'object'`, [accountId, now - 86_400_000]))[0]!;
    const last = await this.db.query(`select closed_at, (exit_reason like 'Stop loss%' or state = 'RUG_EXIT') loss from positions where account_id = $1 and state in ('CLOSED','RUG_EXIT') order by closed_at desc limit 2`, [accountId]);
    return { availableSol: p.availableSol, equitySol: p.equitySol, atRiskSol: toSol(x.risk), openPositions: x.open as number, realized24hSol: toSol(r.r), drawdownPct: p.drawdownPct, sameCreatorOpen: x.same_creator as number, alreadyHolding: x.held > 0, lastClosedAt: x.last_closed as number | null, lossPauseUntil: lossPauseUntil(last as { closed_at: number; loss: boolean }[]) };
  }

  /** Archives the account with its full history and opens a fresh one. Never deletes anything. */
  async reset(id: string, reason: string) {
    const now = this.now();
    if ((await this.live(id)).length) throw new Error('Close all open positions before resetting the paper account');
    await this.db.tx(async (q) => {
      const old = `${id}@${now}`;
      await q.query(`insert into accounts select $2, name || ' (archived)', 'archived', config, initial_lamports, cash_lamports, peak_equity_lamports, max_drawdown_pct, created_at, $3 from accounts where id = $1`, [id, old, now]);
      for (const t of ['positions', 'orders', 'ledger', 'equity_points']) await q.query(`update ${t} set account_id = $2 where account_id = $1`, [id, old]);
      const initial = toLamports(this.settings().initialBalanceSol).toString();
      await q.query('update accounts set initial_lamports = $2, cash_lamports = $2, peak_equity_lamports = $2, max_drawdown_pct = 0, created_at = $3 where id = $1', [id, initial, now]);
      await q.query(`insert into ledger (account_id, ts, kind, delta_lamports, balance_lamports, note) values ($1,$2,'INITIAL_DEPOSIT',$3,$3,$4)`, [id, now, initial, `Account reset by user: ${reason}. Previous history kept as ${old}`]);
    });
  }

  // ---------------------------------------------------------------- internals
  private async pay(q: Queryable, account: string, delta: bigint, kind: string, positionId: number, orderId: number, now: number) {
    if (delta === 0n) return;
    const r = (await q.query('update accounts set cash_lamports = cash_lamports + $2 where id = $1 returning cash_lamports', [account, delta.toString()]))[0]!;
    await q.query('insert into ledger (account_id, ts, kind, delta_lamports, balance_lamports, position_id, order_id) values ($1,$2,$3,$4,$5,$6,$7)', [account, now, kind, delta.toString(), String(r.cash_lamports), positionId, orderId]);
  }
  private async move(q: Queryable, p: Pick<Pos, 'id' | 'state'>, to: PositionState, kind: string, detail: string, data: unknown, now: number) {
    if (!(TERMINAL.includes(p.state) && p.state === to)) assertTransition(p.state === 'RUNNER_ACTIVE' && to === 'RUNNER_ACTIVE' ? 'EXITING' : p.state, to);
    await q.query('insert into position_events (position_id, ts, from_state, to_state, kind, detail, data) values ($1,$2,$3,$4,$5,$6,$7::jsonb)', [p.id, now, p.state, to, kind, detail, JSON.stringify(data)]);
  }
  private async closeOrder(q: Queryable, id: number, f: ReturnType<typeof simulateFill>, d: Quote | null, e: Quote | null, now: number) {
    const slim = (x: Quote | null) => x && { in: x.inRaw.toString(), out: x.outRaw.toString(), minOut: x.minOutRaw.toString(), impact: x.impact, route: x.route, at: x.at };
    await q.query(`update orders set status = $2, filled_at = $3, expected_out = $4, quoted_out = $5, filled_out = $6, fee_lamports = $7, slippage_lamports = $8, price_impact_pct = $9, quote = $10::jsonb, failure = $11 where id = $1`,
      [id, f.ok ? 'FILLED' : 'FAILED', now, d?.outRaw.toString() ?? null, e?.outRaw.toString() ?? null, f.ok ? f.out.toString() : null, f.fee.toString(), f.slippage.toString(), e?.impact == null ? null : e.impact * 100, JSON.stringify({ decision: slim(d), execution: slim(e) }), f.failure ? `${f.failure}: ${f.detail}` : null]);
  }
}

const max = (a: bigint, b: bigint) => (a > b ? a : b);
/** Cost not yet written off through earlier partial sales. */
export const remainingBasis = (p: Pick<Pos, 'cost' | 'initialRaw' | 'held'>) => (p.initialRaw > 0n ? p.cost - (p.cost * (p.initialRaw - p.held)) / p.initialRaw : 0n);

export function toDto(p: Pos, live: { exitability: number | null; verdict: PositionDto['securityVerdict']; lifecycle: PositionDto['lifecycle'] }): PositionDto {
  const ui = 10 ** p.decimals; const closed = TERMINAL.includes(p.state);
  return {
    id: p.id, accountId: p.accountId, mint: p.mint, symbol: p.symbol, pool: p.pool, dex: p.dex, strategy: p.strategy, state: p.state, recoveryPolicy: p.recoveryPolicy, runnerProfile: p.runnerProfile, openedAt: p.openedAt, closedAt: p.closedAt, sizeSol: toSol(p.size), costSol: toSol(p.cost),
    entryPriceSol: p.initialRaw > 0n ? toSol(p.size) / (Number(p.initialRaw) / ui) : null, initialTokens: Number(p.initialRaw) / ui, tokens: Number(p.held) / ui, proceedsSol: toSol(p.proceeds), recoveredSol: toSol(p.recovered), capitalAtRiskSol: closed || isRecovered(p.recovered, p.cost) ? 0 : toSol(p.cost - p.recovered),
    markSol: closed ? null : p.mark === null ? null : toSol(p.mark), markAt: p.markAt, markBasis: p.markBasis, multiple: p.cost > 0n ? Number((closed ? 0n : p.mark ?? 0n) + p.proceeds) / Number(p.cost) : null, peakMultiple: p.peakMultiple, peakValueSol: p.peakMark === null ? null : toSol(p.peakMark), runnerPeakSol: p.runnerPeak === null ? null : toSol(p.runnerPeak),
    runnerDrawdownPct: p.state === 'RUNNER_ACTIVE' && p.runnerPeak && p.mark !== null ? Math.max(0, (1 - Number(p.mark) / Number(p.runnerPeak)) * 100) : p.runnerStartedAt ? p.runnerMaxDd : null, runnerStartedAt: p.runnerStartedAt, runnerRealizedSol: toSol(p.runnerProceeds), trailPct: p.trailPct, exitability: live.exitability, securityVerdict: live.verdict,
    realizedSol: toSol(p.realized), unrealizedSol: closed || p.mark === null ? null : toSol(p.mark - remainingBasis(p)), feesSol: toSol(p.fees), slippageSol: toSol(p.slippage), exitReason: p.exitReason, lifecycle: live.lifecycle, entry: p.entry,
  };
}
