import type { Settings } from '../config/settings.ts';
import type { Quote } from '../adapters/jupiter.ts';
import { hash01, toLamports } from '../core/util.ts';

export type ExecSettings = Pick<Settings, 'slippageToleranceBps' | 'extraSlippageBps' | 'baseFeeSol' | 'priorityFeeSol' | 'ataRentSol' | 'txFailurePct' | 'maxQuoteAgeMs'>;
export type FailureCode = 'NO_ROUTE' | 'SLIPPAGE_EXCEEDED' | 'TX_NOT_LANDED' | 'STALE_QUOTE';
export interface Fill { ok: boolean; out: bigint; fee: bigint; slippage: bigint; failure: FailureCode | null; detail: string }

export const bpsCut = (x: bigint, bps: number) => (x * BigInt(10_000 - Math.round(bps))) / 10_000n;
export const txFee = (s: ExecSettings) => toLamports(s.baseFeeSol + s.priorityFeeSol);

/**
 * Turns two real quotes into a paper fill:
 *   decision quote -> latency -> execution quote -> adverse-selection haircut -> slippage-tolerance check.
 * Fees are charged on failed transactions too. The random landing failure is derived from the order key, so it is reproducible.
 * `slippage` is the shortfall against the decision quote in output units.
 */
export function simulateFill(decision: Quote | null, exec: Quote | null, s: ExecSettings, orderKey: string, now: number, side: 'buy' | 'sell'): Fill {
  const fee = txFee(s); const none = { ok: false, out: 0n, slippage: 0n };
  if (!decision || !exec) return { ...none, fee: 0n, failure: 'NO_ROUTE', detail: decision ? 'Route disappeared before execution' : 'No route for this trade' };
  if (now - exec.at > s.maxQuoteAgeMs) return { ...none, fee: 0n, failure: 'STALE_QUOTE', detail: `Execution quote is ${now - exec.at} ms old` };
  if (hash01(orderKey) * 100 < s.txFailurePct) return { ...none, fee, failure: 'TX_NOT_LANDED', detail: 'Simulated network failure: transaction did not land, fee lost' };
  const out = bpsCut(exec.outRaw, s.extraSlippageBps);
  const min = bpsCut(decision.outRaw, s.slippageToleranceBps);
  if (out < min) return { ...none, fee, failure: 'SLIPPAGE_EXCEEDED', detail: `Price moved ${(Number(decision.outRaw - out) / Number(decision.outRaw) * 100).toFixed(2)}% against the order during latency, tolerance is ${s.slippageToleranceBps / 100}%` };
  return { ok: true, out, fee: side === 'buy' ? fee + toLamports(s.ataRentSol) : fee, slippage: decision.outRaw > out ? decision.outRaw - out : 0n, failure: null, detail: 'Filled at the post-latency quote less haircut' };
}
