# Trading strategies

A strategy only proposes. It triggers when all its required conditions hold **and** its score reaches the minimum (65 by default). A condition without data does not pass. The proposal then needs every gate in the entry checklist.

| | Strategy | Main required conditions |
|---|---|---|
| A | Early launch | 3 to 60 minutes old, at least 40 traders in 5 minutes, buy/sell ratio 1.05 to 3.5, still at 65 % of its high, acceptable holders |
| B | Momentum breakout | 1.5 % to 45 % above the high of the last 45 minutes, volume at least 1.6x average, buyers ahead, liquidity not shrinking |
| C | First pullback | Impulse of at least 50 %, pullback of 18 to 50 % lasting 2 to 60 minutes, bounce of 3 to 25 %, liquidity kept |
| D | Smart money | At least two independent wallets with a proven record, no insider link, price already confirming |
| E | Resurrection | Older than 3 days, hourly volume at least 2.5x its daily average, liquidity stable |
| F | Hybrid | Weighted blend of A to E, and one of them must trigger |

## Entry checklist

Kill switch off, sources healthy, fresh acceptable security report, exitability and round-trip loss, fresh market data, liquidity, volume, age, strategy trigger, token not held, re-entry cooldown, open positions, exposure, 24-hour loss, drawdown, exposure per creator, available SOL. One failure blocks the trade. The decision is stored with every gate's value.

## Alpha score

0 to 100 points from momentum, volume acceleration, buy pressure, traders, holders, liquidity and proven wallets buying. Missing factors earn nothing. The score ranks activity for review. It never approves a trade.

## Capital recovery

The trigger is the **net exit value**, meaning what a full sale is quoted to pay after costs, and not the displayed price. The smallest quantity whose quoted net proceeds return the original cost is then sold.

| Policy | Trigger |
|---|---|
| Conservative | Half of the cost at 1.3x, all of it at 1.6x |
| Small | Everything at once when a full sale would pay the small win target more than the cost (13% unless changed in Settings). Nothing is left to run |
| Quick | Half at 1.25x, the rest at 1.6x. After the first sale, the tokens still held are sold if they fall 5% below what was paid for them |
| Balanced (default) | All of the cost at 2x |
| Aggressive | All of the cost at 3x |
| Adaptive | 1.4x to 3x, closer when volatility is high or exits are poor |

If a real quote cannot return the cost, the lab waits and says so. Before recovery, a position exits at a 35 % loss or after 180 minutes (both adjustable).

## Runner

What is left after recovery has **no profit cap**. It ends when it falls a set distance below its peak, on a safety exit, or at a maximum duration if you set one.

| Profile | Base distance | Range |
|---|---|---|
| Conservative | 14 % + 0.8 x volatility | 10 to 35 % |
| Balanced | 24 % + 1.2 x volatility | 18 to 55 % |
| Aggressive | 36 % + 1.6 x volatility | 28 to 72 % |

The distance widens with strong momentum and growing liquidity, and tightens when momentum, liquidity or exitability weaken. A runner may sell part of its tokens when support breaks.

## Tournament

Nineteen isolated paper accounts run beside the main one. The entry variants differ only in strategy; the others change only recovery, only the runner, or only one trial rule: a minimum alpha of 55, a first sale of 40% of the cost at 1.2x, or an hour without buying after two losses within an hour. Three accounts follow the small-win rules and change one part each: a 10% target, a liquidity limit of $90,000, or only Resurrection signals. Trial rules do not exist for the main account and never change a security check. Variants of the hybrid strategy show what the Hybrid account realized since they started, so a later start is compared fairly. No ranking is meaningful below 30 closed trades.

## Learning

The learning agent looks for repeated problems in finished trades and proposes **one** change with its evidence. It uses the finished trades of every account, including archived ones, but only those your current rules would also allow, and it counts each coin once: several accounts buying the same coin is one observation. It needs 5 such coins to look at all. A proposal can be approved only after 30 observations and a backtest that compares it with your current settings, in and out of sample. That test uses the same recorded period the pattern may have come from, so treat a good result as encouraging, not as proof. A tested proposal can be approved even if the test was inconclusive, so read the result first. Nothing is applied automatically, and loosening a security filter is never proposed.
