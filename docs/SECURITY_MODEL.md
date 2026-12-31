# Security model

## Verdicts

| Verdict | Meaning | Can be traded |
|---|---|---|
| **PASS** | Score of 80 or more, required checks answered, no failed check | Yes, if every other gate passes |
| **CAUTION** | No critical failure, but concerns or missing optional data | Only while "Allow CAUTION verdicts" is on, with the minimum score |
| **REJECT** | A critical failure, or a score below 40 | Never |
| **UNKNOWN** | A required answer is missing | Never |
| **DATA DEGRADED** | The RPC or RugCheck failed | Never |

PASS means that no known problem was found. It is not a promise. A critical failure outranks everything, including missing data, a high alpha score and any agent.

Each check carries its evidence type: **verified** (read on-chain), **reported** (third party), **derived** (calculated from market data) or **suspected** (a pattern, not proof).

## Checks

- **Critical failures:** active mint or freeze authority; unknown token program; permanent delegate, active transfer hook, pausable, frozen-by-default or non-transferable extensions; transfer fee of 10 % or more; known rug; one wallet above 40 % or the top ten above 70 %; liquidity under $3,000; 45 % of liquidity withdrawn within 30 minutes; **under 50 % of liquidity locked on a token under 7 days old**; no sell route; 35 % round-trip loss; many buys and no sells.
- **Never PASS:** liquidity below 1.5% of the market cap while no website or social link is published. Such a value looks made up, and one sale can empty the pool before a stop loss acts.
- **Lower the score:** mutable metadata, missing links, moderate concentration, creator allocation, insider clusters, unlocked liquidity on older tokens, concentrated positions, thin support for the market cap, wash-trading pattern, creator history, launch bundles.

**Earlier collapses are remembered.** When a token this lab watched loses its liquidity, is marked as rugged or becomes unsellable, its creator, reported insiders and wallets supplied by the creator are stored. A new token from the same creator can no longer get PASS; linked wallets lower the score. A match is a warning, not proof of intent. Ordinary large holders are not stored, because bots hold a bit of everything.

A creator with one or two launches and no older ones to judge is shown as *Little known* instead of with a score.

Pool accounts, bonding curves and lockers are excluded from holder concentration. A normal price fall also lowers a pool's dollar value, so that part is removed before a withdrawal is reported.

While a position is open, the pool's vaults are read from the chain about every four seconds, a price fall there triggers a new sell quote, and the full review repeats about every four minutes. A withdrawal, a REJECT, a missing sell route or a large creator sale forces an exit. **This cannot beat a withdrawal that happens in a single transaction.** The position is then lost.

## Agents have limited authority

| Agents can | Agents cannot |
|---|---|
| Add candidates, score, veto, report, propose | Turn a veto into an approval |
| Write commentary, if a model is configured | Create fills or change a balance |
| | Change any setting; only an actor marked `human` can |
| | Enable live trading: there is no such code |

The optional language model receives stored facts and returns text. Its output is saved as commentary and is not read by any decision.

## Application security

- There is no wallet, signing or private-key code, and no setting for one. Quotes are requested without a wallet address.
- The server listens on `127.0.0.1` by default and refuses to start on another address without `API_TOKEN`. Without a token it answers only requests addressed to this machine or to a name listed in `ALLOWED_HOSTS`.
- Changes require JSON and a matching origin, which blocks cross-site requests. A strict content policy is set.
- Token names, links and images are untrusted. They are rendered as text, and only `https` links are opened. Images load from their original host, which can therefore see your IP address.
