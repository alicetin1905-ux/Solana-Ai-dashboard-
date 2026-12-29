import type { Db } from '../db/client.ts';
import { rowToFrame } from '../engines/universe.ts';

export interface ReplayEvent { ts: number; kind: string; actor: string; title: string; detail: string; tone: 'info' | 'good' | 'warn' | 'bad'; data?: unknown }
/** Everything the lab recorded about one token, each item stamped with when the lab learned it. The viewer only shows items up to its cursor. */
export async function buildReplay(db: Db, mint: string) {
  const token = (await db.query('select * from tokens where mint = $1', [mint]))[0]; if (!token) return null;
  const [frames, sec, dec, pos, sys, ag, links, ladders, trades] = await Promise.all([
    db.query('select * from snapshots where mint = $1 order by ts limit 5000', [mint]), db.query('select ts, verdict, score, report from security_reports where mint = $1 order by ts limit 300', [mint]), db.query('select ts, strategy, outcome, reasons from decisions where mint = $1 order by ts limit 300', [mint]),
    db.query(`select e.ts, e.kind, e.detail, e.to_state, p.strategy from position_events e join positions p on p.id = e.position_id join accounts a on a.id = p.account_id where p.mint = $1 and a.kind <> 'tournament' order by e.id`, [mint]), db.query('select ts, level, type, message from system_events where mint = $1 order by ts limit 300', [mint]),
    db.query('select ts, agent, conclusion, decision, engine from agent_events where mint = $1 and conclusion is not null order by ts limit 400', [mint]), db.query('select ts, kind, classification, evidence, a, b from wallet_links where mint = $1 order by ts limit 100', [mint]), db.query('select ts, score from exit_ladders where mint = $1 order by ts limit 300', [mint]),
    db.query('select ts, side, usd, price_usd, wallet from observed_trades where mint = $1 order by ts desc limit 500', [mint]),
  ]);
  const ev: ReplayEvent[] = [];
  if (token.created_at) ev.push({ ts: token.created_at, kind: 'launch', actor: 'chain', title: 'Token created', detail: `${token.launchpad ?? 'Unknown launchpad'}${token.creator ? `, by ${token.creator}` : ''}`, tone: 'info' });
  if (token.pool_created_at) ev.push({ ts: token.pool_created_at, kind: 'pool', actor: 'chain', title: 'Pool created', detail: `${token.dex} ${token.pool_address}`, tone: 'info' });
  ev.push({ ts: token.first_seen_at, kind: 'discovery', actor: 'discovery', title: 'Discovered by the lab', detail: `Source: ${(token.sources as string[]).join(', ')}`, tone: 'info' });
  for (const r of sec) ev.push({ ts: r.ts, kind: 'security', actor: 'security', title: `Security ${r.verdict} (${r.score}/100)`, detail: r.report.rejectionReason ?? (r.report.suspected as string[]).slice(0, 2).join('; '), tone: r.verdict === 'REJECT' ? 'bad' : r.verdict === 'PASS' ? 'good' : 'warn' });
  for (const r of dec) { const bad = (r.reasons as { pass: boolean; label: string; detail: string }[]).filter((g) => !g.pass); ev.push({ ts: r.ts, kind: 'decision', actor: 'risk', title: `${r.outcome === 'APPROVED' ? 'Approved' : 'Vetoed'}: ${r.strategy}`, detail: bad.map((g) => `${g.label}: ${g.detail}`).join('; ') || 'All gates passed', tone: r.outcome === 'APPROVED' ? 'good' : 'warn' }); }
  for (const r of pos) ev.push({ ts: r.ts, kind: 'position', actor: 'execution', title: r.kind.replaceAll('_', ' ').toLowerCase(), detail: r.detail, tone: /FAILED|WRITE_OFF/.test(r.kind) ? 'bad' : /FILLED|RECOVERED|RUNNER/.test(r.kind) ? 'good' : 'info' });
  for (const r of sys) if (!['ENTRY', 'TRADE_CLOSED', 'CAPITAL_RECOVERED'].includes(r.type)) ev.push({ ts: r.ts, kind: 'alert', actor: 'system', title: r.type.replaceAll('_', ' ').toLowerCase(), detail: r.message, tone: r.level === 'critical' ? 'bad' : r.level === 'warn' ? 'warn' : 'info' });
  for (const r of ag) if (!['security', 'risk', 'entry'].includes(r.agent)) ev.push({ ts: r.ts, kind: 'agent', actor: r.agent, title: `${r.agent.replaceAll('_', ' ')}${r.engine === 'llm' ? ' (AI commentary)' : ''}`, detail: r.conclusion, tone: 'info' });
  for (const r of links) ev.push({ ts: r.ts, kind: 'wallets', actor: 'creator', title: `${r.kind.replaceAll('_', ' ')} (${r.classification.replaceAll('_', ' ').toLowerCase()})`, detail: r.evidence, tone: 'warn' });
  ev.sort((a, b) => a.ts - b.ts);
  return { token, frames: frames.map(rowToFrame), events: ev, exitScores: ladders, trades: trades.reverse() };
}
