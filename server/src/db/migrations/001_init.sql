-- Money is stored as integer lamports and raw token units in NUMERIC. Timestamps are epoch ms.
create table settings (key text primary key, value jsonb not null, updated_at bigint not null);
create table settings_audit (
  id bigserial primary key, ts bigint not null, actor text not null, key text not null, old_value jsonb, new_value jsonb, reason text
);

create table tokens (
  mint text primary key, symbol text not null, name text not null, decimals int, icon text, token_program text,
  creator text, launchpad text, created_at bigint, links jsonb not null default '[]', sources jsonb not null default '[]',
  first_seen_at bigint not null, pool_address text, dex text, pool_created_at bigint, lifecycle text, updated_at bigint not null
);
create index tokens_seen on tokens (first_seen_at desc);
create index tokens_creator on tokens (creator);

create table pools (
  address text primary key, mint text not null references tokens(mint), dex text, quote_mint text, base_vault text, quote_vault text,
  created_at bigint, lp_locked_pct double precision, updated_at bigint not null
);
create index pools_mint on pools (mint);

create table snapshots (
  mint text not null, ts bigint not null, price_sol double precision, price_usd double precision, liquidity_usd double precision,
  mcap_usd double precision, fdv_usd double precision, vol5m double precision, vol1h double precision, vol24h double precision,
  buys5m int, sells5m int, buys1h int, sells1h int, change5m double precision, change1h double precision, change24h double precision,
  holders int, traders5m int, net_buyers5m int, organic_score double precision, source text not null, primary key (mint, ts)
);
create index snapshots_ts on snapshots (ts);

create table pool_reserves (
  pool text not null, ts bigint not null, base_raw numeric(40,0), quote_raw numeric(40,0), primary key (pool, ts)
);

create table security_reports (
  id bigserial primary key, mint text not null, ts bigint not null, verdict text not null, score double precision not null, report jsonb not null
);
create index security_mint on security_reports (mint, ts desc);

create table creators (wallet text primary key, ts bigint not null, score double precision, profile jsonb not null);

create table wallets (
  address text primary key, classification text not null, score double precision, tokens int not null default 0,
  closed int not null default 0, win_rate double precision, realized_sol double precision, stats jsonb not null, updated_at bigint not null
);
create table wallet_links (
  id bigserial primary key, a text not null, b text not null, mint text, kind text not null, classification text not null,
  evidence text not null, ts bigint not null, unique (a, b, kind, mint)
);
create index wallet_links_mint on wallet_links (mint);

create table observed_trades (
  tx text not null, wallet text not null, mint text not null, side text not null, sol double precision, usd double precision,
  tokens double precision not null, price_usd double precision, ts bigint not null, token_age_ms bigint, source text not null,
  primary key (tx, wallet, mint, side)
);
create index observed_wallet on observed_trades (wallet, ts);
create index observed_mint on observed_trades (mint, ts);

create table smart_signals (
  id bigserial primary key, tx text not null, wallet text not null, mint text not null, observed_at bigint not null, seen_at bigint not null,
  latency_ms bigint not null, wallet_price_usd double precision, our_price_usd double precision, est_impact_pct double precision,
  executable boolean, security_verdict text, last_price_usd double precision, max_price_usd double precision, updated_at bigint not null,
  unique (tx, wallet, mint)
);

create table exit_ladders (id bigserial primary key, mint text not null, ts bigint not null, score double precision not null, report jsonb not null);
create index exit_mint on exit_ladders (mint, ts desc);

create table accounts (
  id text primary key, name text not null, kind text not null, config jsonb not null, initial_lamports numeric(40,0) not null,
  cash_lamports numeric(40,0) not null check (cash_lamports >= 0), peak_equity_lamports numeric(40,0) not null,
  max_drawdown_pct double precision not null default 0, created_at bigint not null, archived_at bigint
);

create table positions (
  id bigserial primary key, account_id text not null references accounts(id), mint text not null references tokens(mint),
  symbol text not null, pool text, dex text, creator text, strategy text not null, state text not null,
  recovery_policy text not null, runner_profile text not null, decimals int not null,
  opened_at bigint not null, closed_at bigint, updated_at bigint not null,
  size_lamports numeric(40,0) not null, cost_lamports numeric(40,0) not null default 0,
  initial_raw numeric(40,0) not null default 0, held_raw numeric(40,0) not null default 0,
  proceeds_lamports numeric(40,0) not null default 0, recovered_lamports numeric(40,0) not null default 0,
  runner_proceeds_lamports numeric(40,0) not null default 0,
  realized_lamports numeric(40,0) not null default 0, realized_usd double precision not null default 0,
  fees_lamports numeric(40,0) not null default 0, slippage_lamports numeric(40,0) not null default 0,
  mark_lamports numeric(40,0), mark_at bigint, mark_basis text, peak_mark_lamports numeric(40,0), peak_multiple double precision,
  runner_started_at bigint, runner_peak_lamports numeric(40,0), runner_max_dd_pct double precision not null default 0, trail_pct double precision,
  reduce_stage int not null default 0, peak_liquidity_usd double precision, failed_sells int not null default 0, no_route_since bigint,
  exit_reason text, entry jsonb,
  check (held_raw >= 0)
);
create index positions_open on positions (account_id, state);
create index positions_mint on positions (mint);
-- one live position per token and account, enforced by the database
create unique index positions_one_open on positions (account_id, mint) where state not in ('CLOSED','RUG_EXIT','TRADE_FAILED');

create table orders (
  id bigserial primary key, position_id bigint not null references positions(id), account_id text not null,
  -- the idempotency key is what makes a duplicated recovery sell impossible
  idem_key text not null unique, side text not null, purpose text not null, status text not null,
  created_at bigint not null, filled_at bigint, requested_in numeric(40,0) not null, expected_out numeric(40,0), quoted_out numeric(40,0),
  filled_out numeric(40,0), fee_lamports numeric(40,0) not null default 0, slippage_lamports numeric(40,0) not null default 0,
  price_impact_pct double precision, quote jsonb, failure text
);
create index orders_position on orders (position_id);
-- at most one unfinished order per position, and each recovery step can be filled only once
create unique index orders_one_pending on orders (position_id) where status = 'PENDING';
create unique index orders_recovery_once on orders (position_id, purpose) where status = 'FILLED' and purpose like 'recovery:%';

create table ledger (
  id bigserial primary key, account_id text not null references accounts(id), ts bigint not null, kind text not null,
  delta_lamports numeric(40,0) not null, balance_lamports numeric(40,0) not null, position_id bigint, order_id bigint, note text
);
create index ledger_account on ledger (account_id, id);

create table position_events (
  id bigserial primary key, position_id bigint not null references positions(id), ts bigint not null, from_state text, to_state text,
  kind text not null, detail text not null, data jsonb
);
create index position_events_pos on position_events (position_id, id);

create table equity_points (account_id text not null, ts bigint not null, equity double precision not null, cash double precision not null,
  drawdown_pct double precision not null, sol_usd double precision, primary key (account_id, ts));

create table decisions (
  id bigserial primary key, ts bigint not null, mint text not null, account_id text not null, strategy text not null, outcome text not null,
  reasons jsonb not null, context jsonb not null
);
create index decisions_mint on decisions (mint, ts);
create index decisions_ts on decisions (ts desc);

create table rejections (
  id bigserial primary key, mint text not null, strategy text not null, ts bigint not null, stage text not null, reason text not null, reason_code text not null,
  verdict text, security_score double precision, strategy_score double precision, alpha double precision, liquidity_usd double precision,
  price_usd double precision, token_age_ms bigint, smart_wallets int, market jsonb not null,
  max_price_usd double precision, max_at bigint, min_price_usd double precision, last_price_usd double precision, last_liquidity_usd double precision,
  last_checked_at bigint, outcome text, later_eligible_at bigint, later_eligible_price_usd double precision, done boolean not null default false,
  unique (mint, strategy, reason_code)
);
create index rejections_open on rejections (done, last_checked_at);

create table agent_events (
  id bigserial primary key, ts bigint not null, agent text not null, state text not null, task text not null, conclusion text, confidence double precision,
  engine text not null, mint text, to_agent text, decision text, refs jsonb not null default '[]'
);
create index agent_events_ts on agent_events (ts desc);
create index agent_events_mint on agent_events (mint, ts);

create table system_events (id bigserial primary key, ts bigint not null, level text not null, type text not null, message text not null, mint text, data jsonb);
create index system_events_ts on system_events (ts desc);
create index system_events_mint on system_events (mint, ts);

create table backtests (id bigserial primary key, ts bigint not null, name text not null, status text not null, config jsonb not null, result jsonb, error text);
create table candles (pool text not null, ts bigint not null, o double precision, h double precision, l double precision, c double precision, v double precision, primary key (pool, ts));

create table hypotheses (
  id bigserial primary key, ts bigint not null, title text not null, problem text not null, evidence jsonb not null, change jsonb not null,
  expected text not null, status text not null, sample_size int not null, test_result jsonb, decided_at bigint, decided_by text, fingerprint text not null unique
);
create table reports (id bigserial primary key, ts bigint not null, kind text not null, title text not null, body jsonb not null, commentary text, commentary_engine text);
