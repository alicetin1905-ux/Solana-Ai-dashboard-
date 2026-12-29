-- People behind tokens that collapsed, so their next token is recognised.
create table rug_wallets (
  wallet text not null, mint text not null, role text not null, ts bigint not null, evidence text not null,
  primary key (wallet, mint, role)
);
create index rug_wallets_mint on rug_wallets (mint);
insert into rug_wallets (wallet, mint, role, ts, evidence)
  select t.creator, t.mint, 'creator', min(r.ts), 'Liquidity was withdrawn or RugCheck marked the token as rugged'
  from tokens t join security_reports r on r.mint = t.mint
  where t.creator is not null and r.report->>'rejectionReason' ~* 'liquidity withdrawn|as rugged' group by t.creator, t.mint;
insert into rug_wallets (wallet, mint, role, ts, evidence)
  select p.creator, p.mint, 'creator', min(p.closed_at), min(p.exit_reason)
  from positions p where p.creator is not null and p.closed_at is not null and p.exit_reason ~* 'liquidity collapsed|as rugged|no sell route for \d+ minutes|exit value is (9\d|100)(\.\d+)?% below' group by p.creator, p.mint
  on conflict do nothing;
