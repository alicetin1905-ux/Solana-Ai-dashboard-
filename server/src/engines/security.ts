import type { CreatorProfile, Exitability, Frame, SecurityCheck, SecurityReport, Severity, Verdict, WalletLink } from '../../../shared/types.ts';
import type { MintInfo } from '../adapters/rpc.ts';
import type { RugMarket, RugReport } from '../adapters/rugcheck.ts';
import { clamp, fmt, isAddress } from '../core/util.ts';
import { withdrawnPct } from './market.ts';

export interface Fetched<T> { data: T | null; ok: boolean; at: number | null; error?: string }
/** How many collapsed tokens we remember, and how many of them share this creator or its linked wallets. */
export interface RugMemory { known: number; creatorTokens: number; wallets: number }
export interface SecurityInput {
  memory?: RugMemory;
  mint: string; now: number; pool: string | null; frame: Frame | null; history: Frame[];
  onchain: Fetched<MintInfo>; rug: Fetched<RugReport>; exit: Exitability | null; creator: CreatorProfile | null; links: WalletLink[]; hasSocials: boolean;
  /** Age of the token; null = unknown, which is treated like a young token. */
  ageMs: number | null;
}

const PROGRAMS: Record<string, string> = { TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA: 'SPL Token', TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb: 'Token-2022' };
const NULL_KEY = '11111111111111111111111111111111';
const live = (x: unknown): x is string => isAddress(x) && x !== NULL_KEY;

type Finding = Pick<SecurityCheck, 'status' | 'severity' | 'detail' | 'penalty'>;
const ok = (detail: string): Finding => ({ status: 'ok', severity: 'info', detail, penalty: 0 });
const warn = (severity: Severity, detail: string, penalty: number): Finding => ({ status: 'warn', severity, detail, penalty });
const fail = (severity: Severity, detail: string, penalty: number): Finding => ({ status: 'fail', severity, detail, penalty });
const unknown = (detail: string, penalty = 0): Finding => ({ status: 'unknown', severity: 'info', detail, penalty });

/** Each Token-2022 extension is judged on what it can actually do to a holder. */
export function assessExtension(name: string, state: Record<string, any> = {}): Finding {
  switch (name) {
    case 'permanentDelegate': return live(state.delegate) ? fail('critical', `Permanent delegate ${state.delegate} can move or burn any holder's tokens`, 100) : ok('Permanent delegate is unset');
    case 'transferHook': return live(state.programId) ? fail('critical', `Transfer hook program ${state.programId} can block sells`, 100)
      : live(state.authority) ? warn('high', 'Transfer hook is empty but its authority can still install one', 25) : ok('Transfer hook is empty and cannot be changed');
    case 'nonTransferable': return fail('critical', 'Token cannot be transferred', 100);
    case 'defaultAccountState': return state.accountState === 'frozen' ? fail('critical', 'New token accounts start frozen', 100) : ok('New token accounts start active');
    case 'pausableConfig': return live(state.authority) || state.paused ? fail('critical', 'All transfers can be paused by an authority', 100) : ok('Pause authority is unset');
    case 'transferFeeConfig': {
      const bps = Number(state.newerTransferFee?.transferFeeBasisPoints ?? state.olderTransferFee?.transferFeeBasisPoints ?? 0);
      if (bps >= 1000) return fail('critical', `Transfer fee is ${bps / 100}%`, 100);
      if (live(state.transferFeeConfigAuthority)) return fail('high', `Transfer fee is ${bps / 100}% and can be raised by an authority`, 35);
      return bps > 0 ? warn('medium', `Fixed transfer fee of ${bps / 100}%`, 10) : ok('Transfer fee is zero and fixed');
    }
    case 'mintCloseAuthority': return live(state.closeAuthority) ? warn('low', 'Mint can be closed once supply is zero', 3) : ok('No mint close authority');
    case 'interestBearingConfig': case 'scaledUiAmountConfig': return warn('low', `${name}: displayed balances can differ from raw balances`, 4);
    case 'confidentialTransferMint': case 'confidentialTransferFeeConfig': return warn('low', `${name}: transfers may hide amounts`, 5);
    case 'metadataPointer': case 'tokenMetadata': case 'groupPointer': case 'groupMemberPointer': case 'tokenGroup': case 'tokenGroupMember': case 'immutableOwner':
      return ok(`${name} carries no transfer risk`);
    default: return warn('medium', `Unrecognised extension "${name}"`, 15);
  }
}

/** Holders excluding pools, curves and lockers. RugCheck labels known programs; pool vault owners come from its market list. */
export function externalHolders(r: RugReport) {
  const infra = new Set<string>();
  for (const [k, v] of Object.entries(r.knownAccounts ?? {})) if (/AMM|LOCKER|POOL|VAULT/i.test(`${v.type} ${v.name}`)) infra.add(k);
  for (const m of r.markets ?? []) for (const a of [m.pubkey, m.liquidityA, m.liquidityB]) infra.add(a);
  return (r.topHolders ?? []).filter((h) => !infra.has(h.owner) && !infra.has(h.address));
}
const pickMarket = (r: RugReport, pool: string | null): RugMarket | null => (r.markets ?? []).find((m) => m.pubkey === pool) ?? null;
const FULL_RANGE = /pump_fun|raydium|cpmm|damm|meteora$|fluxbeam/i;
const CONCENTRATED = /clmm|dlmm|whirlpool|orca|concentrated/i;

const YOUNG_MS = 7 * 86_400_000;

export function evaluateSecurity(i: SecurityInput): SecurityReport {
  const checks: SecurityCheck[] = [];
  const add = (id: string, label: string, f: Finding, evidence: SecurityCheck['evidence'], source: string, observedAt: number | null, required = false) => { checks.push({ id, label, ...f, evidence, source, observedAt, required }); };
  const oc = i.onchain.data; const rug = i.rug.data; const f = i.frame;
  const RPC = 'solana-rpc'; const RC = 'rugcheck'; const MK = 'market data'; const JP = 'jupiter';

  add('mint_authority', 'Mint authority', !oc ? unknown('Mint account could not be read') : live(oc.mintAuthority) ? fail('critical', `${oc.mintAuthority} can create unlimited new supply`, 100) : ok('Revoked: supply cannot be increased'), 'verified', RPC, i.onchain.at, true);
  add('freeze_authority', 'Freeze authority', !oc ? unknown('Mint account could not be read') : live(oc.freezeAuthority) ? fail('critical', `${oc.freezeAuthority} can freeze holder accounts and block sells`, 100) : ok('Revoked: accounts cannot be frozen'), 'verified', RPC, i.onchain.at, true);
  add('token_program', 'Token program', !oc ? unknown('Mint account could not be read') : PROGRAMS[oc.program] ? ok(PROGRAMS[oc.program]!) : fail('critical', `Unexpected owner program ${oc.program}`, 100), 'verified', RPC, i.onchain.at, true);
  for (const e of oc?.extensions ?? []) add(`ext_${e.extension}`, `Extension: ${e.extension}`, assessExtension(e.extension, e.state), 'verified', RPC, i.onchain.at);

  add('metadata', 'Metadata mutability', !rug?.tokenMeta ? unknown('No metadata report') : rug.tokenMeta.mutable ? warn('low', 'Name, image and links can still be changed', 4) : ok('Metadata is immutable'), 'reported', RC, i.rug.at);
  add('socials', 'Social links', i.hasSocials ? ok('Links are published (content not verified)') : warn('low', 'No website or social links found', 3), 'reported', 'dexscreener/jupiter', f?.ts ?? null);
  if (rug) add('known_rug', 'Known rug flag', rug.rugged ? fail('critical', 'RugCheck has marked this token as rugged', 100) : ok('Not marked as rugged'), 'reported', RC, i.rug.at);

  // --- distribution
  const supply = Number(oc?.supply ?? rug?.token?.supply ?? 0);
  const holders = rug?.topHolders ? externalHolders(rug) : null;
  if (!holders?.length || !rug) add('holders', 'Top-10 concentration', unknown('No holder distribution available'), 'reported', RC, i.rug.at, true);
  else {
    const top10 = holders.slice(0, 10).reduce((a, h) => a + h.pct, 0); const top1 = Math.max(...holders.map((h) => h.pct));
    add('holders', 'Top-10 concentration', top10 > 70 ? fail('critical', `Top 10 wallets hold ${fmt(top10)}% (pools excluded)`, 60) : top10 > 45 ? fail('high', `Top 10 wallets hold ${fmt(top10)}% (pools excluded)`, 30) : top10 > 28 ? warn('medium', `Top 10 wallets hold ${fmt(top10)}% (pools excluded)`, 12) : ok(`Top 10 wallets hold ${fmt(top10)}% (pools excluded)`), 'reported', RC, i.rug.at, true);
    add('top_holder', 'Largest holder', top1 > 40 ? fail('critical', `One wallet holds ${fmt(top1)}%`, 60) : top1 > 15 ? fail('high', `One wallet holds ${fmt(top1)}%`, 25) : top1 > 7 ? warn('medium', `One wallet holds ${fmt(top1)}%`, 8) : ok(`Largest wallet holds ${fmt(top1)}%`), 'reported', RC, i.rug.at);
  }
  if (rug) {
    const cb = rug.creatorBalance === null || !supply ? null : rug.creatorBalance / supply * 100;
    add('creator_allocation', 'Creator allocation', cb === null ? unknown('Creator balance unavailable', 2) : cb > 15 ? fail('high', `Creator holds ${fmt(cb)}%`, 30) : cb > 5 ? warn('medium', `Creator holds ${fmt(cb)}%`, 10) : ok(`Creator holds ${fmt(cb)}%`), 'reported', RC, i.rug.at);
    const ins = supply ? (rug.insiderNetworks ?? []).reduce((a, n) => a + n.currentHolding, 0) / supply * 100 : 0;
    add('insiders', 'Suspected insider clusters', ins > 35 ? fail('high', `Transfer-linked clusters hold about ${fmt(ins)}%`, 30) : ins > 12 ? warn('medium', `Transfer-linked clusters hold about ${fmt(ins)}%`, 12) : ok(`Transfer-linked clusters hold about ${fmt(ins)}%; ${rug.graphInsidersDetected} wallet(s) flagged`), 'suspected', RC, i.rug.at);
    for (const r of (rug.risks ?? []).filter((x) => /rug|copycat|honeypot|scam/i.test(x.name))) add(`rc_${r.name.toLowerCase().replace(/\W+/g, '_')}`, r.name, r.level === 'danger' ? fail('high', r.description, 30) : warn('medium', r.description, 10), 'reported', RC, i.rug.at);
  }

  // --- pool
  const m = rug ? pickMarket(rug, i.pool) : null;
  const lp = m?.lp?.lpLockedPct; const young = i.ageMs === null || i.ageMs < YOUNG_MS;
  add('lp_lock', 'Liquidity lock', !m || lp === undefined ? unknown('No LP ownership data for this pool; not assumed to be locked', 22)
    : CONCENTRATED.test(m.marketType) && !FULL_RANGE.test(m.marketType.replace(/clmm|dlmm/i, '')) ? (young ? fail('high', `${m.marketType}: concentrated positions of a token under 7 days old can be withdrawn by their owners`, 25) : warn('medium', `${m.marketType}: concentrated positions can be withdrawn by their owners`, 12))
      : m.marketType === 'pump_fun' ? ok('Bonding curve: reserves are held by the launch program until migration')
        : lp >= 90 ? ok(`${fmt(lp)}% of LP reported burned or locked`) : lp >= 50 ? warn('medium', `Only ${fmt(lp)}% of LP reported burned or locked`, 15) : fail(young ? 'critical' : 'high', `Only ${fmt(lp)}% of LP reported burned or locked: liquidity can be withdrawn${young ? ', and the token is under 7 days old' : ''}`, young ? 70 : 35), 'reported', RC, i.rug.at);
  const liq = f?.liquidityUsd ?? null;
  add('liquidity', 'Pool liquidity', liq === null ? unknown('Liquidity not reported') : liq < 3000 ? fail('critical', `Only $${fmt(liq, 0)}`, 60) : liq < 10_000 ? fail('high', `Only $${fmt(liq, 0)}`, 25) : liq < 25_000 ? warn('low', `$${fmt(liq, 0)}`, 6) : ok(`$${fmt(liq, 0)}`), 'derived', MK, f?.ts ?? null, true);
  const recent = i.history.filter((x) => x.ts >= i.now - 30 * 60_000 && x.liquidityUsd !== null);
  if (liq !== null && recent.length >= 3) {
    const drop = withdrawnPct(i.history, i.now - 30 * 60_000) ?? 0;
    add('liquidity_trend', 'Liquidity withdrawal', drop >= 45 ? fail('critical', `${fmt(drop)}% of liquidity withdrawn within 30 minutes (price moves excluded)`, 70) : drop >= 22 ? warn('high', `${fmt(drop)}% of liquidity withdrawn within 30 minutes (price moves excluded)`, 18) : ok('No significant withdrawal in the last 30 minutes'), 'derived', MK, f!.ts);
  }
  if (liq !== null && f?.mcapUsd) {
    const r = liq / f.mcapUsd * 100;
    // A huge value nobody stands behind: most of the supply sits outside the pool, and one sale can empty it. A stop loss cannot help then.
    add('mcap_support', 'Liquidity behind market cap', r < 1.5 && !i.hasSocials ? fail('high', `Liquidity is only ${fmt(r)}% of market cap and nobody publishes a website or social link: the valuation looks made up`, 35) : r < 1.5 ? warn('high', `Liquidity is ${fmt(r)}% of market cap: the valuation cannot be realised`, 15) : r < 4 ? warn('low', `Liquidity is ${fmt(r)}% of market cap`, 5) : ok(`Liquidity is ${fmt(r)}% of market cap`), 'derived', MK, f.ts);
  }

  // --- sellability
  const x = i.exit;
  add('sell_route', 'Sell route', !x || x.sellRouteAvailable === null ? unknown('No sell quote obtained') : x.sellRouteAvailable ? ok('A sell quote exists (indicative: not a landed transaction)') : fail('critical', 'No sell route: tokens could not be sold', 100), 'derived', JP, x?.ts ?? null, true);
  if (x && x.roundTripLossPct !== null) {
    const l = x.roundTripLossPct;
    add('round_trip', 'Round-trip loss', l > 35 ? fail('critical', `${fmt(l)}% lost buying and selling at once`, 60) : l > 12 ? warn('high', `${fmt(l)}% lost buying and selling at once`, 18) : l > 6 ? warn('low', `${fmt(l)}% lost buying and selling at once`, 5) : ok(`${fmt(l)}% lost buying and selling at once`), 'derived', JP, x.ts);
  }
  if (f && f.buys1h !== null && f.sells1h !== null) {
    add('observed_sells', 'Observed sells', f.buys1h >= 30 && f.sells1h === 0 ? fail('critical', `${f.buys1h} buys and no sells in the last hour: honeypot pattern`, 80) : f.buys1h >= 50 && f.sells1h / f.buys1h < 0.05 ? warn('high', `Only ${f.sells1h} sells against ${f.buys1h} buys in the last hour`, 20) : ok(`${f.sells1h} sells and ${f.buys1h} buys in the last hour`), 'suspected', MK, f.ts);
  }
  if (f && f.traders5m !== null && f.buys5m !== null && f.sells5m !== null && f.buys5m + f.sells5m >= 40) {
    const per = (f.buys5m + f.sells5m) / Math.max(1, f.traders5m);
    add('wash', 'Wash-trading pattern', per > 10 ? fail('high', `${fmt(per)} trades per wallet in five minutes`, 25) : per > 5 ? warn('medium', `${fmt(per)} trades per wallet in five minutes`, 10) : ok(`${fmt(per)} trades per wallet in five minutes`), 'suspected', MK, f.ts);
  }

  // --- people
  const c = i.creator;
  if (c?.score !== null && c?.score !== undefined) add('creator_history', 'Creator history', c.score < 20 ? fail('high', c.evidence.join('; '), 25) : c.score < 45 ? warn('medium', c.evidence.join('; '), 10) : ok(c.evidence.join('; ') || 'No adverse history found'), 'suspected', 'creator intelligence', c.ts);
  else add('creator_history', 'Creator history', unknown('Creator profile not available', 4), 'suspected', 'creator intelligence', null);
  const mem = i.memory;
  if (mem) add('rug_memory', 'Seen in an earlier collapse', mem.creatorTokens ? fail('high', `The same creator made ${mem.creatorTokens} token(s) that collapsed while this lab was watching`, 30)
    : mem.wallets ? warn('medium', `${mem.wallets} linked wallet(s) were also linked to a token that collapsed`, 12) : ok(`No match with the ${mem.known} collapsed token(s) this lab remembers`), 'suspected', 'own observations', i.now);
  const bundle = i.links.filter((l) => l.kind === 'same_slot_launch_buy');
  if (bundle.length) {
    const n = new Set(bundle.flatMap((l) => [l.a, l.b])).size;
    add('bundle', 'Launch bundle pattern', n >= 6 ? warn('high', `${n} early wallets bought in the same slot`, 15) : warn('low', `${n} early wallets bought in the same slot`, 5), 'suspected', RPC, bundle[0]!.ts);
  }

  const score = Math.round(clamp(100 - checks.reduce((a, k) => a + k.penalty, 0), 0, 100));
  const critical = checks.filter((k) => k.status === 'fail' && k.severity === 'critical');
  const high = checks.filter((k) => k.status === 'fail');
  const missing = checks.filter((k) => k.status === 'unknown');
  const requiredMissing = missing.filter((k) => k.required);
  const degraded = !i.onchain.ok || !i.rug.ok;

  let verdict: Verdict; let reason: string | null = null;
  if (critical.length) { verdict = 'REJECT'; reason = critical.map((k) => `${k.label}: ${k.detail}`).join('; '); }
  else if (degraded) { verdict = 'DATA_DEGRADED'; reason = `Source failure: ${[!i.onchain.ok && `solana-rpc (${i.onchain.error})`, !i.rug.ok && `rugcheck (${i.rug.error})`].filter(Boolean).join(', ')}`; }
  else if (requiredMissing.length) { verdict = 'UNKNOWN'; reason = `Required data missing: ${requiredMissing.map((k) => k.label).join(', ')}`; }
  else if (score < 40) { verdict = 'REJECT'; reason = `Accumulated risk (score ${score}/100): ${high.map((k) => `${k.label}: ${k.detail}`).join('; ') || 'many smaller warnings'}`; }
  else verdict = score >= 80 && !high.length ? 'PASS' : 'CAUTION';

  const order: Severity[] = ['info', 'low', 'medium', 'high', 'critical'];
  return {
    mint: i.mint, ts: i.now, verdict, score, checks, rejectionReason: reason,
    severity: checks.filter((k) => k.status === 'warn' || k.status === 'fail').reduce<Severity>((a, k) => (order.indexOf(k.severity) > order.indexOf(a) ? k.severity : a), 'info'),
    confidence: Math.round((checks.length - missing.length) / checks.length * (degraded ? 50 : 100)) / 100,
    verifiedFacts: checks.filter((k) => k.evidence === 'verified' && k.status !== 'unknown').map((k) => `${k.label}: ${k.detail}`),
    suspected: checks.filter((k) => k.evidence === 'suspected' && (k.status === 'warn' || k.status === 'fail')).map((k) => `${k.label}: ${k.detail}`),
    missing: missing.map((k) => `${k.label}: ${k.detail}`),
    sources: [{ name: 'solana-rpc', ok: i.onchain.ok, at: i.onchain.at, error: i.onchain.error }, { name: 'rugcheck', ok: i.rug.ok, at: i.rug.at, error: i.rug.error }, { name: 'market data', ok: !!f, at: f?.ts ?? null }, { name: 'jupiter quote', ok: !!x && x.sellRouteAvailable !== null, at: x?.ts ?? null }],
  };
}
