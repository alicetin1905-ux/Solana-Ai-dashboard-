# Paper execution

## How an order is filled

1. The order and its reason are stored as pending.
2. A real Jupiter quote for the exact size is taken. This is the decision quote.
3. The configured latency passes (1.5 seconds by default).
4. A second real quote is taken. The fill uses this one, reduced by a 0.5 % haircut for competing traffic.
5. If the result is worse than the tolerance (5 %, or 30 % for emergency exits), the order **fails**.
6. 3 % of orders fail as "not landed". The network fee is charged on failures too.
7. Order, position, ledger and event are saved in one transaction.

| Cost | Default |
|---|---|
| Price impact, pool and router fees | Inside the quote |
| Haircut | 0.5 % |
| Base and priority fee | 0.001005 SOL per transaction |
| Token account | 0.00204 SOL on entry, treated as not returned |

A buy of 1 SOL therefore costs 1.003045 SOL.

## Valuation

An open position is worth what a full sale was last quoted to pay, after costs. Without a sell route it is worth zero, and after ten minutes it is written off. When quotes are unavailable the last value stays, with its age shown.

## Main account and tournament

| | Main account | Tournament accounts |
|---|---|---|
| Entries | Two real quotes | The same two real quotes |
| Valuation and exits | Real quotes for the exact quantity | Curve through the latest real quote. An exit needs a new real quote taken after the decision |

This keeps fifteen extra accounts within the free quote limit. Their results are therefore slightly less exact, and the dashboard says so.

## Limits of the model

- Quotes are not transactions. A token that blocks transfers in its own program could still be quoted.
- Our own trades do not move the real pool, and tournament accounts do not affect each other.
- Landing failures are random at a fixed rate. Real failures cluster in busy moments.

## Accounting

Every change of the SOL balance is a ledger row, and the sum of the rows equals the balance; tests check this. The account can only be reset by typing RESET with a reason and with no open positions. The old account is archived with all its history.
