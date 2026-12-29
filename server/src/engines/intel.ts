import type { CreatorProfile, Exitability, WalletLink } from '../../../shared/types.ts';
import { gecko, gtTrades } from '../adapters/geckoterminal.ts';
import { quote } from '../adapters/jupiter.ts';
import { mintInfo, signatures, solFunder, tokenDelta, type ParsedTx, transaction } from '../adapters/rpc.ts';
import { rugReport, type RugReport } from '../adapters/rugcheck.ts';
import type { AgentRuntime } from '../agents/runtime.ts';
import type { Settings } from '../config/settings.ts';
import type { EventLog } from '../core/events.ts';
import { PRIORITY } from '../core/limiter.ts';
import { log } from '../core/log.ts';
import { errMsg, fmt, SOL_MINT, toLamports, toSol } from '../core/util.ts';
import type { Db } from '../db/client.ts';
import { scoreCreator } from './creatorScore.ts';
import { buildLadder, type Curve, exitScore, fitCurve, LADDER_SIZES } from './exitModel.ts';
import { growthPct } from './market.ts';
import { RUG_REASON } from '../execution/runner.ts';
import { evaluateSecurity, externalHolders, type Fetched, type RugMemory } from './security.ts';
import { isPriceUsable } from '../learning/missed.ts';
import { classifyWallet, isProven, walletStats } from './walletStats.ts';
import type { TokenState, Universe } from './universe.ts';

const attempt = async <T>(p: Promise<T | null>): Promise<Fetched<T>> => { try { return { data: await p, ok: true, at: Date.now() }; } catch (e) { return { data: null, ok: false, at: null, error: errMsg(e) }; } };

/** Collects evidence from every source and hands it to the pure scoring functions. */
export class Intel {
  readonly curves = new Map<string, { curve: Curve; at: number }>();
  private readonly creatorPct = new Map<string, { first: number; last: number }>();
  readonly lpLocked = new Map<string, number | null>();

  constructor(private readonly db: Db, private readonly u: Universe, private readonly agents: AgentRuntime, private readonly events: EventLog, private readonly settings: () => Readonly<Settings>) {}

  /** Full security pass. Quotes are skipped when a critical failure already decides the verdict. */
  async analyse(t: TokenState): Promise<void> {
    const m = t.meta; const s = this.settings(); t.analysing = true;
    try {
      this.agents.state('security', 'Researching', `Collecting evidence on ${m.symbol}`);
      const [onchain, rug] = await Promise.all([attempt(mintInfo(m.mint)), attempt(rugReport(m.mint))]);
      if (onchain.data) { m.decimals = onchain.data.decimals; m.tokenProgram = onchain.data.program; }
      if (rug.data) await this.absorbRug(t, rug.data);
      await this.profileCreator(t, rug.data);
      const links = await this.links(m.mint);
      const memory = await this.rugMemory(m.mint, m.creator, rug.data, links);
      const evaluate = () => evaluateSecurity({ mint: m.mint, memory, now: Date.now(), pool: m.poolAddress, frame: t.frames.at(-1) ?? null, history: t.frames, onchain, rug, exit: t.exit, creator: t.creator, links, hasSocials: m.links.length > 0, ageMs: (() => { const born = m.createdAt ?? m.poolCreatedAt; return born === null ? null : Date.now() - born; })() });
      let r = evaluate();
      const decided = r.checks.some((c) => c.status === 'fail' && c.severity === 'critical' && c.id !== 'sell_route' && c.id !== 'round_trip');
      if (!decided && m.decimals !== null) {
        t.exit = await this.exitability(t, s.entrySizeSol, null, false).catch((e: unknown) => { log.warn({ mint: m.mint, err: errMsg(e) }, 'exit quote failed'); return null; });
        r = evaluate();
      }
      const prev = t.security; t.security = r; t.deepAt = Date.now(); this.agents.did('security');
      await this.db.query('insert into security_reports (mint, ts, verdict, score, report) values ($1,$2,$3,$4,$5::jsonb)', [m.mint, r.ts, r.verdict, r.score, JSON.stringify(r)]);
      if (RUG_REASON.test(r.rejectionReason ?? '')) await this.rememberRug(m.mint, m.creator, r.rejectionReason!, rug.data);
      const veto = r.verdict !== 'PASS' && !(r.verdict === 'CAUTION' && s.allowCaution);
      if (prev?.verdict !== r.verdict || veto) this.agents.report('security', { state: veto ? 'Vetoing' : 'Analyzing', task: `Security review of ${m.symbol}`, mint: m.mint, to: 'risk', decision: veto ? 'VETO' : r.verdict, confidence: r.confidence, conclusion: `${r.verdict} (${r.score}/100)${r.rejectionReason ? `: ${r.rejectionReason}` : ''}`, refs: r.sources.filter((x) => x.ok).map((x) => x.name) });
      if (prev && prev.verdict !== 'REJECT' && r.verdict === 'REJECT') this.events.emit(this.u.held.has(m.mint) ? 'critical' : 'warn', 'SECURITY_DOWNGRADE', `${m.symbol} went from ${prev.verdict} to REJECT: ${r.rejectionReason}`, m.mint);
    } finally { t.analysing = false; }
  }

  private async absorbRug(t: TokenState, r: RugReport) {
    const m = t.meta; if (r.creator) m.creator ??= r.creator;
    const market = r.markets?.find((x) => x.pubkey === m.poolAddress);
    this.lpLocked.set(m.mint, market?.lp?.lpLockedPct ?? null);
    const now = Date.now();
    if (!t.persisted) return; // pools reference tokens; stored on the next pass
    for (const x of (r.markets ?? []).slice(0, 5)) {
      const base = x.mintA === m.mint;
      await this.db.query('insert into pools (address, mint, dex, quote_mint, base_vault, quote_vault, lp_locked_pct, updated_at) values ($1,$2,$3,$4,$5,$6,$7,$8) on conflict (address) do update set lp_locked_pct = excluded.lp_locked_pct, updated_at = excluded.updated_at',
        [x.pubkey, m.mint, x.marketType, base ? x.mintB : x.mintA, base ? x.liquidityA : x.liquidityB, base ? x.liquidityB : x.liquidityA, x.lp?.lpLockedPct ?? null, now]);
    }
    const supply = r.token?.supply;
    if (r.creatorBalance !== null && supply) {
      const pct = r.creatorBalance / supply * 100; const c = this.creatorPct.get(m.mint) ?? { first: pct, last: pct }; const before = c.last; c.last = pct; c.first = Math.max(c.first, pct); this.creatorPct.set(m.mint, c);
      if (before - pct > 1) this.events.emit(this.u.held.has(m.mint) ? 'critical' : 'warn', 'CREATOR_SELL', `${m.symbol}: creator balance fell from ${fmt(before)}% to ${fmt(pct)}% of supply`, m.mint, { before, now: pct });
    }
    const clusters: [string, number, string][] = (r.insiderNetworks ?? []).map((n) => [n.id, n.activeAccounts, n.type]);
    for (const [id, n, type] of clusters.slice(0, 10)) if (m.creator) await this.link({ a: m.creator, b: `cluster:${id}`, mint: m.mint, kind: 'rugcheck_insider_network', classification: 'WEAK_CORRELATION', evidence: `RugCheck groups ${n} wallets through ${type} links; it does not show that the creator controls them`, ts: now });
  }

  /** Stores who was behind a collapsed token. Ordinary large holders are left out: they are often bots that buy everything. */
  async rememberRug(mint: string, creator: string | null, evidence: string, r: RugReport | null = null) {
    const people = new Map<string, string>(); for (const h of r ? externalHolders(r) : []) if (h.insider) people.set(h.owner, 'insider');
    for (const l of await this.links(mint)) if (l.kind === 'creator_distribution') people.set(l.b, 'creator_distribution');
    if (creator) people.set(creator, 'creator');
    for (const [wallet, role] of [...people].slice(0, 60)) await this.db.query('insert into rug_wallets (wallet, mint, role, ts, evidence) values ($1,$2,$3,$4,$5) on conflict do nothing', [wallet, mint, role, Date.now(), evidence.slice(0, 300)]);
  }
  /** Compares the people behind this token with those behind tokens this lab saw collapse. */
  async rugMemory(mint: string, creator: string | null, r: RugReport | null, links: WalletLink[]): Promise<RugMemory> {
    const others = new Set([...(r ? externalHolders(r).filter((h) => h.insider).map((h) => h.owner) : []), ...links.filter((l) => l.kind === 'creator_distribution').map((l) => l.b)]); if (creator) others.delete(creator);
    const rows = await this.db.query('select wallet, mint, role from rug_wallets where mint <> $1 and wallet = any($2::text[])', [mint, [...others, ...(creator ? [creator] : [])]]);
    const known = (await this.db.query('select count(distinct mint)::int n from rug_wallets'))[0]!.n as number;
    return { known, creatorTokens: new Set(rows.filter((x) => x.wallet === creator && x.role === 'creator').map((x) => x.mint)).size, wallets: new Set(rows.filter((x) => x.wallet !== creator || x.role !== 'creator').map((x) => x.wallet)).size };
  }

  /** Creator dumped at least half of a meaningful (>2 %) allocation since we started watching. */
  creatorDump(mint: string): string | null { const c = this.creatorPct.get(mint); return c && c.first > 2 && c.last < c.first * 0.5 ? `Creator sold down from ${fmt(c.first)}% to ${fmt(c.last)}% of supply` : null; }

  private async profileCreator(t: TokenState, r: RugReport | null) {
    const m = t.meta; if (!m.creator) { t.creator = null; return; }
    const a = t.jup?.audit; const supply = r?.token?.supply ?? 0;
    const cached = (await this.db.query('select profile from creators where wallet = $1', [m.creator]))[0]?.profile as CreatorProfile | undefined;
    const holders = r ? externalHolders(r) : [];
    const p = scoreCreator({
      wallet: m.creator, now: Date.now(), launches: a?.devMints ?? (r?.creatorTokens ? r.creatorTokens.length + 1 : cached?.launches ?? null), migrations: a?.devMigrations ?? cached?.migrations ?? null,
      tokens: (r?.creatorTokens ?? []).map((x) => ({ mint: x.mint, marketCap: x.marketCap, createdAt: Date.parse(x.createdAt) || null })), rugHistoryReported: r ? (r.risks ?? []).some((x) => /creator history of rugged/i.test(x.name)) : cached?.rugHistoryReported ?? null,
      balancePct: r && r.creatorBalance !== null && supply ? r.creatorBalance / supply * 100 : null, soldObserved: this.creatorDump(m.mint) ? true : null, fundingSource: cached?.fundingSource ?? null, insiderPct: holders.length ? holders.filter((h) => h.insider).reduce((x, h) => x + h.pct, 0) : null,
    });
    t.creator = p; this.agents.did('creator');
    await this.db.query('insert into creators (wallet, ts, score, profile) values ($1,$2,$3,$4::jsonb) on conflict (wallet) do update set ts = excluded.ts, score = excluded.score, profile = excluded.profile', [p.wallet, p.ts, p.score, JSON.stringify(p)]);
    if (!cached) this.agents.report('creator', { state: 'Analyzing', task: `Profile creator of ${m.symbol}`, mint: m.mint, to: 'security', confidence: p.score === null ? 0 : 1 - p.missing.length / 6, conclusion: `${p.score === null ? 'No score' : p.limited ? 'Little known' : `${p.score}/100`}: ${p.evidence.join('; ') || 'no history found'}`, refs: ['rugcheck', ...(a ? ['jupiter'] : [])] });
  }

  /**
   * Real buy quote for `size` SOL, then a real sell quote for exactly what it returned.
   * With `full` every ladder size is quoted; otherwise one extra quote at 5x pins the curve and the rest is interpolated.
   */
  async exitability(t: TokenState, size: number, heldRaw: bigint | null, full: boolean): Promise<Exitability> {
    const m = t.meta; const bps = this.settings().slippageToleranceBps; const f = t.frames.at(-1); const now = Date.now();
    const lamports = toLamports(size); const pr = PRIORITY.security;
    const buy = await quote(SOL_MINT, m.mint, lamports, bps, pr); const quoted: { inRaw: bigint; outLamports: bigint; impact: number | null }[] = [];
    const ask = async (raw: bigint) => { const q = await quote(m.mint, SOL_MINT, raw, bps, pr); if (q) quoted.push({ inRaw: raw, outLamports: q.outRaw, impact: q.impact }); return q; };
    const back = buy ? await ask(buy.outRaw) : null; const sellRoute = buy ? back !== null : null;
    const spot = f?.priceSol && m.decimals !== null ? f.priceSol / 10 ** m.decimals : null;
    if (back && buy) {
      if (full && spot) { const ref = Math.max(spot, toSol(back.outRaw) / Number(buy.outRaw) / (1 - Math.min(0.9, back.impact ?? 0))); for (const s of LADDER_SIZES) await ask(BigInt(Math.round(s / ref))); if (heldRaw) await ask(heldRaw); } else await ask(buy.outRaw * 5n);
    }
    const curve = fitCurve(quoted.map((q) => ({ inRaw: Number(q.inRaw), out: toSol(q.outLamports), impact: q.impact })));
    if (curve) this.curves.set(m.mint, { curve, at: Date.now() });
    const rt = buy && back ? (1 - Number(back.outRaw) / Number(lamports)) * 100 : null; const ladder = buildLadder(spot, curve, quoted, heldRaw ?? undefined);
    const lp = this.lpLocked.get(m.mint) ?? null;
    const sc = exitScore({ ladder, roundTripLossPct: rt, sellRoute, liquidityUsd: f?.liquidityUsd ?? null, liquidityChange30mPct: growthPct(t.frames, 'liquidityUsd', now, 30 * 60_000), lpLockedPct: lp, quoteAgeMs: 0 });
    const e: Exitability = { mint: m.mint, ts: Date.now(), score: sc.score, roundTripLossPct: rt, sellRouteAvailable: sellRoute, ladder, notes: buy ? sc.notes : ['No buy route, so sellability could not be tested'] };
    await this.db.query('insert into exit_ladders (mint, ts, score, report) values ($1,$2,$3,$4::jsonb)', [m.mint, e.ts, e.score, JSON.stringify(e)]);
    if (sellRoute === false) this.events.emit(this.u.held.has(m.mint) ? 'critical' : 'warn', 'NO_SELL_ROUTE', `${m.symbol}: a buy quote exists but selling has no route`, m.mint);
    return e;
  }

  // ---------------------------------------------------------------- wallets
  async links(mint: string): Promise<WalletLink[]> { return (await this.db.query('select a, b, mint, kind, classification, evidence, ts from wallet_links where mint = $1 order by id limit 300', [mint])) as WalletLink[]; }
  private async link(l: WalletLink) { await this.db.query('insert into wallet_links (a, b, mint, kind, classification, evidence, ts) values ($1,$2,$3,$4,$5,$6,$7) on conflict do nothing', [l.a, l.b, l.mint, l.kind, l.classification, l.evidence, l.ts]); }

  /**
   * One-time launch forensics for a promising token: first buyers, same-slot bundles, and who funded the creator and fresh early buyers.
   * Works only while the pool has fewer than 1000 signatures per page we are willing to read; otherwise it reports that it could not look.
   */
  async launchForensics(t: TokenState) {
    const m = t.meta; t.intelAt = Date.now(); if (!m.creator) return;
    this.agents.state('creator', 'Researching', `Launch forensics on ${m.symbol}`);
    const now = Date.now(); const creatorFund = await this.funder(m.creator);
    if (creatorFund) {
      await this.link({ a: creatorFund.from, b: m.creator, mint: m.mint, kind: 'funded', classification: 'WEAK_CORRELATION', evidence: `Sent ${toSol(creatorFund.lamports)} SOL in its earliest visible transactions; funding alone does not prove common ownership`, ts: now });
      await this.db.query(`update creators set profile = jsonb_set(profile, '{fundingSource}', $2::jsonb) where wallet = $1`, [m.creator, JSON.stringify(creatorFund.from)]); if (t.creator) t.creator.fundingSource = creatorFund.from;
    }
    const sigs = await signatures(m.mint, 1000);
    if (sigs.length >= 1000) { this.agents.report('creator', { state: 'Waiting for data', task: `Launch forensics on ${m.symbol}`, mint: m.mint, confidence: 0.2, conclusion: `Launch is out of reach: more than 1000 transactions since creation. Creator funding ${creatorFund ? `from ${creatorFund.from}` : 'not found'}`, refs: ['solana-rpc'] }); return; }
    const first = sigs.filter((s) => !s.err).slice(-14).reverse(); const buyers: { wallet: string; slot: number; tokens: number }[] = [];
    for (const s of first) {
      const tx: ParsedTx | null = await transaction(s.signature).catch(() => null); if (!tx) continue;
      for (const w of tx.transaction.message.accountKeys.filter((k) => k.signer).map((k) => k.pubkey)) { const d = tokenDelta(tx, w, m.mint); if (d > 0) buyers.push({ wallet: w, slot: tx.slot, tokens: d }); }
      const owners = new Set((tx.meta?.postTokenBalances ?? []).filter((b) => b.mint === m.mint && b.owner).map((b) => b.owner!));
      if (tokenDelta(tx, m.creator, m.mint) < 0) for (const o of owners) if (o !== m.creator && o !== m.poolAddress && tokenDelta(tx, o, m.mint) > 0 && tx.transaction.message.instructions.every((i) => i.program !== undefined))
        await this.link({ a: m.creator, b: o, mint: m.mint, kind: 'creator_distribution', classification: 'STRONG_EVIDENCE', evidence: `Received tokens directly from the creator in ${s.signature}`, ts: now });
    }
    const slots = new Map<number, string[]>(); for (const b of buyers) slots.set(b.slot, [...new Set([...(slots.get(b.slot) ?? []), b.wallet])]);
    let bundled = 0;
    for (const [slot, ws] of slots) if (ws.length > 1) { bundled += ws.length; for (const w of ws.slice(1)) await this.link({ a: ws[0]!, b: w, mint: m.mint, kind: 'same_slot_launch_buy', classification: 'WEAK_CORRELATION', evidence: `Both bought in slot ${slot}, among the first ${first.length} transactions`, ts: now }); }
    const funders = new Map<string, string[]>(); if (creatorFund) funders.set(creatorFund.from, [m.creator]);
    for (const w of [...new Set(buyers.map((b) => b.wallet))].filter((x) => x !== m.creator).slice(0, 4)) { const f = await this.funder(w); if (f) funders.set(f.from, [...(funders.get(f.from) ?? []), w]); }
    let shared = 0;
    for (const [f, ws] of funders) if (ws.length > 1) { shared++; for (const w of ws.slice(1)) await this.link({ a: ws[0]!, b: w, mint: m.mint, kind: 'shared_funder', classification: 'PROBABLE', evidence: `Both were first funded by ${f}. Exchanges fund many unrelated wallets, so this is not proof`, ts: now }); }
    this.agents.report('creator', { state: 'Analyzing', task: `Launch forensics on ${m.symbol}`, mint: m.mint, to: 'security', confidence: 0.6, conclusion: `${new Set(buyers.map((b) => b.wallet)).size} early buyer(s) read, ${bundled} in same-slot groups, ${shared} shared funding source(s)`, refs: first.slice(0, 5).map((s) => s.signature) });
  }

  /** First SOL funder, only when the wallet's whole history fits in one page: otherwise the "first" transfer would be a guess. */
  private async funder(wallet: string) {
    const known = (await this.db.query('select stats from wallets where address = $1', [wallet]))[0]?.stats?.funder; if (known !== undefined) return known as { from: string; lamports: number } | null;
    const sigs = await signatures(wallet, 1000); let out: { from: string; lamports: number } | null = null;
    if (sigs.length < 1000) for (const s of sigs.slice(-2).reverse()) { const tx = await transaction(s.signature).catch(() => null); out = tx ? solFunder(tx, wallet) : null; if (out) break; }
    await this.db.query(`insert into wallets (address, classification, stats, updated_at) values ($1,'UNVERIFIED',$2::jsonb,$3) on conflict (address) do update set stats = wallets.stats || excluded.stats`, [wallet, JSON.stringify({ funder: out }), Date.now()]);
    return out;
  }

  /** Reads recent trades with wallets, stores them, updates wallet records and the token's smart-money view. */
  async ingestTrades(t: TokenState) {
    const m = t.meta; if (!m.poolAddress) return; t.tradesAt = Date.now();
    this.agents.state('smart_money', 'Researching', `Reading trades of ${m.symbol}`);
    const trades = await gtTrades(m.poolAddress, m.mint, SOL_MINT); if (!trades.length) return;
    const born = m.createdAt ?? m.poolCreatedAt; const W = 12;
    for (let i = 0; i < trades.length; i += 100) {
      const part = trades.slice(i, i + 100);
      await this.db.query(`insert into observed_trades (tx, wallet, mint, side, sol, usd, tokens, price_usd, ts, token_age_ms, source) values ${part.map((_, k) => `(${Array.from({ length: W - 1 }, (_x, c) => `$${k * (W - 1) + c + 1}`).join(',')})`).join(',')} on conflict do nothing`,
        part.flatMap((x) => [x.tx, x.wallet, m.mint, x.side, x.sol, x.usd, x.tokens, x.priceUsd, x.ts, born ? Math.max(0, x.ts - born) : null, 'geckoterminal']));
    }
    if (m.creator) { const cs = trades.filter((x) => x.wallet === m.creator && x.side === 'sell'); if (cs.length) this.events.emit(this.u.held.has(m.mint) ? 'critical' : 'info', 'CREATOR_SELL', `${m.symbol}: creator sold $${fmt(cs.reduce((a, x) => a + (x.usd ?? 0), 0), 0)} in ${cs.length} trade(s)`, m.mint, { tx: cs[0]!.tx }, 600_000); }
    const active = [...new Set(trades.map((x) => x.wallet))]; const now = Date.now();
    // Only wallets already seen on several tokens can have a record worth computing.
    const multi = (await this.db.query('select wallet from observed_trades where wallet = any($1::text[]) group by wallet having count(distinct mint) >= 3 limit 60', [active])).map((r) => r.wallet as string);
    for (const w of multi) await this.scoreWallet(w, m.creator);
    const buyers = [...new Set(trades.filter((x) => x.side === 'buy' && now - x.ts < 30 * 60_000).map((x) => x.wallet))];
    const rows = buyers.length ? await this.db.query('select address, classification, score, stats from wallets where address = any($1::text[])', [buyers]) : [];
    const proven = rows.filter((r) => isProven(r.classification, r.score, r.stats)); const linked = await this.links(m.mint);
    const cluster = new Set(linked.flatMap((l) => (l.kind === 'shared_funder' || l.kind === 'creator_distribution' ? [l.a, l.b] : [])));
    const independent = proven.filter((r) => !cluster.has(r.address));
    t.smart = { independentBuyers: independent.length, avgScore: independent.length ? independent.reduce((a, r) => a + (r.score ?? 0), 0) / independent.length : null, insiderLinked: proven.length - independent.length };
    const f = t.frames.at(-1); const c = this.curves.get(m.mint);
    for (const r of independent) {
      const b = trades.find((x) => x.wallet === r.address && x.side === 'buy')!; const impact = c && f?.priceSol && m.decimals !== null ? (c.curve.b * (1 / (f.priceSol / 10 ** m.decimals))) * 100 : null;
      await this.db.query(`insert into smart_signals (tx, wallet, mint, observed_at, seen_at, latency_ms, wallet_price_usd, our_price_usd, est_impact_pct, executable, security_verdict, last_price_usd, max_price_usd, updated_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$8,$8,$5) on conflict do nothing`,
        [b.tx, r.address, m.mint, b.ts, now, now - b.ts, b.priceUsd, f?.priceUsd ?? null, impact, t.exit?.sellRouteAvailable ?? null, t.security?.verdict ?? null]);
    }
    this.agents.did('smart_money', active.length); this.agents.report('smart_money', { state: 'Analyzing', task: `Trades of ${m.symbol}`, mint: m.mint, to: independent.length ? 'alpha' : null, confidence: multi.length ? 0.6 : 0.3, conclusion: `${active.length} wallets read, ${multi.length} with history on 3+ tokens, ${independent.length} proven and independent buyer(s)`, refs: ['geckoterminal'] });
  }

  private revisit = false;
  /**
   * Reads trades of busy tokens nobody asked about, whatever their security verdict: a record without the losers would flatter every wallet.
   * Alternates between new tokens and ones read before, because a sale is only useful next to the purchase it belongs to.
   */
  async readMoreTrades() {
    if (gecko.limiter.queued) return; const now = Date.now();
    const busy = [...this.u.tokens.values()].filter((t) => { const f = t.frames.at(-1); return t.persisted && t.meta.poolAddress && t.lifecycle !== 'PRE_MIGRATION' && (f?.liquidityUsd ?? 0) >= 5000 && (f?.vol5m ?? 0) >= 2000 && now - t.tradesAt > 1_200_000; });
    this.revisit = !this.revisit; const seen = busy.filter((t) => t.tradesAt > 0); const fresh = busy.filter((t) => t.tradesAt === 0);
    const pick = (this.revisit && seen.length) || !fresh.length ? seen.sort((a, b) => a.tradesAt - b.tradesAt)[0] : fresh.sort((a, b) => b.frames.at(-1)!.vol5m! - a.frames.at(-1)!.vol5m!)[0];
    if (pick) await this.ingestTrades(pick).catch((e: unknown) => { log.info({ err: errMsg(e) }, 'trade ingest unavailable'); });
  }

  private async scoreWallet(w: string, creator: string | null) {
    const rows = await this.db.query(`select o.mint, o.side, coalesce(o.usd,0) usd, o.tokens, o.ts, o.token_age_ms, o.price_usd from observed_trades o where o.wallet = $1 order by ts limit 3000`, [w]);
    const mints = [...new Set(rows.map((r) => r.mint as string))];
    const rugged = new Set((await this.db.query(`select distinct mint from security_reports where mint = any($1::text[]) and report->>'rejectionReason' ~* 'liquidity withdrawn|as rugged'`, [mints])).map((r) => r.mint as string));
    const highs = new Map<string, number>();
    const st = walletStats(rows.map((r) => { const h = highs.get(r.mint) ?? 0; const atHigh = r.price_usd !== null && h > 0 && r.price_usd >= h; if (r.price_usd) highs.set(r.mint, Math.max(h, r.price_usd)); return { mint: r.mint, side: r.side, usd: r.usd, tokens: r.tokens, ts: r.ts, tokenAgeMs: r.token_age_ms, atHigh }; }), rugged);
    const insider = w === creator || (await this.db.query(`select 1 from wallet_links where b = $1 and kind = 'creator_distribution' limit 1`, [w])).length > 0; const c = classifyWallet(st, insider);
    await this.db.query(`insert into wallets (address, classification, score, tokens, closed, win_rate, realized_sol, stats, updated_at) values ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9) on conflict (address) do update set classification = excluded.classification, score = excluded.score, tokens = excluded.tokens, closed = excluded.closed, win_rate = excluded.win_rate, realized_sol = excluded.realized_sol, stats = wallets.stats || excluded.stats, updated_at = excluded.updated_at`,
      [w, c.classification, c.score, st.tokens, st.closed, st.winRate, this.u.solUsd ? st.realizedUsd / this.u.solUsd : null, JSON.stringify(st), Date.now()]);
  }
  async updateSignals() {
    const rows = await this.db.query('select id, mint from smart_signals where seen_at > $1', [Date.now() - 86_400_000]);
    for (const r of rows) { const f = this.u.get(r.mint)?.frames.at(-1); const p = f && isPriceUsable(f.liquidityUsd) ? f.priceUsd : null; if (p) this.agents.did('smart_money'); if (p) await this.db.query('update smart_signals set last_price_usd = $2, max_price_usd = greatest(coalesce(max_price_usd,0), $2), updated_at = $3 where id = $1', [r.id, p, Date.now()]); }
  }
}
