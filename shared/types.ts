/** Types shared between the server and the dashboard. All timestamps are epoch milliseconds. */

export type Verdict = 'PASS' | 'CAUTION' | 'REJECT' | 'UNKNOWN' | 'DATA_DEGRADED';
export type Severity = 'info' | 'low' | 'medium' | 'high' | 'critical';

export type Lifecycle =
  | 'PRE_MIGRATION' | 'NEW_LAUNCH' | 'NEWLY_MIGRATED' | 'FRESH_LIQUIDITY' | 'EXPANSION'
  | 'ESTABLISHED' | 'EXHAUSTED' | 'RESURRECTION' | 'DEAD' | 'UNKNOWN';

export type Category =
  | 'NEW_LAUNCH' | 'PRE_MIGRATION' | 'NEWLY_MIGRATED' | 'FRESH_LIQUIDITY' | 'TRENDING'
  | 'MOMENTUM_BREAKOUT' | 'SMART_MONEY' | 'VOLUME_EXPANSION' | 'EARLY_RUNNER' | 'HIGH_RISK'
  | 'SECURITY_REJECTED' | 'EXHAUSTED' | 'RESURRECTION';

/** One point-in-time market observation. `null` means "not observed", never zero. */
export interface Frame {
  ts: number;
  priceSol: number | null;
  priceUsd: number | null;
  liquidityUsd: number | null;
  mcapUsd: number | null;
  fdvUsd: number | null;
  vol5m: number | null;
  vol1h: number | null;
  vol24h: number | null;
  buys5m: number | null;
  sells5m: number | null;
  buys1h: number | null;
  sells1h: number | null;
  change5m: number | null;
  change1h: number | null;
  change24h: number | null;
  holders: number | null;
  traders5m: number | null;
  netBuyers5m: number | null;
  organicScore: number | null;
  source: string;
}

export interface TokenMeta {
  mint: string;
  symbol: string;
  name: string;
  decimals: number | null;
  icon: string | null;
  tokenProgram: string | null;
  creator: string | null;
  launchpad: string | null;
  createdAt: number | null;
  poolAddress: string | null;
  dex: string | null;
  poolCreatedAt: number | null;
  links: string[];
  firstSeenAt: number;
  sources: string[];
}

export type CheckStatus = 'ok' | 'warn' | 'fail' | 'unknown';
/** verified = read on-chain by us; reported = third party claims it; derived = computed from market data; suspected = heuristic */
export type Evidence = 'verified' | 'reported' | 'derived' | 'suspected';

export interface SecurityCheck {
  id: string;
  label: string;
  status: CheckStatus;
  severity: Severity;
  detail: string;
  evidence: Evidence;
  source: string;
  observedAt: number | null;
  required: boolean;
  penalty: number;
}

export interface SecurityReport {
  mint: string;
  ts: number;
  verdict: Verdict;
  /** 0-100, higher is safer. Not a guarantee of anything. */
  score: number;
  severity: Severity;
  confidence: number;
  checks: SecurityCheck[];
  verifiedFacts: string[];
  suspected: string[];
  missing: string[];
  rejectionReason: string | null;
  sources: { name: string; ok: boolean; at: number | null; error?: string }[];
}

export type Relationship = 'CONFIRMED' | 'STRONG_EVIDENCE' | 'PROBABLE' | 'WEAK_CORRELATION' | 'UNKNOWN';

export interface CreatorProfile {
  wallet: string;
  ts: number;
  launches: number | null;
  migrations: number | null;
  knownTokens: { mint: string; marketCap: number | null; createdAt: number | null }[];
  rugHistoryReported: boolean | null;
  survivalRate: number | null;
  balancePct: number | null;
  sold: boolean | null;
  fundingSource: string | null;
  score: number | null;
  evidence: string[];
  missing: string[];
  /** True when almost nothing is known: the score is then only its starting value, not a good record. */
  limited?: boolean;
}

export interface WalletLink {
  a: string;
  b: string;
  mint: string | null;
  kind: string;
  classification: Relationship;
  evidence: string;
  ts: number;
}

export interface LadderPoint {
  sizeSol: number;
  isFullPosition?: boolean;
  tokensRaw: string;
  outSol: number | null;
  impactPct: number | null;
  lossPct: number | null;
  basis: 'quote' | 'interpolated' | 'no_route';
}

export interface Exitability {
  mint: string;
  ts: number;
  score: number;
  roundTripLossPct: number | null;
  sellRouteAvailable: boolean | null;
  ladder: LadderPoint[];
  notes: string[];
}

export interface Condition {
  name: string;
  /** null = the data needed was not available */
  pass: boolean | null;
  required: boolean;
  weight: number;
  value: string;
}

export type StrategyId = 'early_launch' | 'momentum_breakout' | 'first_pullback' | 'smart_money' | 'resurrection' | 'hybrid';

export interface StrategySignal {
  strategy: StrategyId;
  score: number;
  triggered: boolean;
  conditions: Condition[];
  summary: string;
}

export interface AlphaScore {
  score: number;
  factors: { name: string; raw: string; points: number; max: number }[];
  interpretation: string;
}

export type PositionState =
  | 'ENTRY_PENDING' | 'OPEN_UNRECOVERED' | 'RECOVERY_TRIGGERED' | 'RECOVERY_PARTIAL' | 'CAPITAL_RECOVERED'
  | 'RUNNER_ACTIVE' | 'EXITING' | 'CLOSED' | 'RUG_EXIT' | 'TRADE_FAILED';

export type RecoveryPolicyId = 'small' | 'quick' | 'conservative' | 'balanced' | 'aggressive' | 'adaptive' | 'early';
export type RunnerProfileId = 'conservative' | 'balanced' | 'aggressive';

export interface PositionDto {
  id: number;
  accountId: string;
  mint: string;
  symbol: string;
  pool: string | null;
  dex: string | null;
  strategy: StrategyId;
  state: PositionState;
  recoveryPolicy: RecoveryPolicyId;
  runnerProfile: RunnerProfileId;
  openedAt: number;
  closedAt: number | null;
  sizeSol: number;
  costSol: number;
  entryPriceSol: number | null;
  initialTokens: number;
  tokens: number;
  proceedsSol: number;
  recoveredSol: number;
  capitalAtRiskSol: number;
  markSol: number | null;
  markAt: number | null;
  markBasis: string | null;
  multiple: number | null;
  peakMultiple: number | null;
  peakValueSol: number | null;
  runnerPeakSol: number | null;
  runnerDrawdownPct: number | null;
  runnerStartedAt: number | null;
  runnerRealizedSol: number;
  trailPct: number | null;
  exitability: number | null;
  securityVerdict: Verdict | null;
  realizedSol: number;
  unrealizedSol: number | null;
  feesSol: number;
  slippageSol: number;
  exitReason: string | null;
  lifecycle: Lifecycle | null;
  entry: Record<string, unknown> | null;
}

export interface PortfolioDto {
  accountId: string;
  initialSol: number;
  availableSol: number;
  reservedSol: number;
  equitySol: number;
  equityUsd: number | null;
  peakEquitySol: number;
  drawdownPct: number;
  maxDrawdownPct: number;
  realizedSol: number;
  realizedUsd: number;
  unrealizedSol: number;
  unrealizedUsd: number | null;
  recoveredSol: number;
  runnerValueSol: number;
  openPositions: number;
  closedPositions: number;
  winRate: number | null;
  avgWinSol: number | null;
  avgLossSol: number | null;
  profitFactor: number | null;
  returnPct: number;
  feesSol: number;
  slippageSol: number;
  rugLosses: number;
  failedTrades: number;
  avgDurationMs: number | null;
  /** Positions whose exit value could not be established right now; they are counted at 0. */
  unpricedPositions: number;
  solUsd: number | null;
  ts: number;
}

export type AgentId =
  | 'discovery' | 'security' | 'creator' | 'smart_money' | 'alpha' | 'risk' | 'entry'
  | 'recovery' | 'runner' | 'learning' | 'reporting';

export type AgentState =
  | 'Idle' | 'Scanning' | 'Researching' | 'Analyzing' | 'Waiting for data' | 'Evaluating risk' | 'Trade candidate'
  | 'Vetoing' | 'Monitoring position' | 'Learning' | 'Error';

export interface AgentEvent {
  id?: number;
  ts: number;
  agent: AgentId;
  state: AgentState;
  task: string;
  conclusion: string | null;
  confidence: number | null;
  engine: 'rules' | 'llm';
  mint: string | null;
  to: AgentId | null;
  decision: string | null;
  refs: string[];
}

export interface AgentStatus {
  id: AgentId;
  name: string;
  role: string;
  authority: string;
  state: AgentState;
  task: string;
  lastOutput: string | null;
  lastAt: number | null;
  confidence: number | null;
  engine: 'rules' | 'llm';
  events: number;
  vetoes: number;
  errors: number;
}

export interface SystemEvent {
  id?: number;
  ts: number;
  level: 'info' | 'warn' | 'critical';
  type: string;
  message: string;
  mint: string | null;
  data?: unknown;
}

export interface SourceHealth {
  name: string;
  status: 'ok' | 'degraded' | 'down' | 'idle';
  critical: boolean;
  lastOkAt: number | null;
  lastErrorAt: number | null;
  lastError: string | null;
  requests: number;
  errors: number;
  rateLimited: number;
  latencyMs: number | null;
  queued: number;
  rpm: number | null;
}

export interface RadarRow {
  mint: string;
  symbol: string;
  name: string;
  icon: string | null;
  dex: string | null;
  ageMs: number | null;
  priceUsd: number | null;
  change5m: number | null;
  change1h: number | null;
  liquidityUsd: number | null;
  vol5m: number | null;
  vol1h: number | null;
  mcapUsd: number | null;
  buySell: number | null;
  holders: number | null;
  creatorScore: number | null;
  securityScore: number | null;
  verdict: Verdict | null;
  alpha: number | null;
  exitability: number | null;
  lifecycle: Lifecycle;
  categories: Category[];
  sources: string[];
  updatedAt: number | null;
  /** strongest strategy right now */
  best: { strategy: StrategyId; score: number; triggered: boolean } | null;
}

export interface SystemStatus {
  /** Messages to a phone. */
  phone: { on: boolean; problem: string | null; sent: number; lastSentAt: number | null; waiting: number; lastError: string | null };
  /** Newest backup of the embedded database; null when there is none or another database is used. */
  backup: { at: number; bytes: number } | null;
  startedAt: number;
  now: number;
  mode: 'PAPER';
  entriesAllowed: boolean;
  entryBlockers: string[];
  killSwitch: boolean;
  database: string;
  universe: number;
  candidates: number;
  solUsd: number | null;
  llm: { enabled: boolean; calls: number };
  sources: SourceHealth[];
  tasks: { name: string; lastRunAt: number | null; lastOkAt: number | null; lastError: string | null; runs: number; failures: number }[];
  market: { regime: string; detail: string };
  counters: Record<string, number>;
  /** Items each agent has really processed since the server started. */
  work: Partial<Record<AgentId, number>>;
}

export type WsMessage =
  | { t: 'status'; d: SystemStatus }
  | { t: 'portfolio'; d: PortfolioDto }
  | { t: 'positions'; d: PositionDto[] }
  | { t: 'radar'; d: RadarRow[] }
  | { t: 'agents'; d: AgentStatus[] }
  | { t: 'agent_event'; d: AgentEvent }
  | { t: 'event'; d: SystemEvent };
