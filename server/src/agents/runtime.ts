import type { AgentEvent, AgentId, AgentState, AgentStatus } from '../../../shared/types.ts';
import { bus } from '../core/bus.ts';
import { log } from '../core/log.ts';
import { errMsg } from '../core/util.ts';
import type { Db } from '../db/client.ts';

const ROSTER: [AgentId, string, string, string][] = [
  ['discovery', 'Discovery', 'Finds tokens and pools, removes duplicates, classifies the lifecycle', 'May add candidates'],
  ['security', 'Security', 'Checks authorities, holders, liquidity and sellability', 'Veto: a failed verdict blocks the trade'],
  ['creator', 'Creator Intelligence', 'Profiles launch wallets and the wallets linked to them', 'Informs security'],
  ['smart_money', 'Smart Money', 'Scores wallets on results observed by this lab', 'Informs strategy D'],
  ['alpha', 'Alpha Research', 'Scores momentum, volume and participation', 'Advisory only'],
  ['risk', 'Risk Manager', 'Deterministic limits on eligibility, size and exposure', 'Veto: cannot be overridden'],
  ['entry', 'Entry', 'Waits for a trigger and all gates, then places the paper order', 'Paper orders after approval'],
  ['recovery', 'Capital Recovery', 'Sizes the sale that returns the original SOL', 'Partial paper sales'],
  ['runner', 'Runner', 'Manages what remains after recovery', 'Paper sales'],
  ['learning', 'Learning', 'Reviews outcomes and proposes tested changes', 'Proposals only: a person approves'],
  ['reporting', 'Research & Reporting', 'Writes performance, security and case reports', 'Read only'],
];

type Report = { state: AgentState; task: string } & Partial<Pick<AgentEvent, 'conclusion' | 'confidence' | 'engine' | 'mint' | 'to' | 'decision' | 'refs'>>;

/** Agent states and messages come only from code that really ran. Nothing here is generated for display. */
export class AgentRuntime {
  private readonly status = new Map<AgentId, AgentStatus>();
  private dirty = false;
  /** Items really processed per agent since start: tokens scored, gates evaluated, positions checked. */
  readonly work: Partial<Record<AgentId, number>> = {};
  private timer: NodeJS.Timeout;
  constructor(private readonly db: Db) {
    for (const [id, name, role, authority] of ROSTER) this.status.set(id, { id, name, role, authority, state: 'Idle', task: 'Waiting for work', lastOutput: null, lastAt: null, confidence: null, engine: 'rules', events: 0, vetoes: 0, errors: 0 });
    this.timer = setInterval(() => { if (this.dirty) { this.dirty = false; bus.publish({ t: 'agents', d: this.list() }); } }, 1000);
    this.timer.unref();
  }
  list() { return [...this.status.values()]; }

  async load() {
    for (const r of await this.db.query(`select agent, count(*)::int n, count(*) filter (where decision = 'VETO')::int v, count(*) filter (where state = 'Error')::int e from agent_events group by agent`)) {
      const s = this.status.get(r.agent); if (s) { s.events = r.n; s.vetoes = r.v; s.errors = r.e; }
    }
    for (const r of await this.db.query('select distinct on (agent) agent, conclusion, ts, confidence from agent_events where conclusion is not null order by agent, ts desc')) {
      const s = this.status.get(r.agent); if (s) { s.lastOutput = r.conclusion; s.lastAt = r.ts; s.confidence = r.confidence; }
    }
  }

  did(agent: AgentId, n = 1) { if (n > 0) this.work[agent] = (this.work[agent] ?? 0) + n; }

  /** State change without a conclusion: shown live, not stored. */
  state(agent: AgentId, state: AgentState, task: string) {
    const s = this.status.get(agent)!; s.state = state; s.task = task; this.dirty = true;
  }

  /** A conclusion, decision or message: stored with its inputs and broadcast. */
  report(agent: AgentId, r: Report) {
    const e: AgentEvent = { ts: Date.now(), agent, state: r.state, task: r.task, conclusion: r.conclusion ?? null, confidence: r.confidence ?? null, engine: r.engine ?? 'rules', mint: r.mint ?? null, to: r.to ?? null, decision: r.decision ?? null, refs: r.refs ?? [] };
    const s = this.status.get(agent)!;
    Object.assign(s, { state: e.state, task: e.task, lastOutput: e.conclusion ?? s.lastOutput, lastAt: e.ts, confidence: e.confidence, engine: e.engine });
    s.events++; if (e.decision === 'VETO') s.vetoes++; if (e.state === 'Error') s.errors++;
    this.dirty = true;
    this.db.query('insert into agent_events (ts, agent, state, task, conclusion, confidence, engine, mint, to_agent, decision, refs) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb) returning id',
      [e.ts, agent, e.state, e.task, e.conclusion, e.confidence, e.engine, e.mint, e.to, e.decision, JSON.stringify(e.refs)])
      .then((x) => { bus.publish({ t: 'agent_event', d: { ...e, id: x[0]!.id } }); })
      .catch((err: unknown) => { log.error({ err: errMsg(err) }, 'could not persist agent event'); });
  }
  stop() { clearInterval(this.timer); }
}
