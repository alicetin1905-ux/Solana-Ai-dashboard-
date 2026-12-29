import { env } from '../config/env.ts';
import { Source } from '../core/http.ts';
import { PRIORITY } from '../core/limiter.ts';

/** Read-only Solana JSON-RPC. No method that sends or simulates a transaction is wrapped here, by design. */
export const rpc = new Source('solana-rpc', env.rpcRpm, true);

async function call<T>(method: string, params: unknown[], priority: number, maxWaitMs = 30_000): Promise<T> {
  const r = await rpc.json<{ result?: T; error?: { code: number; message: string } }>(env.rpcUrl, { priority, maxWaitMs, init: { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) } });
  if (r.error || r.result === undefined) { const m = `${method}: ${r.error?.message ?? 'no result'}`; rpc.fail(m); throw new Error(m); }
  return r.result;
}

export interface MintInfo { mintAuthority: string | null; freezeAuthority: string | null; decimals: number; supply: string; program: string; extensions: { extension: string; state?: Record<string, unknown> }[]; slot: number }
export async function mintInfo(mint: string): Promise<MintInfo | null> {
  const r = await call<{ context: { slot: number }; value: null | { owner: string; data: { parsed?: { type: string; info: any } } } }>('getAccountInfo', [mint, { encoding: 'jsonParsed', commitment: 'confirmed' }], PRIORITY.security);
  const info = r.value?.data?.parsed;
  if (!r.value || info?.type !== 'mint') return null;
  return { mintAuthority: info.info.mintAuthority ?? null, freezeAuthority: info.info.freezeAuthority ?? null, decimals: info.info.decimals, supply: info.info.supply, program: r.value.owner, extensions: info.info.extensions ?? [], slot: r.context.slot };
}

/** Token balances of up to 100 vaults in one call. null = account missing or not a token account. */
export async function tokenAmounts(accounts: string[], priority: number = PRIORITY.mark): Promise<(bigint | null)[]> {
  const r = await call<{ value: (null | { data: { parsed?: { type: string; info: { tokenAmount?: { amount: string } } } } })[] }>('getMultipleAccounts', [accounts, { encoding: 'jsonParsed', commitment: 'confirmed' }], priority);
  return r.value.map((v) => { const a = v?.data?.parsed?.info?.tokenAmount?.amount; return a === undefined ? null : BigInt(a); });
}

export interface SigInfo { signature: string; slot: number; blockTime: number | null; err: unknown }
export const signatures = (address: string, limit = 1000, before?: string) =>
  call<SigInfo[]>('getSignaturesForAddress', [address, { limit, commitment: 'confirmed', ...(before ? { before } : {}) }], PRIORITY.enrich, 60_000);

export interface ParsedTx {
  slot: number; blockTime: number | null;
  meta: null | { err: unknown; fee: number; preBalances: number[]; postBalances: number[]; preTokenBalances?: TokenBal[]; postTokenBalances?: TokenBal[]; innerInstructions?: { instructions: Ix[] }[] };
  transaction: { message: { accountKeys: { pubkey: string; signer: boolean }[]; instructions: Ix[] } };
}
interface TokenBal { mint: string; owner?: string; uiTokenAmount: { amount: string; uiAmount: number | null } }
interface Ix { program?: string; parsed?: { type: string; info: Record<string, any> } }
export const transaction = (sig: string) => call<ParsedTx | null>('getTransaction', [sig, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }], PRIORITY.enrich, 60_000);

/** Net change of one mint for one owner in a transaction, in UI units. */
export function tokenDelta(tx: ParsedTx, owner: string, mint: string): number {
  const sum = (l?: TokenBal[]) => (l ?? []).filter((b) => b.owner === owner && b.mint === mint).reduce((a, b) => a + (b.uiTokenAmount.uiAmount ?? 0), 0);
  return sum(tx.meta?.postTokenBalances) - sum(tx.meta?.preTokenBalances);
}

/** Largest plain SOL transfer into `wallet` in this transaction. */
export function solFunder(tx: ParsedTx, wallet: string): { from: string; lamports: number } | null {
  const all = [...tx.transaction.message.instructions, ...(tx.meta?.innerInstructions ?? []).flatMap((i) => i.instructions)];
  let best: { from: string; lamports: number } | null = null;
  for (const i of all) {
    if (i.program !== 'system' || !['transfer', 'createAccount', 'transferWithSeed'].includes(i.parsed?.type ?? '')) continue;
    const inf = i.parsed!.info;
    const to = inf.destination ?? inf.newAccount;
    if (to === wallet && inf.source !== wallet && (!best || inf.lamports > best.lamports)) best = { from: inf.source, lamports: inf.lamports };
  }
  return best;
}
